/**
 * Ownership transfer and tenant deletion over HTTP (AUTH-06, AUTH-07, AUTH-03, GOV-01; FEAT-010
 * §3, §5.4; AC-1–AC-7, AC-9): re-auth on request, accept, delete and restore; Owner-only routes;
 * every §3 error; the `tenant_deleting` gate, the Owner's export while deleting, `/me`, the
 * operator console's state and 409s; the chain verifies after each.
 */
import { OPS_COOKIE } from '@kaki/contracts';
import { startTestDatabase, TENANT_A, TENANT_B, type TestDatabase } from '@kaki/db/testing';
import { verifyChain } from '@kaki/governance';
import { hashToken, newSessionToken } from '@kaki/identity';
import { addOperator } from '@kaki/identity/operators';
import type { Publisher } from '@kaki/platform';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { buildApp } from '../src/app.js';
import { sessionCookie, testApp } from './support.js';

let tdb: TestDatabase;
let app: Awaited<ReturnType<typeof buildApp>>;
let owner: pg.Client;
const published: { channel: string; event: unknown }[] = [];
const publisher: Publisher = {
  publish: async (channel: string, event: unknown) => {
    published.push({ channel, event });
  },
  close: async () => {},
} as Publisher;

const ids: Record<string, string> = {};
const cookies: Record<string, string> = {};

type Method = 'GET' | 'POST' | 'PUT';
const call = (method: Method, url: string, cookie: string, payload?: unknown) =>
  app.inject({
    method,
    url: url.startsWith('/ops/') ? url : `/api/v1${url}`,
    headers: { cookie },
    ...(payload !== undefined ? { payload: payload as Record<string, unknown> } : {}),
  });
const widgetConfig = (key: string) =>
  app.inject({
    method: 'GET',
    url: `/widget/v1/config?key=${key}`,
    headers: { origin: 'http://localhost:5175' },
  });
const q = async (sql: string, args: unknown[] = []) => (await owner.query(sql, args)).rows;
const reauth = (who: string, fresh = true) =>
  q(`update sessions set reauth_at = now() - ($2 || ' minutes')::interval where user_id = $1`, [
    ids[who],
    fresh ? '0' : '11',
  ]);
const roleOf = async (t: string, who: string) =>
  (await q(`select role from memberships where tenant_id = $1 and user_id = $2`, [t, ids[who]]))[0]
    ?.role;
const chain = async (t: string, event: string) =>
  (
    await q(
      `select count(*)::int as n from audit_entries where tenant_id = $1 and event_type = $2`,
      [t, event],
    )
  )[0]!.n as number;
async function opCookie(operatorId: string) {
  const token = newSessionToken();
  await q(
    `insert into operator_sessions (operator_id, token_hash, expires_at, two_step_at, step_up_at)
     values ($1, $2, now() + interval '8 hours', now(), now())`,
    [operatorId, hashToken(token)],
  );
  return `${OPS_COOKIE}=${token}`;
}

beforeAll(async () => {
  tdb = await startTestDatabase();
  app = await testApp(tdb, { publisher });
  owner = new pg.Client({ connectionString: tdb.ownerUrl });
  await owner.connect();
  ids.ownerA = (await q(`select id from users where email = 'owner@kaki-bakery.test'`))[0]!.id;
  ids.ownerB = (await q(`select id from users where email = 'owner@second-tenant.test'`))[0]!.id;
  for (const [key, email, t, role] of [
    ['adminA', 'admin@own.test', TENANT_A, 'admin'],
    ['agentA', 'agent@own.test', TENANT_A, 'agent'],
    ['offA', 'off@own.test', TENANT_A, 'admin'],
    ['adminB', 'admin@del.test', TENANT_B, 'admin'],
    ['outsider', 'outsider@own.test', TENANT_B, 'agent'],
  ] as const) {
    ids[key] = (await q(`insert into users (email) values ($1) returning id`, [email]))[0]!.id;
    await q(`insert into memberships (tenant_id, user_id, role, status) values ($1, $2, $3, $4)`, [
      t,
      ids[key],
      role,
      key === 'offA' ? 'deactivated' : 'active',
    ]);
  }
  for (const [key, email] of [
    ['ownerA', 'owner@kaki-bakery.test'],
    ['ownerB', 'owner@second-tenant.test'],
    ['adminA', 'admin@own.test'],
    ['agentA', 'agent@own.test'],
    ['adminB', 'admin@del.test'],
  ] as const)
    cookies[key] = await sessionCookie(tdb, email);
});

beforeEach(() => {
  published.length = 0;
});

afterAll(async () => {
  await app?.close();
  await owner?.end();
});

describe('ownership transfer (AC-1–AC-4)', () => {
  it('GET /ownership is the Owner’s; it lists active Admins only', async () => {
    const r = await call('GET', '/ownership', cookies.ownerA!);
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({
      admins: [{ userId: ids.adminA, email: 'admin@own.test' }],
      transfer: null,
      deletion: null,
    });
    for (const who of ['adminA', 'agentA'])
      expect((await call('GET', '/ownership', cookies[who]!)).statusCode).toBe(403);
  });

  it('a request needs re-auth and an active Admin; one at a time', async () => {
    await reauth('ownerA', false);
    const stale = await call('POST', '/ownership/transfer', cookies.ownerA!, {
      userId: ids.adminA,
    });
    expect(stale.statusCode).toBe(403);
    expect(stale.json().error).toBe('reauth_required');
    expect(await q(`select 1 from ownership_transfers`)).toHaveLength(0);

    await reauth('ownerA');
    for (const target of ['agentA', 'offA', 'ownerA', 'outsider']) {
      const r = await call('POST', '/ownership/transfer', cookies.ownerA!, { userId: ids[target] });
      expect(r.statusCode, target).toBe(400);
      expect(r.json().error).toBe('not_admin');
    }
    expect(
      (await call('POST', '/ownership/transfer', cookies.adminA!, { userId: ids.adminA }))
        .statusCode,
    ).toBe(403);
    const ok = await call('POST', '/ownership/transfer', cookies.ownerA!, { userId: ids.adminA });
    expect(ok.statusCode).toBe(201);
    expect(ok.json()).toMatchObject({
      to: { userId: ids.adminA, email: 'admin@own.test' },
      from: { userId: ids.ownerA },
      state: 'pending',
    });
    const again = await call('POST', '/ownership/transfer', cookies.ownerA!, {
      userId: ids.adminA,
    });
    expect(again.statusCode).toBe(409);
    expect(again.json().error).toBe('transfer_pending');
    expect(await chain(TENANT_A, 'ownership.transfer_requested')).toBe(1);
  });

  it('the target sees it on /me and /ownership/incoming; others see nothing', async () => {
    const me = (await call('GET', '/me', cookies.adminA!)).json();
    expect(me.incomingTransfer).toMatchObject({ id: expect.any(String) });
    const inc = await call('GET', '/ownership/incoming', cookies.adminA!);
    expect(inc.json()).toMatchObject({
      from: { email: 'owner@kaki-bakery.test' },
      state: 'pending',
      business: expect.any(String),
    });
    expect((await call('GET', '/ownership/incoming', cookies.agentA!)).json()).toBeNull();
    expect((await call('GET', '/me', cookies.agentA!)).json().incomingTransfer).toBeNull();
  });

  it('accept: another member 404, no re-auth 403, then the roles swap and both hear it', async () => {
    const id = (await call('GET', '/ownership/incoming', cookies.adminA!)).json().id as string;
    expect(
      (await call('POST', `/ownership/incoming/${id}/accept`, cookies.agentA!)).statusCode,
    ).toBe(404);
    await reauth('adminA', false);
    const stale = await call('POST', `/ownership/incoming/${id}/accept`, cookies.adminA!);
    expect(stale.statusCode).toBe(403);
    expect(stale.json().error).toBe('reauth_required');

    await reauth('adminA');
    const ok = await call('POST', `/ownership/incoming/${id}/accept`, cookies.adminA!);
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toEqual({ role: 'owner' });
    expect(await roleOf(TENANT_A, 'adminA')).toBe('owner');
    expect(await roleOf(TENANT_A, 'ownerA')).toBe('admin');
    expect(published.map((p) => p.event)).toEqual([
      { type: 'role_changed' },
      { type: 'role_changed' },
    ]);
    // The new Owner passes the Owner checks; the old one doesn't (no session revoked, D4).
    expect((await call('GET', '/ownership', cookies.adminA!)).statusCode).toBe(200);
    expect((await call('GET', '/ownership', cookies.ownerA!)).statusCode).toBe(403);
    expect((await call('GET', '/me', cookies.adminA!)).json().role).toBe('owner');

    // Hand it back.
    await reauth('adminA');
    const back = await call('POST', '/ownership/transfer', cookies.adminA!, {
      userId: ids.ownerA,
    });
    expect(back.statusCode).toBe(201);
    await reauth('ownerA');
    expect(
      (await call('POST', `/ownership/incoming/${back.json().id}/accept`, cookies.ownerA!))
        .statusCode,
    ).toBe(200);
    expect(await roleOf(TENANT_A, 'ownerA')).toBe('owner');
    expect((await verifyChain(tdb.zone('dashboard'), TENANT_A)).ok).toBe(true);
  });

  it('decline, cancel and expiry answer not_pending and transfer_expired', async () => {
    await reauth('ownerA');
    const t1 = (
      await call('POST', '/ownership/transfer', cookies.ownerA!, { userId: ids.adminA })
    ).json().id as string;
    expect(
      (await call('POST', `/ownership/incoming/${t1}/decline`, cookies.adminA!)).statusCode,
    ).toBe(204);
    await reauth('adminA');
    const late = await call('POST', `/ownership/incoming/${t1}/accept`, cookies.adminA!);
    expect(late.statusCode).toBe(409);
    expect(late.json().error).toBe('not_pending');

    const t2 = (
      await call('POST', '/ownership/transfer', cookies.ownerA!, { userId: ids.adminA })
    ).json().id as string;
    const c = await call('POST', `/ownership/transfer/${t2}/cancel`, cookies.ownerA!);
    expect(c.statusCode).toBe(200);
    expect(c.json().state).toBe('cancelled');
    const c2 = await call('POST', `/ownership/transfer/${t2}/cancel`, cookies.ownerA!);
    expect(c2.statusCode).toBe(409);
    expect(c2.json().error).toBe('not_pending');

    const t3 = (
      await call('POST', '/ownership/transfer', cookies.ownerA!, { userId: ids.adminA })
    ).json().id as string;
    await q(
      `update ownership_transfers set created_at = now() - interval '8 days',
              expires_at = now() - interval '1 day' where id = $1`,
      [t3],
    );
    const exp = await call('POST', `/ownership/incoming/${t3}/accept`, cookies.adminA!);
    expect(exp.statusCode).toBe(409);
    expect(exp.json().error).toBe('transfer_expired');
    const dec = await call('POST', `/ownership/incoming/${t3}/decline`, cookies.adminA!);
    expect(dec.json().error).toBe('transfer_expired');
    // An expired one doesn't block a new request.
    expect(
      (await call('POST', '/ownership/transfer', cookies.ownerA!, { userId: ids.adminA }))
        .statusCode,
    ).toBe(201);
    expect((await verifyChain(tdb.zone('dashboard'), TENANT_A)).ok).toBe(true);
  });
});

describe('tenant deletion (AC-5–AC-7)', () => {
  let op: string;
  beforeAll(async () => {
    op = await opCookie((await addOperator(tdb.zone('operator'), 'ops@own.test', 'Ops Own')).id);
  });

  it('only the Owner, with re-auth and the exact name', async () => {
    const name = (await q(`select name from tenants where id = $1`, [TENANT_B]))[0]!.name as string;
    expect(
      (await call('POST', '/tenant/deletion', cookies.adminB!, { confirmName: name })).statusCode,
    ).toBe(403);
    await reauth('ownerB', false);
    const stale = await call('POST', '/tenant/deletion', cookies.ownerB!, { confirmName: name });
    expect(stale.json().error).toBe('reauth_required');
    await reauth('ownerB');
    const wrong = await call('POST', '/tenant/deletion', cookies.ownerB!, {
      confirmName: 'Another business',
    });
    expect(wrong.statusCode).toBe(400);
    expect(wrong.json().error).toBe('name_mismatch');
    expect(await chain(TENANT_B, 'tenant.deletion_scheduled')).toBe(0);

    const ok = await call('POST', '/tenant/deletion', cookies.ownerB!, {
      confirmName: ` ${name.toLowerCase()} `,
    });
    expect(ok.statusCode).toBe(201);
    expect(ok.json()).toMatchObject({ requestedBy: { userId: ids.ownerB }, restorable: true });
    expect(published).toContainEqual({
      channel: expect.stringContaining(TENANT_B),
      event: { type: 'tenant_deleting' },
    });
    const again = await call('POST', '/tenant/deletion', cookies.ownerB!, { confirmName: name });
    expect(again.statusCode).toBe(409);
    expect(again.json().error).toBe('already_scheduled');
  });

  it('while deleting: tenant routes 403, the schedule and the Owner’s export stay open', async () => {
    for (const who of ['ownerB', 'adminB']) {
      const r = await call('GET', '/channels', cookies[who]!);
      expect(r.statusCode).toBe(403);
      expect(r.json().error).toBe('tenant_deleting');
    }
    await reauth('ownerB');
    const t = await call('POST', '/ownership/transfer', cookies.ownerB!, { userId: ids.adminB });
    expect(t.json().error).toBe('tenant_deleting');

    const d = await call('GET', '/tenant/deletion', cookies.adminB!);
    expect(d.statusCode).toBe(200);
    expect(d.json()).toMatchObject({ restorable: true });
    const me = (await call('GET', '/me', cookies.adminB!)).json();
    expect(me.tenant).toMatchObject({
      status: 'deleting',
      deletion: { deleteAfter: d.json().deleteAfter },
    });

    expect((await call('GET', '/exports', cookies.ownerB!)).statusCode).toBe(200);
    // AC-5, D7 (verify): the widget is refused like a suspended tenant's; the other stays up.
    expect((await widgetConfig('wk_dev_second')).statusCode).toBe(404);
    expect((await widgetConfig('wk_dev_bakery')).statusCode).toBe(200);
    const adminExport = await call('GET', '/exports', cookies.adminB!);
    expect(adminExport.statusCode).toBe(403);
    expect(adminExport.json().error).toBe('tenant_deleting');
  });

  it('the operator console lists it as deleting and refuses plan and suspension', async () => {
    const list = await call('GET', '/ops/v1/tenants?state=deleting', op);
    expect(list.statusCode).toBe(200);
    expect(list.json().items.map((i: { id: string }) => i.id)).toEqual([TENANT_B]);
    const detail = await call('GET', `/ops/v1/tenants/${TENANT_B}`, op);
    expect(detail.json()).toMatchObject({
      status: 'deleting',
      deletion: { deleteAfter: expect.any(String) },
    });
    const plan = await call('PUT', `/ops/v1/tenants/${TENANT_B}/plan`, op, { plan: 'pro' });
    expect(plan.statusCode).toBe(409);
    expect(plan.json().error).toBe('tenant_deleting');
    const sus = await call('POST', `/ops/v1/tenants/${TENANT_B}/suspend`, op, {
      reason: 'security',
    });
    expect(sus.statusCode).toBe(409);
    expect(sus.json().error).toBe('tenant_deleting');
  });

  it('restore: Owner with re-auth; routes work again; then not_scheduled and purge_started', async () => {
    expect((await call('POST', '/tenant/deletion/restore', cookies.adminB!)).statusCode).toBe(403);
    await reauth('ownerB', false);
    expect((await call('POST', '/tenant/deletion/restore', cookies.ownerB!)).json().error).toBe(
      'reauth_required',
    );
    await reauth('ownerB');
    const r = await call('POST', '/tenant/deletion/restore', cookies.ownerB!);
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ restored: true, channelsToReconnect: expect.any(Array) });
    expect((await call('GET', '/channels', cookies.adminB!)).statusCode).toBe(200);
    expect((await widgetConfig('wk_dev_second')).statusCode).toBe(200);
    expect((await call('GET', '/me', cookies.adminB!)).json().tenant).toMatchObject({
      status: 'active',
      deletion: null,
    });
    const again = await call('POST', '/tenant/deletion/restore', cookies.ownerB!);
    expect(again.statusCode).toBe(409);
    expect(again.json().error).toBe('not_scheduled');
    expect((await call('GET', '/tenant/deletion', cookies.ownerB!)).json()).toBeNull();
    expect((await verifyChain(tdb.zone('dashboard'), TENANT_B)).ok).toBe(true);

    const name = (await q(`select name from tenants where id = $1`, [TENANT_B]))[0]!.name;
    await reauth('ownerB');
    expect(
      (await call('POST', '/tenant/deletion', cookies.ownerB!, { confirmName: name })).statusCode,
    ).toBe(201);
    await q(`update tenants set purge_started_at = now() where id = $1`, [TENANT_B]);
    try {
      const late = await call('POST', '/tenant/deletion/restore', cookies.ownerB!);
      expect(late.statusCode).toBe(409);
      expect(late.json().error).toBe('purge_started');
    } finally {
      await q(
        `update tenants set purge_started_at = null, deletion_requested_at = null,
                deletion_requested_by = null, delete_after = null where id = $1`,
        [TENANT_B],
      );
    }
  });
});
