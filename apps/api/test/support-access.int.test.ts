/**
 * Support access (DSH-06, UC-33, AUTH-03, GOV-01; FEAT-063 §3, §5.3–§5.5; AC-1, AC-2, AC-4–AC-7):
 * the Owner grants after re-auth and revokes; an operator opens a session with step-up and
 * reads conversations and knowledge read-only; every start, read and end is audited once in
 * both logs and the chain verifies.
 */
import { OPS_COOKIE, ReauthRequired, SupportAccessView, SupportEnded } from '@kaki/contracts';
import { startTestDatabase, TENANT_A, TENANT_B, type TestDatabase } from '@kaki/db/testing';
import { verifyChain } from '@kaki/governance';
import { hashToken, newSessionToken } from '@kaki/identity';
import { addOperator } from '@kaki/identity/operators';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { buildApp } from '../src/app.js';
import { sessionCookie, testApp } from './support.js';

let tdb: TestDatabase;
let app: Awaited<ReturnType<typeof buildApp>>;
let owner: pg.Client;
let asOwner: string;
let asAdmin: string;
let asAgent: string;
let ownerId: string;
let opA: string;
let opB: string;
let convId: string;
const BASE = '/api/v1/support-access';

type Method = 'GET' | 'POST';
const call = (method: Method, url: string, cookie: string, payload?: unknown) =>
  app.inject({
    method,
    url,
    headers: { cookie },
    ...(payload !== undefined ? { payload: payload as Record<string, unknown> } : {}),
  });
const ops = (method: Method, path: string, cookie: string) =>
  call(method, `/ops/v1/tenants/${path}`, cookie);
const q = async (sql: string, args: unknown[] = []) => (await owner.query(sql, args)).rows;
const reauth = (fresh: boolean) =>
  q(`update sessions set reauth_at = now() - ($2 || ' minutes')::interval where user_id = $1`, [
    ownerId,
    fresh ? '0' : '11',
  ]);
/** A console session in state ok; step-up fresh unless `stale`. */
async function opCookie(operatorId: string, stale = false) {
  const token = newSessionToken();
  await q(
    `insert into operator_sessions (operator_id, token_hash, expires_at, two_step_at, step_up_at)
     values ($1, $2, now() + interval '8 hours', now(), ${stale ? `now() - interval '11 minutes'` : 'now()'})`,
    [operatorId, hashToken(token)],
  );
  return `${OPS_COOKIE}=${token}`;
}
const counts = async (tenantId: string) =>
  (
    await q(
      `select (select count(*)::int from audit_entries where tenant_id = $1 and event_type like 'support.%') as chain,
              (select count(*)::int from operator_audit where target_tenant_id = $1 and action like 'support.%') as ops`,
      [tenantId],
    )
  )[0] as { chain: number; ops: number };

async function grant(areas = ['conversations', 'knowledge'], hours = 1) {
  await reauth(true);
  const r = await call('POST', BASE, asOwner, { hours, areas, note: 'Why did it quote $50?' });
  expect(r.statusCode).toBe(201);
  return r.json().id as string;
}

beforeAll(async () => {
  tdb = await startTestDatabase();
  app = await testApp(tdb);
  owner = new pg.Client({ connectionString: tdb.ownerUrl });
  await owner.connect();
  ownerId = (await q(`select id from users where email = 'owner@kaki-bakery.test'`))[0]!.id;
  for (const [email, role] of [
    ['admin@support.test', 'admin'],
    ['agent@support.test', 'agent'],
  ] as const) {
    const u = await q(`insert into users (email) values ($1) returning id`, [email]);
    await q(`insert into memberships (tenant_id, user_id, role) values ($1, $2, $3)`, [
      TENANT_A,
      u[0]!.id,
      role,
    ]);
  }
  asOwner = await sessionCookie(tdb, 'owner@kaki-bakery.test');
  asAdmin = await sessionCookie(tdb, 'admin@support.test');
  asAgent = await sessionCookie(tdb, 'agent@support.test');
  opA = (await addOperator(tdb.zone('operator'), 'sam@kakiagent.test', 'Sam Support')).id;
  opB = (await addOperator(tdb.zone('operator'), 'bea@kakiagent.test', 'Bea Support')).id;
  // Content in both tenants.
  for (const t of [TENANT_A, TENANT_B]) {
    const c = await q(
      `insert into conversations (tenant_id, channel, visitor_id) values ($1, 'widget', gen_random_uuid()) returning id`,
      [t],
    );
    for (let i = 0; i < 3; i++)
      await q(
        `insert into messages (tenant_id, conversation_id, author, body) values ($1, $2, 'visitor', $3)`,
        [t, c[0]!.id, `message ${i} of ${t}`],
      );
    await q(
      `insert into facts (tenant_id, type, status, value, source)
       values ($1, 'faq', 'approved', jsonb_build_object('question', $2::text, 'answer', 'Yes.'), 'website')`,
      [t, `Delivery for ${t}?`],
    );
    if (t === TENANT_A) convId = c[0]!.id;
  }
});

afterEach(async () => {
  await q(`delete from support_sessions`);
  await q(`delete from support_grants`);
});

afterAll(async () => {
  await app?.close();
  await owner?.end();
  await tdb?.stop();
});

describe('dashboard: grant and revoke (AC-1, AC-2, AC-7)', () => {
  it('grants only with a fresh re-auth; Admin and Agent are 403; a second grant is 409', async () => {
    await reauth(false);
    const stale = await call('POST', BASE, asOwner, { hours: 4, areas: ['knowledge'] });
    expect(stale.statusCode).toBe(403);
    expect(ReauthRequired.parse(stale.json()).error).toBe('reauth_required');
    expect(await q(`select id from support_grants`)).toEqual([]);
    for (const c of [asAdmin, asAgent]) {
      expect((await call('GET', BASE, c)).statusCode).toBe(403);
      expect((await call('POST', BASE, c, { hours: 1, areas: ['knowledge'] })).statusCode).toBe(
        403,
      );
    }
    await reauth(true);
    for (const bad of [
      { hours: 2, areas: ['knowledge'] },
      { hours: 1, areas: [] },
      { hours: 1, areas: ['knowledge'], note: 'x'.repeat(501) },
    ])
      expect((await call('POST', BASE, asOwner, bad)).statusCode).toBe(400);
    const r = await call('POST', BASE, asOwner, { hours: 4, areas: ['knowledge'], note: 'hi' });
    expect(r.statusCode).toBe(201);
    expect(r.json()).toMatchObject({ hours: 4, areas: ['knowledge'], state: 'active', note: 'hi' });
    const again = await call('POST', BASE, asOwner, { hours: 1, areas: ['knowledge'] });
    expect(again.statusCode).toBe(409);
    expect(again.json().error).toBe('grant_exists');
    // The chain records areas and hours, never the note.
    const entry = await q(
      `select payload from audit_entries where tenant_id = $1 and event_type = 'support.granted' order by seq desc limit 1`,
      [TENANT_A],
    );
    expect(entry[0]!.payload).toEqual({ areas: ['knowledge'], hours: 4 });
  });

  it('every member sees the banner state in /me; revoke is Owner-only, 409 the second time', async () => {
    expect((await call('GET', '/api/v1/me', asAgent)).json().supportAccess).toBeNull();
    const id = await grant(['conversations']);
    const me = (await call('GET', '/api/v1/me', asAgent)).json();
    expect(me.supportAccess).toMatchObject({ areas: ['conversations'], inUse: false });
    const op = await opCookie(opA);
    expect((await ops('POST', `${TENANT_A}/support/sessions`, op)).statusCode).toBe(201);
    expect((await call('GET', '/api/v1/me', asAgent)).json().supportAccess.inUse).toBe(true);
    expect((await call('POST', `${BASE}/${id}/revoke`, asAdmin)).statusCode).toBe(403);
    const r = await call('POST', `${BASE}/${id}/revoke`, asOwner);
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ id, state: 'revoked', revokedBy: { id: ownerId } });
    const twice = await call('POST', `${BASE}/${id}/revoke`, asOwner);
    expect(twice.statusCode).toBe(409);
    expect(twice.json().error).toBe('not_active');
    expect((await call('POST', `${BASE}/not-a-uuid/revoke`, asOwner)).statusCode).toBe(404);
    expect((await call('GET', '/api/v1/me', asAgent)).json().supportAccess).toBeNull();
    // The page shows the grant in the history with its session, ended by the revoke (D13).
    const view = SupportAccessView.parse((await call('GET', BASE, asOwner)).json());
    expect(view.current).toBeNull();
    expect(view.history[0]).toMatchObject({ id, state: 'revoked' });
    expect(view.history[0]!.sessions[0]).toMatchObject({
      operatorName: 'Sam Support',
      endReason: 'revoked',
    });
  });
});

describe('operator: sessions and reads (AC-2, AC-4, AC-5, AC-6)', () => {
  it('needs step-up and a grant; binds to one operator; refuses a suspended tenant', async () => {
    const stale = await opCookie(opA, true);
    expect((await ops('POST', `${TENANT_A}/support/sessions`, stale)).json().error).toBe(
      'step_up_required',
    );
    const op = await opCookie(opA);
    const none = await ops('POST', `${TENANT_A}/support/sessions`, op);
    expect(none.statusCode).toBe(409);
    expect(none.json().error).toBe('no_grant');
    await grant();
    const detail = (await ops('GET', TENANT_A, op)).json();
    expect(detail.support).toMatchObject({ grant: { operator: null }, mySession: null });
    const started = await ops('POST', `${TENANT_A}/support/sessions`, op);
    expect(started.statusCode).toBe(201);
    expect(started.json()).toMatchObject({
      tenant: { id: TENANT_A, name: expect.any(String) },
      areas: ['conversations', 'knowledge'],
    });
    const resumed = await ops('POST', `${TENANT_A}/support/sessions`, op);
    expect(resumed.statusCode).toBe(200);
    expect(resumed.json().id).toBe(started.json().id);
    const after = (await ops('GET', TENANT_A, op)).json();
    expect(after.support).toMatchObject({
      grant: { operator: { id: opA, name: 'Sam Support' } },
      mySession: { id: started.json().id },
    });
    const other = await ops('POST', `${TENANT_A}/support/sessions`, await opCookie(opB));
    expect(other.statusCode).toBe(409);
    expect(other.json().error).toBe('grant_in_use');
    await q(
      `update tenants set status = 'suspended', suspended_at = now(), suspend_reason = 'security' where id = $1`,
      [TENANT_B],
    );
    try {
      await q(
        `insert into support_grants (tenant_id, areas, hours, expires_at) values ($1, '{knowledge}', 1, now() + interval '1 hour')`,
        [TENANT_B],
      );
      const susp = await ops('POST', `${TENANT_B}/support/sessions`, op);
      expect(susp.statusCode).toBe(409);
      expect(susp.json().error).toBe('tenant_suspended');
    } finally {
      await q(
        `update tenants set status = 'active', suspended_at = null, suspend_reason = null where id = $1`,
        [TENANT_B],
      );
    }
  });

  it('reads the granted areas of its tenant only, each read audited once in both logs', async () => {
    await grant(['conversations']);
    const op = await opCookie(opA);
    expect((await ops('GET', `${TENANT_A}/support/conversations`, op)).json()).toMatchObject({
      error: 'support_ended',
      reason: 'no_session',
    });
    await ops('POST', `${TENANT_A}/support/sessions`, op);
    const before = await counts(TENANT_A);
    const list = await ops('GET', `${TENANT_A}/support/conversations`, op);
    expect(list.statusCode).toBe(200);
    expect(list.json().conversations.map((c: { id: string }) => c.id)).toEqual([convId]);
    const one = await ops('GET', `${TENANT_A}/support/conversations/${convId}`, op);
    expect(one.statusCode).toBe(200);
    expect(one.json().thread.messages.map((m: { body: string }) => m.body)).toEqual([
      `message 0 of ${TENANT_A}`,
      `message 1 of ${TENANT_A}`,
      `message 2 of ${TENANT_A}`,
    ]);
    const earlier = await ops(
      'GET',
      `${TENANT_A}/support/conversations/${convId}/messages?before=3`,
      op,
    );
    expect(earlier.json().messages).toHaveLength(2);
    expect(
      (
        await ops(
          'GET',
          `${TENANT_A}/support/conversations/00000000-0000-4000-8000-00000000dead`,
          op,
        )
      ).statusCode,
    ).toBe(404);
    const kb = await ops('GET', `${TENANT_A}/support/facts`, op);
    expect(kb.statusCode).toBe(403);
    expect(kb.json().error).toBe('area_not_granted');
    expect((await ops('GET', `${TENANT_A}/support/sources`, op)).json().error).toBe(
      'area_not_granted',
    );
    // Four successful reads (list, conversation, earlier messages, the 404's read): one entry each.
    const afterReads = await counts(TENANT_A);
    expect(afterReads.chain - before.chain).toBe(4);
    expect(afterReads.ops - before.ops).toBe(4);
    const viewed = await q(
      `select detail from operator_audit where operator_id = $1 and action = 'support.viewed' order by seq`,
      [opA],
    );
    expect(viewed.map((r) => r.detail.view)).toEqual([
      'conversations',
      'conversation',
      'messages',
      'conversation',
    ]);
    expect(viewed[1]!.detail.conversationId).toBe(convId);
    // Another tenant: no session there, and no grant.
    expect((await ops('GET', `${TENANT_B}/support/conversations`, op)).json().reason).toBe(
      'no_session',
    );
    // Search text is never audited.
    await ops('GET', `${TENANT_A}/support/conversations?view=closed`, op);
    const chain = await q(
      `select payload from audit_entries where tenant_id = $1 and event_type = 'support.viewed'`,
      [TENANT_A],
    );
    expect(JSON.stringify(chain)).not.toContain('closed');
  });

  it('reads facts and sources under a knowledge grant, without the conversation area', async () => {
    await grant(['knowledge']);
    const op = await opCookie(opA);
    await ops('POST', `${TENANT_A}/support/sessions`, op);
    const facts = await ops('GET', `${TENANT_A}/support/facts?q=delivery`, op);
    expect(facts.statusCode).toBe(200);
    expect(
      facts.json().facts.map((f: { value: { question: string } }) => f.value.question),
    ).toEqual([`Delivery for ${TENANT_A}?`]);
    const sources = await ops('GET', `${TENANT_A}/support/sources`, op);
    expect(sources.statusCode).toBe(200);
    expect(sources.json()).toHaveProperty('sources');
    expect((await ops('GET', `${TENANT_A}/support/conversations`, op)).json().error).toBe(
      'area_not_granted',
    );
    const audit = await q(
      `select payload from audit_entries where tenant_id = $1 and event_type = 'support.viewed' order by seq desc limit 1`,
      [TENANT_A],
    );
    expect(JSON.stringify(audit)).not.toContain('delivery');
  });

  it.each([
    ['revoked', `update support_grants set revoked_at = now()`],
    [
      'expired',
      `update support_grants set granted_at = now() - interval '2 hours', expires_at = now() - interval '1 minute'`,
    ],
    ['idle', `update support_sessions set last_seen_at = now() - interval '31 minutes'`],
  ])('a %s session answers support_ended and is ended once', async (reason, change) => {
    await grant();
    const op = await opCookie(opA);
    await ops('POST', `${TENANT_A}/support/sessions`, op);
    await q(change);
    for (let i = 0; i < 2; i++) {
      const r = await ops('GET', `${TENANT_A}/support/conversations`, op);
      expect(r.statusCode).toBe(403);
      expect(SupportEnded.parse(r.json()).reason).toBe(reason);
    }
    expect((await ops('GET', `${TENANT_A}/support/session`, op)).json().reason).toBe(reason);
    const ended = await q(
      `select count(*)::int as n from operator_audit where operator_id = $1 and action = 'support.session_ended' and detail->>'reason' = $2`,
      [opA, reason],
    );
    expect(ended[0]!.n).toBeGreaterThanOrEqual(1);
    const rows = await q(`select end_reason from support_sessions`);
    expect(rows).toEqual([{ end_reason: reason }]);
  });

  it('an open session reads nothing once its tenant is suspended (D4)', async () => {
    await grant();
    const op = await opCookie(opA);
    expect((await ops('POST', `${TENANT_A}/support/sessions`, op)).statusCode).toBe(201);
    expect((await ops('GET', `${TENANT_A}/support/facts`, op)).statusCode).toBe(200);
    const before = await counts(TENANT_A);
    await q(
      `update tenants set status = 'suspended', suspended_at = now(), suspend_reason = 'security' where id = $1`,
      [TENANT_A],
    );
    try {
      for (const path of ['support/facts', 'support/conversations', 'support/session']) {
        const r = await ops('GET', `${TENANT_A}/${path}`, op);
        expect(r.statusCode, path).toBe(409);
        expect(r.json().error, path).toBe('tenant_suspended');
      }
      // No read ran, so nothing was audited.
      expect(await counts(TENANT_A)).toEqual(before);
    } finally {
      await q(
        `update tenants set status = 'active', suspended_at = null, suspend_reason = null where id = $1`,
        [TENANT_A],
      );
    }
    expect((await ops('GET', `${TENANT_A}/support/facts`, op)).statusCode).toBe(200);
  });

  it('End session ends it (operator) and sign-out ends it (signed_out); the chain verifies', async () => {
    await grant();
    const op = await opCookie(opA);
    await ops('POST', `${TENANT_A}/support/sessions`, op);
    await ops('GET', `${TENANT_A}/support/facts`, op);
    expect((await ops('POST', `${TENANT_A}/support/end`, op)).statusCode).toBe(204);
    expect((await ops('POST', `${TENANT_A}/support/end`, op)).statusCode).toBe(204);
    expect((await ops('GET', `${TENANT_A}/support/facts`, op)).json().reason).toBe('operator');
    await ops('POST', `${TENANT_A}/support/sessions`, op);
    expect((await call('POST', '/ops/v1/auth/sign-out', op)).statusCode).toBeLessThan(300);
    expect(await q(`select end_reason from support_sessions order by started_at`)).toEqual([
      { end_reason: 'operator' },
      { end_reason: 'signed_out' },
    ]);
    const r = await verifyChain(tdb.zone('dashboard'), TENANT_A);
    expect(r.ok).toBe(true);
  });
});
