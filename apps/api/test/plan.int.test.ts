import { startTestDatabase, type TestDatabase } from '@kaki/db/testing';
import { verifyChain } from '@kaki/governance';
import { addOperator } from '@kaki/identity/operators';
import { changePlan } from '@kaki/tenancy/admin';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { buildApp } from '../src/app.js';
import { fakeSigner, sessionCookie, testApp } from './support.js';

/**
 * Plan and usage through the API (FEAT-067 T5; §3, AC-2–AC-9): `/api/v1/plan*` for the Owner
 * and Admin, the Agent refused, the 51st upload ticket refused on Starter, and the whole path
 * from the operator scheduling a downgrade to the Owner previewing, choosing, applying and
 * resuming, with the audit chain still verifying after it. A fresh tenant keeps the seeded
 * ones untouched: 52 files and two live channels besides the widget, on Growth.
 */
let tdb: TestDatabase;
let app: Awaited<ReturnType<typeof buildApp>>;
let owner: pg.Client;
let op: string;
let tenant: string;
let files: string[];
let email: string;
let telegram: string;
let asOwner: string;
let asAdmin: string;
let asAgent: string;

beforeAll(async () => {
  tdb = await startTestDatabase();
  app = await testApp(tdb, { uploads: fakeSigner() });
  owner = new pg.Client({ connectionString: tdb.ownerUrl });
  await owner.connect();
  op = (await addOperator(tdb.zone('operator'), 'ops-plan@kakiagent.test', 'Ops Plan')).id;
  tenant = randomUUID();
  const slug = `plan-${tenant.slice(0, 8)}`;
  await owner.query(
    `insert into tenants (id, slug, name, widget_key, plan, plan_assigned_at)
     values ($1, $2, 'Plan Co', $3, 'growth', now())`,
    [tenant, slug, `wk_${slug}`],
  );
  for (const role of ['owner', 'admin', 'agent']) {
    const user = await owner.query<{ id: string }>(
      `insert into users (email) values ($1) returning id`,
      [`${role}@${slug}.test`],
    );
    await owner.query(`insert into memberships (tenant_id, user_id, role) values ($1, $2, $3)`, [
      tenant,
      user.rows[0]!.id,
      role,
    ]);
  }
  files = (
    await owner.query<{ id: string }>(
      `insert into kb_sources (tenant_id, kind, name, upload_key, file_size, created_by, status, created_at)
       select $1, 'file', 'f' || g || '.pdf', 'up/' || gen_random_uuid(), 10, 'u', 'ready',
              now() - make_interval(mins => 100 - g)
         from generate_series(1, 52) g returning id`,
      [tenant],
    )
  ).rows.map((r) => r.id);
  const chan = async (kind: string, daysAgo: number) =>
    (
      await owner.query<{ id: string }>(
        `insert into channel_connections (tenant_id, kind, state, state_changed_at, offline_mode)
         values ($1, $2, 'live', now() - make_interval(days => $3), 'message')
         on conflict (tenant_id, kind) do update set state = 'live', state_changed_at = excluded.state_changed_at
         returning id`,
        [tenant, kind, daysAgo],
      )
    ).rows[0]!.id;
  email = await chan('email', 5);
  telegram = await chan('telegram', 1);
  // Past the first go-live, so Channels' Go live reaches the plan's checks.
  await owner.query(
    `insert into onboarding_progress (tenant_id, first_live_at) values ($1, now())
     on conflict (tenant_id) do update set first_live_at = now()`,
    [tenant],
  );
  asOwner = await sessionCookie(tdb, `owner@${slug}.test`);
  asAdmin = await sessionCookie(tdb, `admin@${slug}.test`);
  asAgent = await sessionCookie(tdb, `agent@${slug}.test`);
});
afterAll(async () => {
  await app?.close();
  await owner?.end();
  await tdb?.stop();
});

const call = (method: 'GET' | 'POST' | 'PUT', url: string, who: string, payload?: unknown) =>
  app.inject({ method, url, headers: { cookie: who }, ...(payload ? { payload } : {}) });
const ticket = (who = asOwner) =>
  call('POST', '/api/v1/kb/uploads', who, { fileName: 'Menu.pdf', sizeBytes: 2048 });
const chain = async () =>
  (
    await owner.query<{ event_type: string; payload: Record<string, unknown> }>(
      `select event_type, payload from audit_entries
        where tenant_id = $1 and event_type like 'plan.%' order by seq`,
      [tenant],
    )
  ).rows;

describe('plan and usage (FEAT-067 §3)', () => {
  it('Owner and Admin read the plan; only the Owner may choose; the Agent is refused', async () => {
    const view = await call('GET', '/api/v1/plan', asOwner);
    expect(view.statusCode).toBe(200);
    expect(view.json()).toMatchObject({
      plan: 'growth',
      state: 'assigned',
      limits: { channels: null, pages: 500, files: 200 },
      usage: { files: { used: 52, limit: 200 }, channels: { used: 2, limit: null } },
      pending: null,
      paused: { sources: [], channels: [] },
      canChoose: true,
    });
    const admin = await call('GET', '/api/v1/plan', asAdmin);
    expect(admin.statusCode).toBe(200);
    expect(admin.json()).toMatchObject({ canChoose: false });
    expect((await call('GET', '/api/v1/plan', asAgent)).statusCode).toBe(403);
    expect((await call('GET', '/api/v1/plan/downgrade', asAgent)).statusCode).toBe(403);
    const body = { keepSourceIds: [], keepChannelIds: [], version: 1 };
    expect((await call('PUT', '/api/v1/plan/downgrade', asAdmin, body)).statusCode).toBe(403);
    expect(
      (await call('POST', '/api/v1/plan/downgrade/apply', asAdmin, { version: 1 })).statusCode,
    ).toBe(403);
    expect(
      (await call('POST', '/api/v1/plan/resume', asAdmin, { kind: 'source', id: files[0] }))
        .statusCode,
    ).toBe(403);
  });

  it('with nothing pending, the downgrade routes answer no_pending_downgrade', async () => {
    for (const r of [
      await call('GET', '/api/v1/plan/downgrade', asOwner),
      await call('PUT', '/api/v1/plan/downgrade', asOwner, {
        keepSourceIds: [],
        keepChannelIds: [],
        version: 1,
      }),
      await call('POST', '/api/v1/plan/downgrade/apply', asOwner, { version: 1 }),
    ]) {
      expect(r.statusCode).toBe(404);
      expect(r.json()).toMatchObject({ error: 'no_pending_downgrade' });
    }
    expect(
      (await call('PUT', '/api/v1/plan/downgrade', asOwner, { keepSourceIds: [], version: 1 }))
        .statusCode,
    ).toBe(400);
  });

  it('operator schedules → Owner previews, saves and applies → limits hold → Owner resumes (AC-2–AC-9)', async () => {
    const scheduled = await changePlan(tdb.zone('operator'), tenant, 'starter', {
      operatorId: op,
      ip: null,
    });
    expect(scheduled).toMatchObject({ applied: false, pending: { to: 'starter', chosenAt: null } });

    // Banner 2 reads the pending downgrade from /me.
    const me = await call('GET', '/api/v1/me', asOwner);
    expect(me.json()).toMatchObject({
      tenant: { plan: { tier: 'growth', state: 'assigned', pending: { to: 'starter' } } },
    });
    expect((await call('GET', '/api/v1/plan', asAdmin)).json()).toMatchObject({
      pending: { to: 'starter', chosenAt: null, chosenBy: null },
    });

    // The default selection fits: the newest 50 files and the earliest live channel.
    const pv = await call('GET', '/api/v1/plan/downgrade', asOwner);
    expect(pv.statusCode).toBe(200);
    const preview = pv.json();
    expect(preview).toMatchObject({
      to: 'starter',
      limits: { channels: 1, pages: 100, files: 50 },
      keep: { files: 50, channels: 1 },
      fits: true,
    });
    expect(preview.sources).toHaveLength(52);
    expect(preview.channels.map((c: { id: string; keep: boolean }) => [c.id, c.keep])).toEqual(
      expect.arrayContaining([
        [email, true],
        [telegram, false],
      ]),
    );
    // The Admin may preview too.
    expect((await call('GET', '/api/v1/plan/downgrade', asAdmin)).statusCode).toBe(200);
    const version = (await call('GET', '/api/v1/plan', asOwner)).json().pending.version as number;

    // Errors on save: over the limit, unknown IDs, a stale version, a malformed body.
    const over = await call('PUT', '/api/v1/plan/downgrade', asOwner, {
      keepSourceIds: files,
      keepChannelIds: [telegram],
      version,
    });
    expect(over.statusCode).toBe(422);
    expect(over.json()).toMatchObject({
      error: 'over_limit',
      metric: 'files',
      limit: 50,
      keep: 52,
    });
    const unknown = await call('PUT', '/api/v1/plan/downgrade', asOwner, {
      keepSourceIds: [randomUUID()],
      keepChannelIds: [],
      version,
    });
    expect(unknown.statusCode).toBe(400);
    expect(unknown.json()).toMatchObject({ error: 'invalid_selection' });
    const stale = await call('PUT', '/api/v1/plan/downgrade', asOwner, {
      keepSourceIds: [],
      keepChannelIds: [],
      version: version + 7,
    });
    expect(stale.statusCode).toBe(409);
    expect(stale.json()).toMatchObject({ error: 'state_changed' });

    // The Owner keeps the oldest 50 files and Telegram instead.
    const keepFiles = files.slice(0, 50);
    const saved = await call('PUT', '/api/v1/plan/downgrade', asOwner, {
      keepSourceIds: keepFiles,
      keepChannelIds: [telegram],
      version,
    });
    expect(saved.statusCode).toBe(200);
    expect(saved.json()).toMatchObject({ keep: { files: 50, channels: 1 }, fits: true });
    const chosen = (await call('GET', '/api/v1/plan', asOwner)).json().pending;
    expect(chosen).toMatchObject({ chosenBy: { name: 'owner' } });
    expect(chosen.chosenAt).not.toBeNull();
    expect(chosen.version).toBe(version + 1);

    // Apply: a stale version is refused, the current one applies at once.
    const staleApply = await call('POST', '/api/v1/plan/downgrade/apply', asOwner, { version });
    expect(staleApply.statusCode).toBe(409);
    expect(staleApply.json()).toMatchObject({ error: 'state_changed' });
    const applied = await call('POST', '/api/v1/plan/downgrade/apply', asOwner, {
      version: chosen.version,
    });
    expect(applied.statusCode).toBe(200);
    const after = applied.json();
    expect(after).toMatchObject({
      plan: 'starter',
      state: 'assigned',
      pending: null,
      usage: { files: { used: 50, limit: 50 }, channels: { used: 1, limit: 1 } },
    });
    expect(after.paused.sources.map((s: { id: string }) => s.id).sort()).toEqual(
      files.slice(50).sort(),
    );
    expect(after.paused.channels).toEqual([expect.objectContaining({ id: email, kind: 'email' })]);
    expect(
      (
        await owner.query(`select count(*)::int as n from kb_sources where tenant_id = $1`, [
          tenant,
        ])
      ).rows[0].n,
    ).toBe(52);
    expect((await call('GET', '/api/v1/plan/downgrade', asOwner)).statusCode).toBe(404);

    // Starter's limits now hold: the 51st upload ticket, a paused source's retry, a paused
    // channel's go-live, and a resume with no room.
    const full = await ticket();
    expect(full.statusCode).toBe(409);
    expect(full.json()).toMatchObject({
      error: 'plan_limit',
      metric: 'files',
      limit: 50,
      used: 50,
      plan: 'starter',
    });
    const retry = await call('POST', `/api/v1/kb/sources/${files[51]}/retry`, asOwner, {
      version: 1,
    });
    expect(retry.statusCode).toBe(409);
    expect(retry.json()).toMatchObject({ error: 'source_paused' });
    const live = await call('POST', `/api/v1/channels/${email}/live`, asOwner, {
      version: (await owner.query(`select version from channel_connections where id = $1`, [email]))
        .rows[0].version,
    });
    expect(live.statusCode).toBe(409);
    expect(live.json()).toMatchObject({ error: 'channel_paused' });
    const noRoom = await call('POST', '/api/v1/plan/resume', asOwner, {
      kind: 'source',
      id: files[51],
    });
    expect(noRoom.statusCode).toBe(409);
    expect(noRoom.json()).toMatchObject({ error: 'plan_limit', metric: 'files' });
    const notPaused = await call('POST', '/api/v1/plan/resume', asOwner, {
      kind: 'source',
      id: files[0],
    });
    expect(notPaused.statusCode).toBe(404);
    expect(notPaused.json()).toMatchObject({ error: 'not_paused' });
    expect(
      (await call('POST', '/api/v1/plan/resume', asOwner, { kind: 'file', id: files[0] }))
        .statusCode,
    ).toBe(400);

    // Back on Growth, the Owner resumes a file and the channel.
    const up = await changePlan(tdb.zone('operator'), tenant, 'growth', {
      operatorId: op,
      ip: null,
    });
    expect(up).toMatchObject({ applied: true, pending: null });
    const resumed = await call('POST', '/api/v1/plan/resume', asOwner, {
      kind: 'source',
      id: files[51],
    });
    expect(resumed.statusCode).toBe(200);
    expect(resumed.json()).toMatchObject({ plan: 'growth', usage: { files: { used: 51 } } });
    const ch = await call('POST', '/api/v1/plan/resume', asOwner, { kind: 'channel', id: email });
    expect(ch.statusCode).toBe(200);
    expect(ch.json()).toMatchObject({
      paused: { sources: [expect.objectContaining({ id: files[50] })], channels: [] },
    });
    expect((await ticket()).statusCode).toBe(201);

    // Codes and counts only on the chain, and it still verifies.
    const events = await chain();
    expect(events.map((e) => e.event_type)).toEqual([
      'plan.downgrade_scheduled',
      'plan.downgrade_choice_saved',
      'plan.downgrade_applied',
      'plan.changed',
      'plan.source_resumed',
      'plan.channel_resumed',
    ]);
    for (const e of events) expect(JSON.stringify(e.payload)).not.toMatch(/@|\.pdf/);
    expect((await verifyChain(tdb.zone('dashboard'), tenant)).ok).toBe(true);
  });
});

/**
 * Acceptance additions (FEAT-067 verify): AC-5 through `/me` and `GET /plan` for a trial tenant,
 * and AC-2's "seats are not limited" on a Starter tenant already at its file and channel limits.
 */
describe('trial and seats (FEAT-067 acceptance: AC-2, AC-5)', () => {
  const newTenant = async (plan: string, assigned: boolean, daysOld: number) => {
    const id = randomUUID();
    const slug = `acc-${id.slice(0, 8)}`;
    await owner.query(
      `insert into tenants (id, slug, name, widget_key, plan, plan_assigned_at, created_at)
       values ($1, $2, 'Acc Co', $3, $4, ${assigned ? 'now()' : 'null'}, now() - make_interval(days => $5))`,
      [id, slug, `wk_${slug}`, plan, daysOld],
    );
    const user = await owner.query<{ id: string }>(
      `insert into users (email) values ($1) returning id`,
      [`owner@${slug}.test`],
    );
    await owner.query(
      `insert into memberships (tenant_id, user_id, role) values ($1, $2, 'owner')`,
      [id, user.rows[0]!.id],
    );
    return { id, cookie: await sessionCookie(tdb, `owner@${slug}.test`) };
  };

  it('a 13-day-old tenant reads trial with trialEndsAt; at 15 days trial_ended on Growth limits', async () => {
    const young = await newTenant('growth', false, 13);
    const me = await call('GET', '/api/v1/me', young.cookie);
    expect(me.statusCode).toBe(200);
    const plan = me.json().tenant.plan as { tier: string; state: string; trialEndsAt: string };
    expect(plan).toMatchObject({ tier: 'growth', state: 'trial' });
    const ends = Date.parse(plan.trialEndsAt) - Date.now();
    expect(ends).toBeGreaterThan(0.9 * 86_400_000);
    expect(ends).toBeLessThan(1.1 * 86_400_000);
    expect((await call('GET', '/api/v1/plan', young.cookie)).json()).toMatchObject({
      state: 'trial',
      trialEndsAt: plan.trialEndsAt,
    });

    const old = await newTenant('growth', false, 15);
    expect((await call('GET', '/api/v1/me', old.cookie)).json().tenant.plan).toMatchObject({
      tier: 'growth',
      state: 'trial_ended',
      trialEndsAt: expect.any(String),
    });
    expect((await call('GET', '/api/v1/plan', old.cookie)).json()).toMatchObject({
      plan: 'growth',
      state: 'trial_ended',
      limits: { pages: 500, files: 200, channels: null },
    });
  });

  it('a Starter tenant at its file and channel limits can still invite (seats are unlimited)', async () => {
    const t = await newTenant('starter', true, 30);
    await owner.query(
      `insert into kb_sources (tenant_id, kind, name, upload_key, file_size, created_by, status)
       select $1, 'file', 'f' || g || '.pdf', 'up/' || gen_random_uuid(), 10, 'u', 'ready'
         from generate_series(1, 50) g`,
      [t.id],
    );
    await owner.query(
      `insert into channel_connections (tenant_id, kind, state, state_changed_at, offline_mode)
       values ($1, 'email', 'live', now(), 'message')`,
      [t.id],
    );
    const usage = (await call('GET', '/api/v1/plan', t.cookie)).json();
    expect(usage).toMatchObject({
      usage: { files: { used: 50, limit: 50 }, channels: { used: 1, limit: 1 } },
    });
    expect((await ticket(t.cookie)).statusCode).toBe(409);
    for (const role of ['admin', 'agent']) {
      const res = await call('POST', '/api/v1/team/invitations', t.cookie, {
        email: `${role}-${t.id.slice(0, 8)}@acc.test`,
        role,
      });
      expect(res.statusCode).toBe(201);
    }
  });
});
