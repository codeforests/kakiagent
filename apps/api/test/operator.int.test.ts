/**
 * The operator API (DSH-06, AUTH-03; FEAT-070 §3, §5.4, §5.5; AC-1–AC-8): sign-in through the
 * mailed link with mandatory two-step, non-enumerating links with rate limits, step-up on
 * tenant changes, the tenant list/detail/audit, cookies kept apart from the dashboard's, and
 * what a suspended tenant's members see.
 */
import { OPS_COOKIE } from '@kaki/contracts';
import { startTestDatabase, TENANT_A, TENANT_B, type TestDatabase } from '@kaki/db/testing';
import { base32Decode, SESSION_COOKIE, totpAt, totpStep } from '@kaki/identity';
import { addOperator, disableOperator } from '@kaki/identity/operators';
import { channels, memoryRateLimiter, type RateLimiter } from '@kaki/platform';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { buildApp } from '../src/app.js';
import { fakeMailer, sessionCookie, testApp, tokenIn } from './support.js';

let tdb: TestDatabase;
let app: Awaited<ReturnType<typeof buildApp>>;
let owner: pg.Client;
const mailer = fakeMailer();
const published: { channel: string; event: unknown }[] = [];
const EMAIL = 'ops@kakiagent.test';
let opId: string;
/** The operator's base32 secret, once enrolled. */
let secret = '';
/** Replaced before each sign-in helper, so only the rate-limit case counts its own links. */
let limiter = memoryRateLimiter();
const rateLimiter: RateLimiter = {
  hit: (...args) => limiter.hit(...args),
  peek: (key) => limiter.peek(key),
  close: async () => {},
};

type Method = 'GET' | 'POST' | 'PUT' | 'DELETE';
const call = (method: Method, url: string, cookie?: string, payload?: unknown) =>
  app.inject({
    method,
    url: url.startsWith('/') ? url : `/ops/v1/${url}`,
    headers: cookie ? { cookie } : {},
    ...(payload !== undefined ? { payload: payload as Record<string, unknown> } : {}),
  });
const q = async (sql: string, args: unknown[] = []) => (await owner.query(sql, args)).rows;
/** A code for the current step; the replay guard is reset so every call gets a fresh one. */
async function code() {
  await owner.query(`update operators set last_used_step = null where id = $1`, [opId]);
  return totpAt(base32Decode(secret), totpStep(new Date()));
}
const opsCookieOf = (res: Awaited<ReturnType<typeof call>>) => {
  const c = res.cookies.find((x) => x.name === OPS_COOKIE)!;
  return { header: `${OPS_COOKIE}=${c.value}`, cookie: c };
};

/** Link → verify: a session cookie in state `enrol` or `challenge`. */
async function linkSession(email = EMAIL) {
  limiter = memoryRateLimiter();
  const before = mailer.sent.length;
  expect((await call('POST', 'auth/link', undefined, { email })).statusCode).toBe(202);
  expect(mailer.sent).toHaveLength(before + 1);
  const res = await call('POST', 'auth/verify', undefined, { token: tokenIn(mailer.sent.at(-1)!) });
  expect(res.statusCode).toBe(200);
  return { ...opsCookieOf(res), state: res.json().state as string };
}

/** A signed-in (state ok, step-up fresh) operator cookie. */
async function signedIn(): Promise<string> {
  const s = await linkSession();
  expect(s.state).toBe('challenge');
  const r = await call('POST', 'auth/challenge', s.header, { code: await code() });
  expect(r.statusCode).toBe(200);
  return s.header;
}

beforeAll(async () => {
  tdb = await startTestDatabase();
  owner = new pg.Client({ connectionString: tdb.ownerUrl });
  await owner.connect();
  opId = (await addOperator(tdb.zone('operator'), EMAIL, 'Ops One')).id;
  await addOperator(tdb.zone('operator'), 'gone@kakiagent.test', 'Gone');
  await disableOperator(tdb.zone('operator'), 'gone@kakiagent.test');
  app = await testApp(tdb, {
    mailer,
    rateLimiter,
    publisher: {
      publish: async (channel, event) => void published.push({ channel, event }),
      close: async () => {},
    },
  });
});

afterAll(async () => {
  await app?.close();
  await owner?.end();
  await tdb?.stop();
});

describe('operator sign-in (AC-1, AC-2, AC-3)', () => {
  it('enrols on the first link: 10 recovery codes, then ok with a fresh step-up', async () => {
    const s = await linkSession();
    expect(s.state).toBe('enrol');
    expect(s.cookie).toMatchObject({ path: '/ops/v1', httpOnly: true, sameSite: 'Strict' });
    expect(mailer.sent.at(-1)!.text).toContain('http://localhost:5174/verify#token=');
    expect((await call('GET', 'me', s.header)).json()).toMatchObject({
      operator: { id: opId, email: EMAIL, name: 'Ops One' },
      state: 'enrol',
      stepUpFresh: false,
    });
    expect((await call('GET', 'tenants', s.header)).json()).toMatchObject({
      error: 'two_step_required',
    });
    const start = await call('POST', 'auth/enrol/start', s.header);
    expect(start.statusCode).toBe(200);
    secret = start.json().secret;
    expect(start.json().otpauthUri).toMatch(/^otpauth:\/\/totp\//);
    const bad = await call('POST', 'auth/enrol/confirm', s.header, { code: '000000' });
    expect(bad.statusCode).toBe(400);
    expect(bad.json()).toMatchObject({ error: 'code_invalid', attemptsLeft: 4 });
    const ok = await call('POST', 'auth/enrol/confirm', s.header, { code: await code() });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().recoveryCodes).toHaveLength(10);
    expect((await call('GET', 'me', s.header)).json()).toMatchObject({
      state: 'ok',
      stepUpFresh: true,
    });
  });

  it('answers 202 alike for unknown and disabled addresses, mailing nothing', async () => {
    const before = mailer.sent.length;
    for (const email of ['nobody@kakiagent.test', 'gone@kakiagent.test']) {
      const r = await call('POST', 'auth/link', undefined, { email });
      expect(r.statusCode).toBe(202);
      expect(r.json()).toEqual({});
    }
    expect(mailer.sent).toHaveLength(before);
  });

  it('refuses the sixth link for one address in 15 minutes', async () => {
    const email = 'flood@kakiagent.test';
    for (let i = 0; i < 5; i++)
      expect((await call('POST', 'auth/link', undefined, { email })).statusCode).toBe(202);
    const r = await call('POST', 'auth/link', undefined, { email });
    expect(r.statusCode).toBe(429);
    expect(r.json().error).toBe('rate_limited');
  });

  it('a used link is link_invalid; a challenge takes a recovery code once', async () => {
    const s = await linkSession();
    expect(s.state).toBe('challenge');
    const token = tokenIn(mailer.sent.at(-1)!);
    const again = await call('POST', 'auth/verify', undefined, { token });
    expect(again.statusCode).toBe(400);
    expect(again.json().error).toBe('link_invalid');
    const regen = await call('POST', 'auth/challenge', s.header, { code: await code() });
    expect(regen.json()).toMatchObject({ state: 'ok', recoveryCodesLeft: 10 });
  });

  it('no cookie is unauthenticated; a revoked session is expired and the cookie cleared', async () => {
    expect((await call('GET', 'me')).json().error).toBe('unauthenticated');
    const c = await signedIn();
    expect((await call('POST', 'auth/sign-out', c)).statusCode).toBe(204);
    const r = await call('GET', 'me', c);
    expect(r.statusCode).toBe(401);
    expect(r.json().error).toBe('expired');
  });

  it('keeps the two cookies apart: kaki_ops on /api/v1 and the tenant session on /ops/v1', async () => {
    const tenant = await sessionCookie(tdb, 'owner@kaki-bakery.test');
    expect(tenant.startsWith(`${SESSION_COOKIE}=`)).toBe(true);
    const onOps = await call('GET', 'tenants', tenant);
    expect(onOps.statusCode).toBe(401);
    expect(onOps.json().error).toBe('unauthenticated');
    const ops = await signedIn();
    const onApi = await call('GET', '/api/v1/me', ops);
    expect(onApi.statusCode).toBe(401);
  });

  it('refuses a foreign Origin on writes', async () => {
    const r = await app.inject({
      method: 'POST',
      url: '/ops/v1/auth/link',
      headers: { origin: 'https://evil.example' },
      payload: { email: EMAIL },
    });
    expect(r.statusCode).toBe(403);
  });
});

describe('tenants (AC-4, AC-5, AC-6)', () => {
  it('lists with filters and opens a tenant, recording tenant.viewed', async () => {
    const c = await signedIn();
    const list = await call('GET', 'tenants?sort=name', c);
    expect(list.statusCode).toBe(200);
    expect(list.json().items.map((t: { id: string }) => t.id)).toEqual(
      expect.arrayContaining([TENANT_A, TENANT_B]),
    );
    const found = await call('GET', 'tenants?q=second', c);
    expect(found.json().items.map((t: { id: string }) => t.id)).toEqual([TENANT_B]);
    expect((await call('GET', 'tenants?plan=gold', c)).statusCode).toBe(400);
    const views = async () =>
      (
        await q(
          `select count(*)::int as n from operator_audit where action = 'tenant.viewed' and target_tenant_id = $1`,
          [TENANT_B],
        )
      )[0].n;
    const before = await views();
    const d = await call('GET', `tenants/${TENANT_B}`, c);
    expect(d.statusCode).toBe(200);
    expect(d.json()).toMatchObject({ id: TENANT_B, slug: 'second-tenant', status: 'active' });
    expect(d.json().owners).toEqual([
      expect.objectContaining({ email: 'owner@second-tenant.test' }),
    ]);
    expect(await views()).toBe(before + 1);
    expect(
      (await call('GET', 'tenants/00000000-0000-4000-8000-00000000dead', c)).json().error,
    ).toBe('not_found');
  });

  it('plan change needs a fresh step-up, then writes the plan; the same plan is 409', async () => {
    const c = await signedIn();
    await q(
      `update operator_sessions set step_up_at = now() - interval '11 minutes' where operator_id = $1`,
      [opId],
    );
    const stale = await call('PUT', `tenants/${TENANT_A}/plan`, c, { plan: 'pro' });
    expect(stale.statusCode).toBe(403);
    expect(stale.json().error).toBe('step_up_required');
    const up = await call('POST', 'auth/step-up', c, { code: await code() });
    expect(up.statusCode).toBe(200);
    expect(Date.parse(up.json().stepUpUntil)).toBeGreaterThan(Date.now() + 9 * 60_000);
    const r = await call('PUT', `tenants/${TENANT_A}/plan`, c, { plan: 'pro' });
    expect(r.statusCode).toBe(200);
    // FEAT-067 §3: an upgrade applies at once.
    expect(r.json()).toMatchObject({
      applied: true,
      pending: null,
      detail: { plan: 'pro', planState: 'assigned', planAssignedBy: { id: opId, name: 'Ops One' } },
    });
    const same = await call('PUT', `tenants/${TENANT_A}/plan`, c, { plan: 'pro' });
    expect(same.statusCode).toBe(409);
    expect(same.json().error).toBe('same_plan');
  });

  it('previews a plan, schedules a downgrade over the limits and cancels it with step-up (FEAT-067 AC-6)', async () => {
    const c = await signedIn();
    // Tenant B over Starter: two live channels besides the widget.
    for (const kind of ['email', 'telegram'])
      await q(
        `insert into channel_connections (tenant_id, kind, state, state_changed_at, offline_mode)
         values ($1, $2, 'live', now(), 'message')
         on conflict (tenant_id, kind) do update set state = 'live'`,
        [TENANT_B, kind],
      );
    try {
      const pv = await call('GET', `tenants/${TENANT_B}/plan-preview?plan=starter`, c);
      expect(pv.statusCode).toBe(200);
      expect(pv.json()).toMatchObject({
        plan: 'starter',
        fits: false,
        over: { channels: { used: 2, limit: 1 } },
      });
      expect(
        (await call('GET', `tenants/${TENANT_B}/plan-preview?plan=pro`, c)).json(),
      ).toMatchObject({ fits: true, over: {} });
      expect((await call('GET', `tenants/${TENANT_B}/plan-preview?plan=gold`, c)).statusCode).toBe(
        400,
      );
      const r = await call('PUT', `tenants/${TENANT_B}/plan`, c, { plan: 'starter' });
      expect(r.statusCode).toBe(200);
      expect(r.json()).toMatchObject({
        applied: false,
        pending: { to: 'starter', chosenAt: null },
        detail: { pendingDowngrade: { to: 'starter' } },
      });
      expect((await q(`select plan from tenants where id = $1`, [TENANT_B]))[0]).toEqual({
        plan: 'growth',
      });
      await q(
        `update operator_sessions set step_up_at = now() - interval '11 minutes' where operator_id = $1`,
        [opId],
      );
      const stale = await call('DELETE', `tenants/${TENANT_B}/plan/pending`, c);
      expect(stale.json().error).toBe('step_up_required');
      expect((await call('POST', 'auth/step-up', c, { code: await code() })).statusCode).toBe(200);
      const del = await call('DELETE', `tenants/${TENANT_B}/plan/pending`, c);
      expect(del.statusCode).toBe(200);
      expect(del.json().pendingDowngrade).toBeNull();
      expect((await call('DELETE', `tenants/${TENANT_B}/plan/pending`, c)).statusCode).toBe(404);
    } finally {
      await q(
        `delete from channel_connections where tenant_id = $1 and kind in ('email', 'telegram')`,
        [TENANT_B],
      );
    }
  });

  it('suspends with step-up, publishes tenant_suspended, and the tenant is refused (AC-7)', async () => {
    const c = await signedIn();
    await q(
      `update operator_sessions set step_up_at = now() - interval '11 minutes' where operator_id = $1`,
      [opId],
    );
    expect(
      (await call('POST', `tenants/${TENANT_B}/suspend`, c, { reason: 'abuse_spend' })).json()
        .error,
    ).toBe('step_up_required');
    await call('POST', 'auth/step-up', c, { code: await code() });
    const r = await call('POST', `tenants/${TENANT_B}/suspend`, c, {
      reason: 'abuse_spend',
      note: 'Runaway spend',
    });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ status: 'suspended', suspension: { reason: 'abuse_spend' } });
    expect(published).toContainEqual({
      channel: channels.inbox(TENANT_B),
      event: { type: 'tenant_suspended' },
    });
    expect(
      (await call('POST', `tenants/${TENANT_B}/suspend`, c, { reason: 'other' })).json().error,
    ).toBe('already_suspended');

    // The tenant's members: tenant routes 403, /me still answers with the status.
    const member = await sessionCookie(tdb, 'owner@second-tenant.test');
    const route = await call('GET', '/api/v1/settings/business-profile', member);
    expect(route.statusCode).toBe(403);
    expect(route.json().error).toBe('tenant_suspended');
    const me = await call('GET', '/api/v1/me', member);
    expect(me.statusCode).toBe(200);
    expect(me.json().tenant).toMatchObject({ id: TENANT_B, status: 'suspended' });
    const widget = await app.inject({
      method: 'GET',
      url: '/widget/v1/config?key=wk_dev_second',
      headers: { origin: 'http://localhost:5175' },
    });
    expect(widget.statusCode).toBe(404);
    // The other tenant is untouched.
    const other = await sessionCookie(tdb, 'owner@kaki-bakery.test');
    expect((await call('GET', '/api/v1/settings/business-profile', other)).statusCode).toBe(200);

    const back = await call('POST', `tenants/${TENANT_B}/unsuspend`, c, {});
    expect(back.statusCode).toBe(200);
    expect(back.json()).toMatchObject({ status: 'active', suspension: null });
    expect((await call('POST', `tenants/${TENANT_B}/unsuspend`, c, {})).json().error).toBe(
      'not_suspended',
    );
    expect((await call('GET', '/api/v1/settings/business-profile', member)).statusCode).toBe(200);
  });
});

describe('operator audit (AC-8)', () => {
  it('pages newest first and filters by tenant, action and operator', async () => {
    const c = await signedIn();
    const all = await call('GET', 'audit', c);
    expect(all.statusCode).toBe(200);
    const seqs = all.json().items.map((e: { seq: number }) => e.seq);
    expect(seqs).toEqual([...seqs].sort((a, b) => b - a));
    const byTenant = await call('GET', `audit?tenant=${TENANT_B}`, c);
    const actions = byTenant.json().items.map((e: { action: string }) => e.action);
    expect(actions).toEqual(expect.arrayContaining(['tenant.suspended', 'tenant.unsuspended']));
    expect(byTenant.json().items[0].tenant).toEqual({
      id: TENANT_B,
      name: 'Second Tenant Pte Ltd',
    });
    const suspended = await call('GET', 'audit?action=tenant.suspended', c);
    expect(suspended.json().items[0]).toMatchObject({
      actor: 'operator',
      operator: { id: opId, name: 'Ops One' },
      detail: { reason: 'abuse_spend', note: 'Runaway spend' },
    });
    const cli = await call('GET', 'audit?action=operator.added', c);
    expect(cli.json().items.every((e: { actor: string }) => e.actor === 'cli')).toBe(true);
    const today = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
    const dated = await call('GET', `audit?operator=${opId}&from=${today}&to=${today}`, c);
    expect(dated.json().items.length).toBeGreaterThan(0);
    expect((await call('GET', 'audit?from=2020-01-01&to=2020-01-01', c)).json().items).toEqual([]);
    const page1 = await call('GET', `audit?operator=${opId}`, c);
    if (page1.json().nextCursor !== null) {
      const page2 = await call(
        'GET',
        `audit?operator=${opId}&cursor=${page1.json().nextCursor}`,
        c,
      );
      expect(page2.json().items[0].seq).toBeLessThan(page1.json().nextCursor);
    }
    const operators = await call('GET', 'operators', c);
    expect(operators.json()).toEqual(
      expect.arrayContaining([
        { id: opId, name: 'Ops One', status: 'active' },
        expect.objectContaining({ name: 'Gone', status: 'disabled' }),
      ]),
    );
  });
});

describe('operator alerts (FEAT-071 §3, §5.5; AC-8)', () => {
  /** Seeds an alert as the table owner; `minutesAgo` orders them. */
  async function alert(
    kind: string,
    tenantId: string,
    detail: Record<string, unknown>,
    minutesAgo: number,
  ) {
    return (
      await q(
        `insert into operator_alerts (kind, target_tenant_id, dedupe_key, detail, raised_at)
         values ($1, $2, $3, $4, now() - make_interval(mins => $5)) returning id`,
        [kind, tenantId, `${kind}:${tenantId}:${minutesAgo}`, detail, minutesAgo],
      )
    )[0]!.id as string;
  }

  it('lists open alerts newest first with tenant names, filters, pages and acknowledges once', async () => {
    await q(`delete from operator_alerts`);
    const spend = await alert(
      'spend_spike',
      TENANT_A,
      { day: '2026-12-23', todayUsd: 3.01, averageUsd: 1, ratio: 3.01, baselineDays: 30 },
      5,
    );
    const msg = await alert(
      'message_limit',
      TENANT_B,
      { hour: '2026-12-23T10', refused: 10, visitors: 2 },
      1,
    );
    const many: string[] = [];
    for (let i = 0; i < 50; i++)
      many.push(
        await alert(
          'automation_suspect',
          TENANT_B,
          { hour: '2026-12-22T10', conversations: 20 },
          100 + i,
        ),
      );

    expect((await call('GET', 'alerts')).statusCode).toBe(401);
    const cookie = await signedIn();
    const first = await call('GET', 'alerts', cookie);
    expect(first.statusCode).toBe(200);
    const page1 = first.json();
    expect(page1.openCount).toBe(52);
    expect(page1.alerts).toHaveLength(50);
    expect(page1.alerts.slice(0, 2).map((a: { id: string }) => a.id)).toEqual([msg, spend]);
    expect(page1.alerts[1]).toMatchObject({
      kind: 'spend_spike',
      tenant: { id: TENANT_A, name: expect.stringMatching(/\S/) },
      detail: { kind: 'spend_spike', ratio: 3.01, baselineDays: 30 },
      acknowledged: null,
    });
    expect(page1.nextCursor).toEqual(expect.any(String));
    const page2 = (
      await call('GET', `alerts?cursor=${encodeURIComponent(page1.nextCursor)}`, cookie)
    ).json();
    expect(page2.alerts.map((a: { id: string }) => a.id)).toEqual(many.slice(48));
    expect(page2.nextCursor).toBeNull();

    const byKind = (await call('GET', 'alerts?kind=spend_spike', cookie)).json();
    expect(byKind.alerts.map((a: { id: string }) => a.id)).toEqual([spend]);
    const byTenant = (await call('GET', `alerts?tenant=${TENANT_A}`, cookie)).json();
    expect(byTenant.alerts.map((a: { id: string }) => a.id)).toEqual([spend]);
    expect((await call('GET', 'alerts?state=closed', cookie)).statusCode).toBe(400);

    const auditBefore = (
      await q(`select count(*)::int n from operator_audit where action = 'alert.acknowledged'`)
    )[0]!.n;
    const ack = await call('POST', `alerts/${spend}/acknowledge`, cookie);
    expect(ack.statusCode).toBe(200);
    expect(ack.json()).toMatchObject({
      id: spend,
      acknowledged: { at: expect.any(String), by: { id: opId, name: 'Ops One' } },
    });
    const again = await call('POST', `alerts/${spend}/acknowledge`, cookie);
    expect(again.json().acknowledged).toEqual(ack.json().acknowledged);
    const audited = await q(
      `select operator_id, target_tenant_id, detail from operator_audit where action = 'alert.acknowledged'`,
    );
    expect(audited).toHaveLength(auditBefore + 1);
    expect(audited.at(-1)).toEqual({
      operator_id: opId,
      target_tenant_id: TENANT_A,
      detail: { alertId: spend, kind: 'spend_spike' },
    });

    const open = (await call('GET', 'alerts', cookie)).json();
    expect(open.openCount).toBe(51);
    expect(open.alerts.map((a: { id: string }) => a.id)).not.toContain(spend);
    const acked = (await call('GET', 'alerts?state=acknowledged', cookie)).json();
    expect(acked.alerts.map((a: { id: string }) => a.id)).toEqual([spend]);
    expect((await call('GET', 'alerts?state=all', cookie)).json().alerts).toHaveLength(50);

    expect((await call('POST', `alerts/${spend}/acknowledge`)).statusCode).toBe(401);
    const missing = await call(
      'POST',
      `alerts/00000000-0000-4000-8000-000000000000/acknowledge`,
      cookie,
    );
    expect(missing.statusCode).toBe(404);
    expect((await call('POST', 'alerts/not-a-uuid/acknowledge', cookie)).statusCode).toBe(404);
    await q(`delete from operator_alerts`);
  });
});
