/**
 * Support access grants and sessions on the real schema (FEAT-063 T3; AC-1, AC-2, AC-5, AC-6):
 * grants in the dashboard zone, sessions in the operator zone.
 */
import { withTenant } from '@kaki/db';
import { startTestDatabase, TENANT_A, TENANT_B, type TestDatabase } from '@kaki/db/testing';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { signOutOperator, signOutOperatorEverywhere } from '../src/operators/index.js';
import {
  createGrant,
  endSupportSession,
  liveGrant,
  revokeGrant,
  startSupportSession,
  SupportError,
  supportSessionState,
  supportView,
  type SupportActor,
} from '../src/support/index.js';

let tdb: TestDatabase;
let owner: pg.Client;
let ownerA: string;
let opA: SupportActor;
let opB: SupportActor;

const dash = <T>(t: string, fn: Parameters<typeof withTenant<T>>[2]) =>
  withTenant(tdb.zone('dashboard'), t, fn);
const ops = <T>(t: string, fn: Parameters<typeof withTenant<T>>[2]) =>
  withTenant(tdb.zone('operator'), t, fn);
const names = async (ids: string[]) => new Map(ids.map((id) => [id, `name-${id.slice(0, 4)}`]));

async function operator(email: string, name: string): Promise<SupportActor> {
  const id = (
    await owner.query<{ id: string }>(
      `insert into operators (email, display_name) values ($1, $2) returning id`,
      [email, name],
    )
  ).rows[0]!.id;
  return { operatorId: id, operatorName: name, operatorSessionId: await consoleSession(id) };
}
async function consoleSession(operatorId: string) {
  return (
    await owner.query<{ id: string }>(
      `insert into operator_sessions (operator_id, token_hash, expires_at, two_step_at)
       values ($1, decode(md5(random()::text), 'hex'), now() + interval '8 hours', now()) returning id`,
      [operatorId],
    )
  ).rows[0]!.id;
}
const chain = async (t: string, action: string) =>
  (
    await owner.query<{ payload: Record<string, unknown>; actor_ref: string }>(
      `select payload, actor_ref from audit_entries where tenant_id = $1 and event_type = $2 order by seq`,
      [t, action],
    )
  ).rows;
const opsAudit = async (operatorId: string, action: string) =>
  (
    await owner.query<{ detail: Record<string, unknown>; target_tenant_id: string }>(
      `select detail, target_tenant_id from operator_audit where operator_id = $1 and action = $2 order by seq`,
      [operatorId, action],
    )
  ).rows;
const grant = (t = TENANT_A, areas: ('conversations' | 'knowledge')[] = ['conversations']) =>
  dash(t, (tx) =>
    createGrant(tx, { tenantId: t, userId: ownerA, hours: 1, areas, note: 'please look' }),
  );
const code = (p: Promise<unknown>) =>
  p.then(
    () => 'ok',
    (e: unknown) => (e instanceof SupportError ? e.code : String(e)),
  );

beforeAll(async () => {
  tdb = await startTestDatabase();
  owner = new pg.Client({ connectionString: tdb.ownerUrl });
  await owner.connect();
  ownerA = (
    await owner.query<{ user_id: string }>(
      `select user_id from memberships where tenant_id = $1 and role = 'owner' limit 1`,
      [TENANT_A],
    )
  ).rows[0]!.user_id;
  opA = await operator('sup-a@kakiagent.test', 'Sam Support');
  opB = await operator('sup-b@kakiagent.test', 'Bea Support');
});

afterEach(async () => {
  await owner.query(`delete from support_sessions`);
  await owner.query(`delete from support_grants`);
  await owner.query(
    `update tenants set status = 'active', suspended_at = null, suspend_reason = null`,
  );
});

afterAll(async () => {
  await owner?.end();
  await tdb?.stop();
});

describe('grants (FEAT-063 §5.1; AC-1, AC-2, AC-7)', () => {
  it('creates one live grant, audits it without the note, and refuses a second', async () => {
    const id = await grant();
    expect(await code(grant())).toBe('grant_exists');
    const [entry] = (await chain(TENANT_A, 'support.granted')).slice(-1);
    expect(entry!.payload).toEqual({ areas: ['conversations'], hours: 1 });
    expect(JSON.stringify(entry)).not.toContain('please look');
    const view = await dash(TENANT_A, (tx) => supportView(tx, names));
    expect(view.current).toMatchObject({ id, state: 'active', note: 'please look', hours: 1 });
    expect(view.current!.grantedBy).toEqual({ id: ownerA, name: `name-${ownerA.slice(0, 4)}` });
    // Another tenant's grant is independent.
    await grant(TENANT_B);
  });

  it('concurrent grants leave exactly one live', async () => {
    const results = await Promise.all([code(grant()), code(grant()), code(grant())]);
    expect(results.filter((r) => r === 'ok')).toHaveLength(1);
    expect(results.filter((r) => r === 'grant_exists')).toHaveLength(2);
  });

  it('revokes a live grant once; not_active twice; not_found for another tenant', async () => {
    const id = await grant();
    await dash(TENANT_A, (tx) =>
      revokeGrant(tx, { tenantId: TENANT_A, userId: ownerA, grantId: id }),
    );
    expect(
      await code(
        dash(TENANT_A, (tx) =>
          revokeGrant(tx, { tenantId: TENANT_A, userId: ownerA, grantId: id }),
        ),
      ),
    ).toBe('not_active');
    expect(
      await code(
        dash(TENANT_B, (tx) =>
          revokeGrant(tx, { tenantId: TENANT_B, userId: ownerA, grantId: id }),
        ),
      ),
    ).toBe('not_found');
    expect((await chain(TENANT_A, 'support.revoked')).length).toBeGreaterThan(0);
    const view = await dash(TENANT_A, (tx) => supportView(tx, names));
    expect(view.current).toBeNull();
    expect(view.history[0]).toMatchObject({ id, state: 'revoked' });
    expect(await dash(TENANT_A, (tx) => liveGrant(tx))).toBeNull();
    // A new grant may follow.
    await grant();
  });

  it('an expired grant shows as expired and allows a new one', async () => {
    const id = await grant();
    await owner.query(
      `update support_grants set granted_at = now() - interval '2 hours', expires_at = now() - interval '1 hour' where id = $1`,
      [id],
    );
    const view = await dash(TENANT_A, (tx) => supportView(tx, names));
    expect(view.history[0]).toMatchObject({ id, state: 'expired' });
    expect(await code(grant())).toBe('ok');
  });
});

describe('sessions (FEAT-063 §5.1; AC-2, AC-4, AC-5, AC-6)', () => {
  it('starts and binds, reuses the open session, and refuses another operator', async () => {
    expect(await code(ops(TENANT_A, (tx) => startSupportSession(tx, TENANT_A, opA)))).toBe(
      'no_grant',
    );
    const g = await grant();
    const first = await ops(TENANT_A, (tx) => startSupportSession(tx, TENANT_A, opA));
    expect(first.created).toBe(true);
    expect(first.session).toMatchObject({ grantId: g, areas: ['conversations'] });
    const again = await ops(TENANT_A, (tx) => startSupportSession(tx, TENANT_A, opA));
    expect(again).toMatchObject({ created: false, session: { id: first.session.id } });
    expect(await code(ops(TENANT_A, (tx) => startSupportSession(tx, TENANT_A, opB)))).toBe(
      'grant_in_use',
    );
    const bound = await owner.query(
      `select operator_id, operator_name from support_grants where id = $1`,
      [g],
    );
    expect(bound.rows[0]).toEqual({ operator_id: opA.operatorId, operator_name: 'Sam Support' });
    // One start in each log, with IDs only.
    const started = await chain(TENANT_A, 'support.session_started');
    expect(started.at(-1)!.payload).toEqual({ grantId: g, sessionId: first.session.id });
    expect((await opsAudit(opA.operatorId, 'support.session_started')).at(-1)).toEqual({
      detail: { grantId: g },
      target_tenant_id: TENANT_A,
    });
    const state = await ops(TENANT_A, (tx) => supportSessionState(tx, TENANT_A, opA));
    expect(state).toMatchObject({ open: true, session: { id: first.session.id } });
    const live = await dash(TENANT_A, (tx) => liveGrant(tx));
    expect(live).toMatchObject({ areas: ['conversations'], inUse: true });
  });

  it('refuses a suspended tenant', async () => {
    await grant();
    await owner.query(
      `update tenants set status = 'suspended', suspended_at = now(), suspend_reason = 'security' where id = $1`,
      [TENANT_A],
    );
    expect(await code(ops(TENANT_A, (tx) => startSupportSession(tx, TENANT_A, opA)))).toBe(
      'tenant_suspended',
    );
  });

  it.each([
    ['revoked', `update support_grants set revoked_at = now()`],
    [
      'expired',
      `update support_grants set granted_at = now() - interval '2 hours', expires_at = now() - interval '1 minute'`,
    ],
    ['idle', `update support_sessions set last_seen_at = now() - interval '31 minutes'`],
  ] as const)('ends a %s session once, in both logs', async (reason, change) => {
    await grant();
    const { session } = await ops(TENANT_A, (tx) => startSupportSession(tx, TENANT_A, opA));
    const before = (await opsAudit(opA.operatorId, 'support.session_ended')).length;
    await owner.query(change);
    for (let i = 0; i < 2; i++)
      expect(await ops(TENANT_A, (tx) => supportSessionState(tx, TENANT_A, opA))).toEqual({
        open: false,
        reason,
      });
    const ended = await opsAudit(opA.operatorId, 'support.session_ended');
    expect(ended.length).toBe(before + 1);
    expect(ended.at(-1)!.detail).toEqual({ sessionId: session.id, reason });
    const row = await owner.query(`select end_reason from support_sessions where id = $1`, [
      session.id,
    ]);
    expect(row.rows[0].end_reason).toBe(reason);
    expect((await chain(TENANT_A, 'support.session_ended')).at(-1)!.payload).toMatchObject({
      reason,
    });
  });

  it('the Owner sees a revoked grant’s open session as ended (D13)', async () => {
    const g = await grant();
    await ops(TENANT_A, (tx) => startSupportSession(tx, TENANT_A, opA));
    await dash(TENANT_A, (tx) =>
      revokeGrant(tx, { tenantId: TENANT_A, userId: ownerA, grantId: g }),
    );
    const view = await dash(TENANT_A, (tx) => supportView(tx, names));
    expect(view.history[0]!.sessions[0]).toMatchObject({
      operatorName: 'Sam Support',
      endReason: 'revoked',
    });
    expect(view.history[0]!.sessions[0]!.endedAt).toBe(view.history[0]!.revokedAt);
  });

  it('End session closes it (operator); a later state says so; End is idempotent', async () => {
    await grant();
    await ops(TENANT_A, (tx) => startSupportSession(tx, TENANT_A, opA));
    await ops(TENANT_A, (tx) => endSupportSession(tx, TENANT_A, opA));
    await ops(TENANT_A, (tx) => endSupportSession(tx, TENANT_A, opA));
    expect(await ops(TENANT_A, (tx) => supportSessionState(tx, TENANT_A, opA))).toEqual({
      open: false,
      reason: 'operator',
    });
    // A new session may start on the same grant.
    expect((await ops(TENANT_A, (tx) => startSupportSession(tx, TENANT_A, opA))).created).toBe(
      true,
    );
  });

  it('sign-out closes this console session’s support sessions; everywhere closes all', async () => {
    await grant(TENANT_A);
    await grant(TENANT_B, ['knowledge']);
    const other = { ...opA, operatorSessionId: await consoleSession(opA.operatorId) };
    const a = await ops(TENANT_A, (tx) => startSupportSession(tx, TENANT_A, opA));
    const b = await ops(TENANT_B, (tx) => startSupportSession(tx, TENANT_B, other));
    await signOutOperator(tdb.zone('operator'), {
      sessionId: opA.operatorSessionId,
      operatorId: opA.operatorId,
    });
    const reasons = async () =>
      Object.fromEntries(
        (await owner.query(`select id, end_reason from support_sessions`)).rows.map((r) => [
          r.id,
          r.end_reason,
        ]),
      );
    expect(await reasons()).toEqual({ [a.session.id]: 'signed_out', [b.session.id]: null });
    await signOutOperatorEverywhere(tdb.zone('operator'), {
      sessionId: other.operatorSessionId,
      operatorId: opA.operatorId,
    });
    expect(await reasons()).toEqual({ [a.session.id]: 'signed_out', [b.session.id]: 'signed_out' });
    expect((await chain(TENANT_B, 'support.session_ended')).at(-1)!.payload).toMatchObject({
      reason: 'signed_out',
    });
    // The operator's next state after a new sign-in reads the ended session.
    opA = { ...opA, operatorSessionId: await consoleSession(opA.operatorId) };
    expect(await ops(TENANT_A, (tx) => supportSessionState(tx, TENANT_A, opA))).toEqual({
      open: false,
      reason: 'signed_out',
    });
  });
});
