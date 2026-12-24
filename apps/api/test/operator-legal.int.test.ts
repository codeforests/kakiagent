/**
 * Legal versions in the operator console (FEAT-073 §3; AC-2, AC-3, AC-8): publish and withdraw
 * with step-up, the date and content rules, acceptance and notice tracking.
 */
import { OPS_COOKIE } from '@kaki/contracts';
import { startTestDatabase, TENANT_A, TENANT_B, type TestDatabase } from '@kaki/db/testing';
import { addDays, SUB_PROCESSORS, sgtDay, type SubProcessor } from '@kaki/governance';
import { hashToken, newSessionToken } from '@kaki/identity';
import { addOperator } from '@kaki/identity/operators';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { buildApp } from '../src/app.js';
import { testApp } from './support.js';

let tdb: TestDatabase;
let app: Awaited<ReturnType<typeof buildApp>>;
let bare: Awaited<ReturnType<typeof buildApp>>;
let owner: pg.Client;
let asOp: string;
let asOpStale: string;
const today = sgtDay(new Date());
const in30 = addDays(today, 30);

const call = (method: 'GET' | 'POST', path: string, payload?: unknown, cookie = asOp, a = app) =>
  a.inject({
    method,
    url: `/ops/v1/${path}`,
    headers: { cookie },
    ...(payload !== undefined ? { payload: payload as Record<string, unknown> } : {}),
  });
const q = async (sql: string, args: unknown[] = []) => (await owner.query(sql, args)).rows;

async function opCookie(operatorId: string, stale = false) {
  const token = newSessionToken();
  await q(
    `insert into operator_sessions (operator_id, token_hash, expires_at, two_step_at, step_up_at)
     values ($1, $2, now() + interval '8 hours', now(), ${stale ? `now() - interval '11 minutes'` : 'now()'})`,
    [operatorId, hashToken(token)],
  );
  return `${OPS_COOKIE}=${token}`;
}

beforeAll(async () => {
  tdb = await startTestDatabase();
  app = await testApp(tdb, { env: { SUPPORT_EMAIL: 'support@kakiagent.test' } });
  bare = await testApp(tdb, { env: { SUPPORT_EMAIL: '' } });
  owner = new pg.Client({ connectionString: tdb.ownerUrl });
  await owner.connect();
  const opId = (await addOperator(tdb.zone('operator'), 'legal@kakiagent.test', 'Legal Op')).id;
  asOp = await opCookie(opId);
  asOpStale = await opCookie(opId, true);
});
afterAll(async () => {
  await app?.close();
  await bare?.close();
  await owner?.end();
  await tdb?.stop();
});

const tenants = async () =>
  Number((await q(`select count(*) from tenants where delete_after is null`))[0].count);

describe('publishing (AC-2, AC-3)', () => {
  let tosId: string;

  it('needs step-up; a material version waits 30 days and queues one Owner notice per tenant', async () => {
    const body = {
      document: 'tos',
      version: 'v2',
      summary: 'Clearer refund terms.',
      effectiveOn: in30,
      material: true,
      body: 'Clause one.\n\nClause two.',
    };
    const stale = await call('POST', 'legal/versions', body, asOpStale);
    expect(stale.statusCode).toBe(403);
    expect(stale.json().error).toBe('step_up_required');
    const early = await call('POST', 'legal/versions', {
      ...body,
      effectiveOn: addDays(today, 29),
    });
    expect(early.statusCode).toBe(400);
    expect(early.json()).toMatchObject({ error: 'effective_too_soon', earliest: in30 });
    const past = await call('POST', 'legal/versions', { ...body, effectiveOn: addDays(today, -1) });
    expect(past.json().error).toBe('effective_in_past');
    expect((await call('POST', 'legal/versions', body, asOp, bare)).json().error).toBe(
      'no_support_email',
    );

    const res = await call('POST', 'legal/versions', body);
    expect(res.statusCode).toBe(201);
    const v = res.json();
    tosId = v.id;
    expect(v).toMatchObject({
      document: 'tos',
      version: 'v2',
      status: 'scheduled',
      material: true,
      body: 'Clause one.\n\nClause two.',
      publishedBy: { name: 'Legal Op' },
      acceptance: { accepted: 0, total: await tenants() },
      notices: { total: await tenants(), sent: 0, failed: 0, pending: await tenants() },
    });
    expect(v.effectiveAt).toBe(new Date(`${in30}T00:00:00+08:00`).toISOString());
    expect(v.noticeText).toContain('Version v2 takes effect on');
    const roles = await q(
      `select distinct roles from legal_notices where version_id = $1 and kind = 'notice'`,
      [tosId],
    );
    expect(roles).toEqual([{ roles: ['owner'] }]);
    const audit = await q(
      `select action, detail from operator_audit where action = 'legal.published'`,
    );
    expect(audit).toEqual([
      {
        action: 'legal.published',
        detail: {
          versionId: tosId,
          document: 'tos',
          version: 'v2',
          material: true,
          notices: await tenants(),
        },
      },
    ]);
  });

  it('refuses a used label, a second scheduled version and an unchanged list', async () => {
    const base = { summary: 'x', effectiveOn: in30, material: true };
    expect(
      (await call('POST', 'legal/versions', { ...base, document: 'tos', version: 'v2' })).json()
        .error,
    ).toBe('version_exists');
    expect(
      (await call('POST', 'legal/versions', { ...base, document: 'tos', version: 'v3' })).json()
        .error,
    ).toBe('version_scheduled');
    const sp = await call('POST', 'legal/versions', {
      document: 'subprocessors',
      version: in30,
      summary: 'Nothing new.',
      effectiveOn: in30,
    });
    expect(sp.statusCode).toBe(409);
    expect(sp.json().error).toBe('no_changes');
  });

  it('a non-material version takes effect today without notices; DPA text must be WinAnsi', async () => {
    const aup = await call('POST', 'legal/versions', {
      document: 'aup',
      version: 'v1.1',
      summary: 'Typo fixes.',
      effectiveOn: today,
      material: false,
    });
    expect(aup.statusCode).toBe(201);
    expect(aup.json()).toMatchObject({ status: 'current', notices: null, acceptance: null });
    expect(
      (await q(`select count(*) from legal_notices where version_id = $1`, [aup.json().id]))[0]
        .count,
    ).toBe('0');
    const dpa = await call('POST', 'legal/versions', {
      document: 'dpa',
      version: 'v2',
      summary: 'Adds a clause.',
      effectiveOn: today,
      material: false,
      body: 'Clause “one” – fine.\n\nClause 二.',
    });
    expect(dpa.statusCode).toBe(400);
    expect(dpa.json()).toMatchObject({ error: 'unsupported_characters', char: '二' });
  });

  it('a new sub-processor waits 30 days and tells Owners and Admins (D2, D3)', async () => {
    const added: SubProcessor = {
      name: 'Example SMS Gateway',
      service: 'Text messages',
      purpose: 'Sends texts',
      location: 'Tokyo, Japan',
      dataAtRest: false,
    };
    (SUB_PROCESSORS as SubProcessor[]).push(added);
    try {
      const overview = (await call('GET', 'legal')).json();
      expect(overview.registry.diff).toMatchObject({ added: [added.name], needsNotice: true });
      const body = { document: 'subprocessors', version: in30, summary: 'Adds SMS.' };
      expect(
        (await call('POST', 'legal/versions', { ...body, effectiveOn: addDays(today, 10) })).json(),
      ).toMatchObject({ error: 'effective_too_soon', earliest: in30 });
      const res = await call('POST', 'legal/versions', { ...body, effectiveOn: in30 });
      expect(res.statusCode).toBe(201);
      const v = res.json();
      expect(v).toMatchObject({
        status: 'scheduled',
        material: false,
        acceptance: null,
        diff: { added: [added.name] },
        notices: { total: await tenants() },
      });
      expect(v.noticeText).toContain(
        'Example SMS Gateway: Text messages (Sends texts), Tokyo, Japan',
      );
      expect(v.noticeText).toContain('support@kakiagent.test');
      expect(v.businesses.map((b: { tenant: { id: string } }) => b.tenant.id)).toEqual(
        expect.arrayContaining([TENANT_A, TENANT_B]),
      );
      const roles = await q(`select distinct roles from legal_notices where version_id = $1`, [
        v.id,
      ]);
      expect(roles).toEqual([{ roles: ['owner', 'admin'] }]);
    } finally {
      (SUB_PROCESSORS as SubProcessor[]).pop();
    }
  });

  it('nothing but withdrawal changes a version (any role, the table owner too)', async () => {
    await expect(
      q(`update legal_documents set summary = 'x' where id = $1`, [tosId]),
    ).rejects.toThrow(/only be withdrawn/);
    await expect(q(`delete from legal_documents where id = $1`, [tosId])).rejects.toThrow(
      /never deleted/,
    );
  });

  it('tracks acceptance per business (AC-8) and lists the documents', async () => {
    const owners = await q(
      `select m.user_id from memberships m where m.tenant_id = $1 and m.role = 'owner'`,
      [TENANT_A],
    );
    await q(
      `insert into terms_acceptances (tenant_id, user_id, document, version) values ($1, $2, 'tos', 'v2')`,
      [TENANT_A, owners[0].user_id],
    );
    const v = (await call('GET', `legal/versions/${tosId}`)).json();
    expect(v.acceptance).toEqual({ accepted: 1, total: await tenants() });
    const a = v.businesses.find((b: { tenant: { id: string } }) => b.tenant.id === TENANT_A);
    const b = v.businesses.find((x: { tenant: { id: string } }) => x.tenant.id === TENANT_B);
    expect(a).toMatchObject({
      tenant: { name: expect.any(String) },
      acceptedAt: expect.any(String),
    });
    expect(b).toMatchObject({ acceptedAt: null, notice: { sentAt: null, attempts: 0 } });

    const o = (await call('GET', 'legal')).json();
    expect(o.documents.map((d: { document: string }) => d.document)).toEqual([
      'tos',
      'aup',
      'dpa',
      'subprocessors',
    ]);
    const tos = o.documents[0];
    expect(tos).toMatchObject({
      title: 'Terms of Service',
      current: { version: '2026-10-20', status: 'current' },
      scheduled: { id: tosId, status: 'scheduled' },
    });
    expect(tos.history.map((h: { version: string }) => h.version)).toEqual(['v2', '2026-10-20']);
    expect(o.earliest).toEqual({ notice: in30, immediate: today });
    expect(
      (await call('GET', `legal/versions/00000000-0000-4000-8000-000000000000`)).statusCode,
    ).toBe(404);
  });
});

describe('withdrawal (AC-2, D1, D5)', () => {
  it('needs step-up, cancels unsent notices and is allowed once, before it takes effect', async () => {
    const o = (await call('GET', 'legal')).json();
    const tos = o.documents[0].scheduled.id as string;
    const aupCurrent = o.documents[1].current.id as string;
    expect((await call('POST', `legal/versions/${tos}/withdraw`, {}, asOpStale)).statusCode).toBe(
      403,
    );
    const res = await call('POST', `legal/versions/${tos}/withdraw`, {});
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ status: 'withdrawn', notices: { pending: 0, sent: 0 } });
    const cancelled = await q(
      `select count(*) from legal_notices where version_id = $1 and cancelled_at is not null`,
      [tos],
    );
    expect(Number(cancelled[0].count)).toBe(await tenants());
    expect((await call('POST', `legal/versions/${tos}/withdraw`, {})).json().error).toBe(
      'not_scheduled',
    );
    expect((await call('POST', `legal/versions/${aupCurrent}/withdraw`, {})).json().error).toBe(
      'not_scheduled',
    );
    const audit = await q(`select detail from operator_audit where action = 'legal.withdrawn'`);
    expect(audit).toEqual([
      { detail: { versionId: tos, document: 'tos', version: 'v2', material: true, notices: 0 } },
    ]);
    // A new scheduled version may follow once the old one is withdrawn.
    expect(
      (
        await call('POST', 'legal/versions', {
          document: 'tos',
          version: 'v3',
          summary: 'Again.',
          effectiveOn: in30,
          material: true,
        })
      ).statusCode,
    ).toBe(201);
  });
});
