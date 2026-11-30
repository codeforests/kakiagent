/**
 * Tenant export routes (FEAT-062 §3, §5.5; AC-1, AC-2, AC-5): Owner and Admin request and
 * download, an Agent gets 403 on every route; request and download need a fresh re-auth; one
 * live export, 3 per 24 hours; the download is a 5-minute signed URL only while ready; tenant B
 * can't see or download tenant A's export.
 */
import { ExportOverview, ReauthRequired, TenantExport } from '@kaki/contracts';
import { startTestDatabase, TENANT_A, TENANT_B, type TestDatabase } from '@kaki/db/testing';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { buildApp } from '../src/app.js';
import { sessionCookie, testApp } from './support.js';

let tdb: TestDatabase;
let app: Awaited<ReturnType<typeof buildApp>>;
let owner: pg.Client;
let asA: string;
let asAdmin: string;
let asAgent: string;
let asB: string;
let ownerId: string;
const signed: { key: string; filename: string; expiresInS: number }[] = [];
const BASE = '/api/v1/exports';

const call = (method: 'GET' | 'POST', url: string, cookie: string, payload?: unknown) =>
  app.inject({
    method,
    url,
    headers: { cookie },
    ...(payload !== undefined ? { payload: payload as Record<string, unknown> } : {}),
  });
const reauth = (fresh: boolean, email = 'owner@kaki-bakery.test') =>
  owner.query(
    `update sessions set reauth_at = now() - ($2 || ' minutes')::interval
     where user_id = (select id from users where email = $1)`,
    [email, fresh ? '0' : '11'],
  );
const q = async (sql: string, args: unknown[] = []) => (await owner.query(sql, args)).rows;

beforeAll(async () => {
  tdb = await startTestDatabase();
  app = await testApp(tdb, {
    exportDownloads: {
      sign: async (key, filename, expiresInS) => {
        signed.push({ key, filename, expiresInS });
        return `https://s3.test/${key}?X-Amz-Expires=${expiresInS}`;
      },
    },
  });
  owner = new pg.Client({ connectionString: tdb.ownerUrl });
  await owner.connect();
  ownerId = (await q(`select id from users where email = 'owner@kaki-bakery.test'`))[0]!.id;
  for (const [email, role] of [
    ['admin@kaki-bakery.test', 'admin'],
    ['staff@kaki-bakery.test', 'agent'],
  ] as const) {
    const u = await q(`insert into users (email) values ($1) returning id`, [email]);
    await q(`insert into memberships (tenant_id, user_id, role) values ($1, $2, $3)`, [
      TENANT_A,
      u[0]!.id,
      role,
    ]);
  }
  asA = await sessionCookie(tdb, 'owner@kaki-bakery.test');
  asAdmin = await sessionCookie(tdb, 'admin@kaki-bakery.test');
  asAgent = await sessionCookie(tdb, 'staff@kaki-bakery.test');
  asB = await sessionCookie(tdb, 'owner@second-tenant.test');
});
afterAll(async () => {
  await app?.close();
  await owner?.end();
  await tdb?.stop();
});
beforeEach(async () => {
  await q(`delete from tenant_exports`);
  await q(`delete from outbox`);
  signed.length = 0;
  for (const e of ['owner@kaki-bakery.test', 'admin@kaki-bakery.test']) await reauth(true, e);
});

const ready = async (t = TENANT_A, expires = `now() + interval '1 hour'`) =>
  (
    await q(
      `insert into tenant_exports (tenant_id, requested_by, status, object_key, ready_at, expires_at, counts, bytes)
       values ($1::uuid, $2, 'ready', 'exports/' || $1::text || '/x/1.zip', '2026-11-30T09:00:00Z', ${expires}, '{"facts":1,"sources":0,"conversations":0,"messages":0,"attachments":0,"contacts":0,"leads":0,"consents":0,"auditEntries":0,"files":0}', 2048)
       returning id`,
      [t, ownerId],
    )
  )[0]!.id as string;

describe('tenant export routes (FEAT-062 §3)', () => {
  it('an Agent gets 403 on all three routes', async () => {
    const id = await ready();
    for (const [m, url] of [
      ['GET', BASE],
      ['POST', BASE],
      ['POST', `${BASE}/${id}/download`],
    ] as const)
      expect((await call(m, url, asAgent, m === 'POST' ? {} : undefined)).statusCode, url).toBe(
        403,
      );
  });

  it('Owner requests with a fresh re-auth: 202 queued, one job, export.requested (AC-1)', async () => {
    await reauth(false);
    const stale = await call('POST', BASE, asA, {});
    expect(stale.statusCode).toBe(403);
    expect(ReauthRequired.parse(stale.json()).error).toBe('reauth_required');
    expect(await q(`select 1 from tenant_exports`)).toHaveLength(0);
    expect(await q(`select 1 from outbox`)).toHaveLength(0);

    await reauth(true);
    const res = await call('POST', BASE, asA, {});
    expect(res.statusCode).toBe(202);
    const e = TenantExport.parse(res.json());
    expect(e).toMatchObject({ status: 'queued', requestedBy: { id: ownerId, name: 'owner' } });
    const jobs = await q(`select payload from outbox where tenant_id = $1`, [TENANT_A]);
    expect(jobs.map((j) => j.payload)).toEqual([
      { kind: 'tenant_export', tenantId: TENANT_A, exportId: e.id },
    ]);
    const o = ExportOverview.parse((await call('GET', BASE, asAdmin)).json());
    expect([o.latest?.id, o.requestsLeft]).toEqual([e.id, 2]);
    // Body fields are refused; tenant B sees nothing.
    expect((await call('POST', BASE, asAdmin, { tenantId: TENANT_B })).statusCode).toBe(400);
    expect(ExportOverview.parse((await call('GET', BASE, asB)).json()).latest).toBeNull();
  });

  it('409 export_running while live, then 429 with nextRequestAt after 3 in 24 h (AC-2)', async () => {
    expect((await call('POST', BASE, asA, {})).statusCode).toBe(202);
    const running = await call('POST', BASE, asAdmin, {});
    expect([running.statusCode, running.json().error]).toEqual([409, 'export_running']);
    for (let i = 0; i < 2; i++) {
      await q(
        `update tenant_exports set status = 'failed', failure = 'internal' where status = 'queued'`,
      );
      expect((await call('POST', BASE, asA, {})).statusCode).toBe(202);
    }
    await q(
      `update tenant_exports set status = 'failed', failure = 'internal' where status = 'queued'`,
    );
    const many = await call('POST', BASE, asA, {});
    expect(many.statusCode).toBe(429);
    expect(many.json()).toMatchObject({
      error: 'too_many_exports',
      nextRequestAt: expect.any(String),
    });
    const o = ExportOverview.parse((await call('GET', BASE, asA)).json());
    expect([o.requestsLeft, o.nextRequestAt]).toEqual([0, many.json().nextRequestAt]);
    expect(o.latest?.failure).toBe('internal');
  });

  it('downloads a ready export: re-auth, 5-minute signed URL, counted and audited (AC-5)', async () => {
    const id = await ready();
    await reauth(false, 'admin@kaki-bakery.test');
    const stale = await call('POST', `${BASE}/${id}/download`, asAdmin, {});
    expect(stale.statusCode).toBe(403);
    expect(signed).toHaveLength(0);
    await reauth(true, 'admin@kaki-bakery.test');
    const res = await call('POST', `${BASE}/${id}/download`, asAdmin, {});
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      url: `https://s3.test/exports/${TENANT_A}/x/1.zip?X-Amz-Expires=300`,
      fileName: expect.stringMatching(/-export-2026-11-30\.zip$/),
    });
    expect(signed).toEqual([
      { key: `exports/${TENANT_A}/x/1.zip`, filename: res.json().fileName, expiresInS: 300 },
    ]);
    expect(
      (await q(`select downloads from tenant_exports where id = $1`, [id]))[0]!.downloads,
    ).toBe(1);
    expect(
      await q(
        `select 1 from audit_entries where event_type = 'export.downloaded' and subject_refs @> array[$1]`,
        [`export:${id}`],
      ),
    ).toHaveLength(1);
    const latest = ExportOverview.parse((await call('GET', BASE, asA)).json()).latest!;
    expect([latest.status, latest.downloads, latest.bytes]).toEqual(['ready', 1, 2048]);
  });

  it('409 not_ready, 410 expired past expiry before the sweep, 404 for tenant B (AC-5)', async () => {
    const running = (
      await q(
        `insert into tenant_exports (tenant_id, requested_by, status) values ($1, $2, 'running') returning id`,
        [TENANT_A, ownerId],
      )
    )[0]!.id;
    const nr = await call('POST', `${BASE}/${running}/download`, asA, {});
    expect([nr.statusCode, nr.json().error]).toEqual([409, 'not_ready']);
    await q(`update tenant_exports set status = 'failed', failure = 'internal' where id = $1`, [
      running,
    ]);
    const late = await ready(TENANT_A, `now() - interval '1 minute'`);
    const gone = await call('POST', `${BASE}/${late}/download`, asA, {});
    expect([gone.statusCode, gone.json().error]).toEqual([410, 'expired']);
    expect(ExportOverview.parse((await call('GET', BASE, asA)).json()).latest?.status).toBe(
      'expired',
    );
    const other = await ready(TENANT_B);
    const nf = await call('POST', `${BASE}/${other}/download`, asA, {});
    expect([nf.statusCode, nf.json().error]).toEqual([404, 'not_found']);
    expect((await call('POST', `${BASE}/not-a-uuid/download`, asA, {})).statusCode).toBe(404);
    expect(signed).toHaveLength(0);
  });
});
