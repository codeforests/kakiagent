/**
 * The export sweep (FEAT-062 §5.4; AC-6, AC-7) against `tenant_exports_sweep()`: an expired
 * export queues its file's deletion and is audited; a stale one fails `timed_out` with the
 * requester's alert; both tenants are swept; the chain verifies.
 */
import { startTestDatabase, TENANT_A, TENANT_B, type TestDatabase } from '@kaki/db/testing';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sweepExports, verifyChain } from '../src/index.js';

let tdb: TestDatabase;
let owner: pg.Client;
const q = async (sql: string, args: unknown[] = []) => (await owner.query(sql, args)).rows;
const ownerOf = async (t: string) =>
  (await q(`select user_id from memberships where tenant_id = $1 and role = 'owner'`, [t]))[0]!
    .user_id as string;

beforeAll(async () => {
  tdb = await startTestDatabase();
  owner = new pg.Client({ connectionString: tdb.ownerUrl });
  await owner.connect();
});
afterAll(async () => {
  await owner?.end();
  await tdb?.stop();
});

describe('sweepExports (AC-6, AC-7)', () => {
  it('expires, queues deletion, times out with an alert and audits each, across tenants', async () => {
    const [userA, userB] = [await ownerOf(TENANT_A), await ownerOf(TENANT_B)];
    const expired = (
      await q(
        `insert into tenant_exports (tenant_id, requested_by, status, object_key, ready_at, expires_at)
         values ($1, $2, 'ready', $3, now() - interval '25 hours', now() - interval '1 hour') returning id`,
        [TENANT_A, userA, `exports/${TENANT_A}/x/1.zip`],
      )
    )[0]!.id;
    const stale = (
      await q(
        `insert into tenant_exports (tenant_id, requested_by, status, requested_at)
         values ($1, $2, 'running', now() - interval '3 hours') returning id`,
        [TENANT_B, userB],
      )
    )[0]!.id;
    expect(await sweepExports(tdb.zone('outbox'))).toEqual({ expired: 1, timedOut: 1 });

    const jobs = await q(`select payload from outbox where payload->>'kind' = 'export_delete'`);
    expect(jobs.map((j) => j.payload.exportId)).toEqual([expired]);
    const ev = await q(
      `select tenant_id, event_type, payload from audit_entries where event_type like 'export.%' order by tenant_id`,
    );
    expect(ev).toEqual(
      expect.arrayContaining([
        { tenant_id: TENANT_A, event_type: 'export.expired', payload: {} },
        { tenant_id: TENANT_B, event_type: 'export.failed', payload: { failure: 'timed_out' } },
      ]),
    );
    const alerts = await q(
      `select tenant_id, user_id, kind from notifications where subject_id = $1`,
      [stale],
    );
    expect(alerts.map((a) => [a.tenant_id, a.user_id, a.kind])).toContainEqual([
      TENANT_B,
      userB,
      'export_failed',
    ]);
    expect(await sweepExports(tdb.zone('outbox'))).toEqual({ expired: 0, timedOut: 0 });
    for (const t of [TENANT_A, TENANT_B])
      expect((await verifyChain(tdb.zone('dashboard'), t)).ok).toBe(true);
  });

  it('skips the alert when the requester is no longer an Owner or Admin', async () => {
    const id = (
      await q(
        `insert into tenant_exports (tenant_id, requested_by, status, requested_at)
         values ($1, gen_random_uuid(), 'queued', now() - interval '3 hours') returning id`,
        [TENANT_A],
      )
    )[0]!.id;
    expect(await sweepExports(tdb.zone('outbox'))).toEqual({ expired: 0, timedOut: 1 });
    expect(await q(`select 1 from notifications where subject_id = $1`, [id])).toEqual([]);
    expect((await q(`select status, failure from tenant_exports where id = $1`, [id]))[0]).toEqual({
      status: 'failed',
      failure: 'timed_out',
    });
  });
});
