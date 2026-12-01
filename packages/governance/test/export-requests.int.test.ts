/**
 * Export requests and downloads (FEAT-062 §5.1; AC-1, AC-2, AC-5): one live export, 3 per
 * rolling 24 hours, the job and audit entry with the row, and the download's state checks.
 */
import { withTenant } from '@kaki/db';
import { startTestDatabase, TENANT_A, TENANT_B, type TestDatabase } from '@kaki/db/testing';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  downloadExport,
  ExportError,
  exportOverview,
  requestExport,
  verifyChain,
} from '../src/index.js';

let tdb: TestDatabase;
let owner: pg.Client;
let userA: string;
const q = async (sql: string, args: unknown[] = []) => (await owner.query(sql, args)).rows;

beforeAll(async () => {
  tdb = await startTestDatabase();
  owner = new pg.Client({ connectionString: tdb.ownerUrl });
  await owner.connect();
  userA = (await q(`select id from users where email = 'owner@kaki-bakery.test'`))[0]!.id;
});
afterAll(async () => {
  await owner?.end();
  await tdb?.stop();
});
beforeEach(async () => {
  await q(`delete from tenant_exports`);
  await q(`delete from outbox`);
});

const dash = <T>(fn: Parameters<typeof withTenant<T>>[2], t = TENANT_A) =>
  withTenant(tdb.zone('dashboard'), t, fn);
const codeOf = async (p: Promise<unknown>) => {
  try {
    await p;
    return null;
  } catch (e) {
    if (e instanceof ExportError) return { code: e.code, next: e.nextRequestAt };
    throw e;
  }
};

describe('requestExport (AC-1, AC-2)', () => {
  it('queues the row, one tenant_export job on the tenant group and export.requested', async () => {
    const now = new Date();
    const rec = await dash((tx) => requestExport(tx, TENANT_A, userA, now));
    expect(rec.status).toBe('queued');
    const jobs = await q(`select topic, group_key, payload from outbox where tenant_id = $1`, [
      TENANT_A,
    ]);
    expect(jobs).toEqual([
      {
        topic: 'ingest',
        group_key: `export:${TENANT_A}`,
        payload: { kind: 'tenant_export', tenantId: TENANT_A, exportId: rec.id },
      },
    ]);
    const e = await q(
      `select actor_type, actor_ref, payload from audit_entries where event_type = 'export.requested' and subject_refs @> array[$1]`,
      [`export:${rec.id}`],
    );
    expect(e).toEqual([{ actor_type: 'user', actor_ref: userA, payload: {} }]);
    expect((await verifyChain(tdb.zone('dashboard'), TENANT_A)).ok).toBe(true);
    // Tenant B sees nothing of it.
    expect((await dash((tx) => exportOverview(tx, now), TENANT_B)).latest).toBeNull();
  });

  it('refuses a second live export, then a fourth request in 24 hours with the next time', async () => {
    const now = new Date();
    const first = await dash((tx) => requestExport(tx, TENANT_A, userA, now));
    expect(await codeOf(dash((tx) => requestExport(tx, TENANT_A, userA, now)))).toEqual({
      code: 'export_running',
      next: undefined,
    });
    // Failed exports don't block a new one but count towards the 3 (D8).
    await q(`update tenant_exports set status = 'failed', failure = 'internal' where id = $1`, [
      first.id,
    ]);
    const second = await dash((tx) => requestExport(tx, TENANT_A, userA, now));
    await q(`update tenant_exports set status = 'failed', failure = 'internal' where id = $1`, [
      second.id,
    ]);
    await dash((tx) => requestExport(tx, TENANT_A, userA, now));
    await q(
      `update tenant_exports set status = 'failed', failure = 'internal' where tenant_id = $1 and status = 'queued'`,
      [TENANT_A],
    );
    const refused = await codeOf(dash((tx) => requestExport(tx, TENANT_A, userA, now)));
    expect(refused?.code).toBe('too_many_exports');
    const first24 = new Date(
      (
        await q(`select requested_at from tenant_exports where id = $1`, [first.id])
      )[0]!.requested_at.getTime() +
        24 * 3600_000,
    );
    expect(refused?.next).toBe(first24.toISOString());
    const o = await dash((tx) => exportOverview(tx, now));
    expect([o.requestsLeft, o.nextRequestAt]).toEqual([0, first24.toISOString()]);
    // A day later the window has moved on.
    const later = new Date(now.getTime() + 24 * 3600_000 + 60_000);
    expect((await dash((tx) => exportOverview(tx, later))).requestsLeft).toBe(3);
    // Tenant B is unaffected.
    expect((await dash((tx) => exportOverview(tx, now), TENANT_B)).requestsLeft).toBe(3);
  });
});

describe('downloadExport (AC-5)', () => {
  const insert = async (cols: string, vals: string, t = TENANT_A) =>
    (
      await q(
        `insert into tenant_exports (tenant_id, requested_by, ${cols}) values ($1, $2, ${vals}) returning id`,
        [t, userA],
      )
    )[0]!.id as string;

  it('signs only a ready export before expiry, counts and audits the download', async () => {
    const now = new Date();
    const ready = await insert(
      'status, object_key, ready_at, expires_at',
      `'ready', 'exports/a/e/1.zip', '2026-11-30T09:00:00Z', now() + interval '1 hour'`,
    );
    const out = await dash((tx) => downloadExport(tx, TENANT_A, userA, ready, now));
    expect(out).toEqual({
      key: 'exports/a/e/1.zip',
      fileName: expect.stringMatching(/^kaki-bakery[a-z-]*-export-2026-11-30\.zip$/),
    });
    expect(
      (await q(`select downloads from tenant_exports where id = $1`, [ready]))[0]!.downloads,
    ).toBe(1);
    const e = await q(
      `select actor_ref, payload from audit_entries where event_type = 'export.downloaded' and subject_refs @> array[$1]`,
      [`export:${ready}`],
    );
    expect(e).toEqual([{ actor_ref: userA, payload: { exportId: ready } }]);

    // Past expires_at, before the sweep: 410.
    const after = new Date(Date.now() + 2 * 3600_000);
    expect(
      (await codeOf(dash((tx) => downloadExport(tx, TENANT_A, userA, ready, after))))?.code,
    ).toBe('expired');
    const running = await insert('status', `'running'`);
    expect(
      (await codeOf(dash((tx) => downloadExport(tx, TENANT_A, userA, running, now))))?.code,
    ).toBe('not_ready');
    await q(`update tenant_exports set status = 'failed', failure = 'internal' where id = $1`, [
      running,
    ]);
    expect(
      (await codeOf(dash((tx) => downloadExport(tx, TENANT_A, userA, running, now))))?.code,
    ).toBe('not_ready');
    await q(`update tenant_exports set status = 'expired' where id = $1`, [ready]);
    expect(
      (await codeOf(dash((tx) => downloadExport(tx, TENANT_A, userA, ready, now))))?.code,
    ).toBe('expired');
    // Another tenant's export is unknown.
    const other = await insert(
      'status, object_key, ready_at, expires_at',
      `'ready', 'exports/b/e/1.zip', now(), now() + interval '1 hour'`,
      TENANT_B,
    );
    expect(
      (await codeOf(dash((tx) => downloadExport(tx, TENANT_A, userA, other, now))))?.code,
    ).toBe('not_found');
    expect(
      (await q(`select downloads from tenant_exports where id = $1`, [other]))[0]!.downloads,
    ).toBe(0);
  });
});
