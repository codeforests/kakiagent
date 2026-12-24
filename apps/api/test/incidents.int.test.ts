/**
 * The security incident register (GOV-10, UC-38; FEAT-072 §3, §5.1–§5.3; AC-1–AC-5, AC-7
 * summary fields, AC-8): record, assess, scope tenants, notices with step-up, close; every write
 * on the timeline and in the operator audit (ids and codes only), text masked.
 */
import { randomUUID } from 'node:crypto';
import { OPS_COOKIE } from '@kaki/contracts';
import { startTestDatabase, TENANT_A, TENANT_B, type TestDatabase } from '@kaki/db/testing';
import { hashToken, newSessionToken } from '@kaki/identity';
import { addOperator } from '@kaki/identity/operators';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { buildApp } from '../src/app.js';
import { testApp } from './support.js';

let tdb: TestDatabase;
let app: Awaited<ReturnType<typeof buildApp>>;
let owner: pg.Client;
let opId: string;
let asOp: string;
let asOpStale: string;

type Method = 'GET' | 'POST' | 'PATCH';
const call = (method: Method, path: string, payload?: unknown, cookie = asOp) =>
  app.inject({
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

const auditOf = async (incidentId: string) =>
  (await q(
    `select action, target_tenant_id, detail from operator_audit
      where detail->>'incidentId' = $1 order by seq`,
    [incidentId],
  )) as { action: string; target_tenant_id: string | null; detail: Record<string, unknown> }[];

async function record(summary = 'Unusual reads on the contacts table') {
  const r = await call('POST', 'incidents', {
    title: 'Contacts read spike',
    source: 'operator_alert',
    detectedAt: new Date(Date.now() - 3_600_000).toISOString(),
    summary,
  });
  expect(r.statusCode).toBe(201);
  return r.json() as { id: string; ref: string; version: number; status: string };
}

beforeAll(async () => {
  tdb = await startTestDatabase();
  app = await testApp(tdb, { env: { SUPPORT_EMAIL: 'support@kakiagent.test' } });
  owner = new pg.Client({ connectionString: tdb.ownerUrl });
  await owner.connect();
  opId = (await addOperator(tdb.zone('operator'), 'incidents@kakiagent.test', 'Inc Op')).id;
  asOp = await opCookie(opId);
  asOpStale = await opCookie(opId, true);
});

afterAll(async () => {
  await app?.close();
  await owner?.end();
  await tdb?.stop();
});

describe('recording (AC-1)', () => {
  it('records with the next ref, masks text, writes one event and one audit entry', async () => {
    const year = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Singapore',
      year: 'numeric',
    }).format(new Date());
    const a = await record('A visitor typed S1234567D and card 4111 1111 1111 1111 into a note');
    const b = await record();
    expect(a.ref).toMatch(new RegExp(`^INC-${year}-\\d{3}$`));
    expect(Number(b.ref.slice(-3))).toBe(Number(a.ref.slice(-3)) + 1);
    expect(a.status).toBe('suspected');
    const [row] = await q(`select summary from incidents where id = $1`, [a.id]);
    expect(row.summary).not.toContain('S1234567D');
    expect(row.summary).not.toContain('4111 1111 1111 1111');
    const detail = (await call('GET', `incidents/${a.id}`)).json();
    expect(detail.events.map((e: { kind: string }) => e.kind)).toEqual(['recorded']);
    expect(await auditOf(a.id)).toEqual([
      {
        action: 'incident.recorded',
        target_tenant_id: null,
        detail: { incidentId: a.id, ref: a.ref },
      },
    ]);
  });

  it('refuses a future detected time (400) and no session (401)', async () => {
    const future = await call('POST', 'incidents', {
      title: 'x',
      source: 'staff',
      detectedAt: new Date(Date.now() + 600_000).toISOString(),
      summary: 'x',
    });
    expect(future.statusCode).toBe(400);
    const anon = await app.inject({ method: 'GET', url: '/ops/v1/incidents' });
    expect(anon.statusCode).toBe(401);
  });
});

describe('assessing (AC-2)', () => {
  it('bumps the version, refuses stale versions, backwards moves and bad periods', async () => {
    const inc = await record();
    const ok = await call('PATCH', `incidents/${inc.id}`, {
      version: 1,
      cause: 'A leaked read-only key',
      dataCategories: ['contact_details', 'conversation_content'],
      occurredFrom: '2026-12-20T01:00:00Z',
      occurredTo: '2026-12-20T03:00:00Z',
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({ version: 2, cause: 'A leaked read-only key' });
    expect(
      (await call('PATCH', `incidents/${inc.id}`, { version: 1, harm: 'x' })).json(),
    ).toMatchObject({
      error: 'stale',
    });
    const bad = await call('PATCH', `incidents/${inc.id}`, {
      version: 2,
      occurredFrom: '2026-12-21T01:00:00Z',
    });
    expect(bad.statusCode).toBe(400);
    expect(
      (await call('POST', `incidents/${inc.id}/status`, { version: 2, status: 'confirmed' }))
        .statusCode,
    ).toBe(200);
    const back = await call('POST', `incidents/${inc.id}/status`, {
      version: 3,
      status: 'assessing',
    });
    expect(back.json()).toMatchObject({ error: 'wrong_state' });
    const events = (await call('GET', `incidents/${inc.id}`)).json().events;
    expect(events.map((e: { kind: string }) => e.kind)).toEqual([
      'status_changed',
      'updated',
      'recorded',
    ]);
    // Closed: no more changes.
    expect(
      (
        await call('POST', `incidents/${inc.id}/status`, {
          version: 3,
          status: 'closed',
          outcome: 'not_breach',
          note: 'Key had no access in the end',
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (await call('PATCH', `incidents/${inc.id}`, { version: 4, harm: 'x' })).json(),
    ).toMatchObject({
      error: 'incident_closed',
    });
    expect(
      (await call('POST', `incidents/${inc.id}/notes`, { note: 'Post-mortem filed' })).statusCode,
    ).toBe(200);
  });
});

describe('tenants and closing (AC-3, AC-7, AC-8)', () => {
  it('adds possible tenants, confirms once, refuses unknown tenants and late not_affected', async () => {
    const inc = await record();
    expect(
      (await call('POST', `incidents/${inc.id}/tenants`, { tenantIds: [randomUUID()] })).json(),
    ).toMatchObject({ error: 'tenant_not_found' });
    const added = await call('POST', `incidents/${inc.id}/tenants`, {
      tenantIds: [TENANT_A, TENANT_B],
    });
    expect(added.statusCode).toBe(200);
    const tenants = added.json().tenants as {
      tenant: { id: string; name: string };
      state: string;
    }[];
    expect(tenants.map((t) => t.state)).toEqual(['possible', 'possible']);
    expect(tenants.every((t) => t.tenant.name && t.tenant.name !== t.tenant.id)).toBe(true);
    // Adding again ignores the existing ones.
    await call('POST', `incidents/${inc.id}/tenants`, { tenantIds: [TENANT_A] });

    const a1 = await call('PATCH', `incidents/${inc.id}/tenants/${TENANT_A}`, {
      state: 'affected',
      individuals: 120,
    });
    const tA = a1.json().tenants.find((t: { tenant: { id: string } }) => t.tenant.id === TENANT_A);
    expect(a1.json().status).toBe('confirmed');
    expect(Date.parse(tA.dueAt) - Date.parse(tA.confirmedAt)).toBe(24 * 3_600_000);
    expect(tA).toMatchObject({ individuals: 120, overdue: false });
    expect(a1.json()).toMatchObject({
      tenantCounts: { total: 2, affected: 1, notified: 0, overdue: 0 },
    });
    expect(a1.json().nextDueAt).toBe(tA.dueAt);
    const a2 = await call('PATCH', `incidents/${inc.id}/tenants/${TENANT_A}`, {
      state: 'affected',
    });
    const tA2 = a2.json().tenants.find((t: { tenant: { id: string } }) => t.tenant.id === TENANT_A);
    expect(tA2.confirmedAt).toBe(tA.confirmedAt);
    expect(tA2.individuals).toBe(120);

    // Closing: B still possible, A not notified.
    const v = a2.json().version as number;
    expect(
      (
        await call('POST', `incidents/${inc.id}/status`, {
          version: v,
          status: 'closed',
          outcome: 'breach',
          note: 'n',
        })
      ).json(),
    ).toMatchObject({ error: 'tenants_pending' });
    expect(
      (
        await call('POST', `incidents/${inc.id}/status`, {
          version: v,
          status: 'closed',
          outcome: 'not_breach',
          note: 'n',
        })
      ).json(),
    ).toMatchObject({ error: 'tenants_affected' });
    await call('PATCH', `incidents/${inc.id}/tenants/${TENANT_B}`, { state: 'not_affected' });

    // Overdue once 24 h pass without a sent notice (move the clock back on the row).
    await q(
      `update incident_tenants set confirmed_at = now() - interval '25 hours'
        where incident_id = $1 and target_tenant_id = $2`,
      [inc.id, TENANT_A],
    );
    const list = (await call('GET', 'incidents')).json();
    const s = list.incidents.find((i: { id: string }) => i.id === inc.id);
    expect(s.tenants).toEqual({ total: 2, affected: 1, notified: 0, overdue: 1 });
    expect(list.incidents[0].id).toBe(inc.id); // earliest due first
    expect(list.openCount).toBeGreaterThan(0);

    const acts = (await auditOf(inc.id)).map((a) => [
      a.action,
      a.target_tenant_id,
      a.detail['state'] ?? a.detail['status'] ?? null,
    ]);
    expect(acts).toEqual([
      ['incident.recorded', null, null],
      ['incident.tenant_added', TENANT_A, null],
      ['incident.tenant_added', TENANT_B, null],
      ['incident.tenant_assessed', TENANT_A, 'affected'],
      ['incident.status_changed', null, 'confirmed'],
      ['incident.tenant_assessed', TENANT_A, 'affected'],
      ['incident.tenant_assessed', TENANT_B, 'not_affected'],
    ]);
    expect(JSON.stringify(await auditOf(inc.id))).not.toContain('Contacts read spike');
  });

  it('lists closed incidents under Closed only', async () => {
    const inc = await record();
    await call('POST', `incidents/${inc.id}/status`, {
      version: 1,
      status: 'closed',
      outcome: 'not_breach',
      note: 'False alarm',
    });
    const open = (await call('GET', 'incidents?status=open')).json();
    const closed = (await call('GET', 'incidents?status=closed')).json();
    expect(open.incidents.some((i: { id: string }) => i.id === inc.id)).toBe(false);
    expect(closed.incidents.find((i: { id: string }) => i.id === inc.id)).toMatchObject({
      status: 'closed',
      outcome: 'not_breach',
    });
    const d = (await call('GET', `incidents/${inc.id}`)).json();
    expect(d).toMatchObject({ closedNote: 'False alarm' });
    expect(d.events[0].kind).toBe('closed');
  });
});

export { asOpStale };
