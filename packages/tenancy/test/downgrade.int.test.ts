/**
 * Pending downgrades (DSH-07, UC-34 3a; FEAT-067 §5.2, AC-6–AC-9): the operator schedules,
 * the Owner previews, chooses and applies, the scheduler applies a due one, and the Owner
 * resumes. Nothing is deleted; chain entries hold codes and counts.
 */
import { withTenant, type Tx } from '@kaki/db';
import { startTestDatabase, type TestDatabase } from '@kaki/db/testing';
import { verifyChain } from '@kaki/governance';
import { addOperator } from '@kaki/identity/operators';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cancelPending, changePlan, planPreview } from '../src/admin/index.js';
import {
  applyDue,
  applyNow,
  DowngradeChangedError,
  InvalidSelectionError,
  NoPendingDowngradeError,
  NotPausedError,
  OverLimitError,
  previewDowngrade,
  resume,
  saveSelection,
} from '../src/index.js';
import { PlanLimitError, planUsage } from '../src/limits.js';

let tdb: TestDatabase;
let owner: pg.Client;
let op: string;

beforeAll(async () => {
  tdb = await startTestDatabase();
  owner = new pg.Client({ connectionString: tdb.ownerUrl });
  await owner.connect();
  op = (await addOperator(tdb.zone('operator'), 'ops-dg@kakiagent.test', 'Ops Two')).id;
});
afterAll(async () => {
  await owner?.end();
  await tdb?.stop();
});

const dash = <T>(tenantId: string, fn: (tx: Tx) => Promise<T>) =>
  withTenant(tdb.zone('dashboard'), tenantId, fn);
const actor = () => ({ operatorId: op, ip: null });

/** A Growth tenant over Starter: 3 websites (80 + 30 + 15 pages), 52 files, 2 live channels. */
async function overStarter() {
  const t = randomUUID();
  const slug = `dg-${t.slice(0, 8)}`;
  await owner.query(
    `insert into tenants (id, slug, name, widget_key, plan, plan_assigned_at) values ($1, $2, 'Down Co', $3, 'growth', now())`,
    [t, slug, `wk_${slug}`],
  );
  const user = (
    await owner.query<{ id: string }>(`insert into users (email) values ($1) returning id`, [
      `${slug}@dg.test`,
    ])
  ).rows[0]!.id;
  await owner.query(`insert into memberships (tenant_id, user_id, role) values ($1, $2, 'owner')`, [
    t,
    user,
  ]);
  const site = async (pages: number, daysAgo: number) =>
    (
      await owner.query<{ id: string }>(
        `insert into kb_sources (tenant_id, kind, name, url, domain, page_limit, attested_by, attested_at,
                                 created_by, status, pages_included, created_at)
         values ($1, 'website', $2, $3, $2, 100, 'u', now(), 'u', 'ready', $4, now() - make_interval(days => $5))
         returning id`,
        [t, `s${randomUUID().slice(0, 6)}.test`, 'https://x.test/', pages, daysAgo],
      )
    ).rows[0]!.id;
  const s1 = await site(80, 30);
  const s2 = await site(30, 29);
  const s3 = await site(15, 28);
  const files = (
    await owner.query<{ id: string }>(
      `insert into kb_sources (tenant_id, kind, name, upload_key, file_size, created_by, status, created_at)
       select $1, 'file', 'f.pdf', 'up/' || gen_random_uuid(), 10, 'u', 'ready', now() - make_interval(mins => 100 - g)
         from generate_series(1, 52) g returning id`,
      [t],
    )
  ).rows.map((r) => r.id);
  const fact = (
    await owner.query<{ id: string }>(
      `insert into facts (tenant_id, type, status, value, source_id, provenance, confidence)
       values ($1, 'faq', 'approved', '{}', $2, '{}', 0.9) returning id`,
      [t, s2],
    )
  ).rows[0]!.id;
  const chan = async (kind: string, daysAgo: number) =>
    (
      await owner.query<{ id: string }>(
        `insert into channel_connections (tenant_id, kind, state, state_changed_at, offline_mode)
         values ($1, $2, 'live', now() - make_interval(days => $3), 'message')
         on conflict (tenant_id, kind) do update set state = 'live', state_changed_at = excluded.state_changed_at
         returning id`,
        [t, kind, daysAgo],
      )
    ).rows[0]!.id;
  const email = await chan('email', 5);
  const tg = await chan('telegram', 1);
  return { t, user, s1, s2, s3, files, fact, email, tg, owner: { tenantId: t, userId: user } };
}

const counts = async (t: string) =>
  (
    await owner.query(
      `select (select count(*)::int from kb_sources where tenant_id = $1) as sources,
              (select count(*)::int from facts where tenant_id = $1) as facts,
              (select count(*)::int from channel_connections where tenant_id = $1) as channels`,
      [t],
    )
  ).rows[0];
const chain = async (t: string, prefix = 'plan.') =>
  (
    await owner.query<{ event_type: string; payload: Record<string, unknown> }>(
      `select event_type, payload from audit_entries where tenant_id = $1 and event_type like $2 order by seq`,
      [t, `${prefix}%`],
    )
  ).rows;
const visible = (t: string, fact: string) =>
  withTenant(
    tdb.zone('visitor'),
    t,
    async (tx) =>
      (await tx.execute(`select id from visitor_facts where id = '${fact}'` as never)).rows.length,
  );

describe('scheduling (AC-6)', () => {
  it('a downgrade over the limits waits 7 days, alerts the Owner and is audited; a fitting one applies at once', async () => {
    const x = await overStarter();
    const pv = await planPreview(tdb.zone('operator'), x.t, 'starter');
    expect(pv).toMatchObject({
      plan: 'starter',
      fits: false,
      over: {
        pages: { used: 125, limit: 100 },
        files: { used: 52, limit: 50 },
        channels: { used: 2, limit: 1 },
      },
    });
    expect(new Date(pv.effectiveAt).getTime() - Date.now()).toBeGreaterThan(6.9 * 86_400_000);
    const r = await changePlan(tdb.zone('operator'), x.t, 'starter', actor());
    expect(r).toMatchObject({
      applied: false,
      pending: { from: 'growth', to: 'starter', chosenAt: null },
    });
    expect(r.detail).toMatchObject({ plan: 'growth', pendingDowngrade: { to: 'starter' } });
    expect(await chain(x.t)).toEqual([
      {
        event_type: 'plan.downgrade_scheduled',
        payload: { from: 'growth', to: 'starter', days: 7 },
      },
    ]);
    const n = await owner.query(
      `select user_id, kind, subject_type from notifications where tenant_id = $1 and channel = 'email'`,
      [x.t],
    );
    expect(n.rows).toEqual([
      { user_id: x.user, kind: 'plan_downgrade_scheduled', subject_type: 'plan' },
    ]);
    const oa = await owner.query(
      `select detail from operator_audit where target_tenant_id = $1 order by seq`,
      [x.t],
    );
    expect(oa.rows).toEqual([{ detail: { from: 'growth', to: 'starter', pending: true } }]);
    // An upgrade cancels it and applies at once.
    const up = await changePlan(tdb.zone('operator'), x.t, 'pro', actor());
    expect(up).toMatchObject({
      applied: true,
      pending: null,
      detail: { plan: 'pro', pendingDowngrade: null },
    });
    expect((await chain(x.t)).map((e) => e.event_type)).toEqual([
      'plan.downgrade_scheduled',
      'plan.downgrade_cancelled',
      'plan.changed',
    ]);
    // Pro → Growth fits: immediate.
    expect(await changePlan(tdb.zone('operator'), x.t, 'growth', actor())).toMatchObject({
      applied: true,
    });
    // The operator can cancel a pending one; none left is not found.
    await changePlan(tdb.zone('operator'), x.t, 'starter', actor());
    expect((await cancelPending(tdb.zone('operator'), x.t, actor())).pendingDowngrade).toBeNull();
    await expect(cancelPending(tdb.zone('operator'), x.t, actor())).rejects.toBeInstanceOf(
      NoPendingDowngradeError,
    );
    expect((await verifyChain(tdb.zone('dashboard'), x.t)).ok).toBe(true);
  });
});

describe("the Owner's choice and apply (AC-6, AC-7, AC-8)", () => {
  it('previews the default, saves within the limits, refuses over, stale and unknown, then applies', async () => {
    const x = await overStarter();
    await changePlan(tdb.zone('operator'), x.t, 'starter', actor());
    const p = await dash(x.t, (tx) => previewDowngrade(tx, x.t));
    const paused = [...p.sources, ...p.channels].filter((i) => !i.keep).map((i) => i.id);
    expect(paused.sort()).toEqual([x.s2, x.files[50]!, x.files[51]!, x.tg].sort());
    expect(p).toMatchObject({
      to: 'starter',
      keep: { pages: 95, files: 50, channels: 1 },
      fits: true,
    });
    // Over the new limits: 422 over_limit.
    const allSources = p.sources.map((s) => s.id);
    await expect(
      dash(x.t, (tx) =>
        saveSelection(tx, x.owner, {
          keepSourceIds: allSources,
          keepChannelIds: [x.email],
          version: 1,
        }),
      ),
    ).rejects.toMatchObject({ metric: 'pages', limit: 100, keep: 125 });
    await expect(
      dash(x.t, (tx) =>
        saveSelection(tx, x.owner, {
          keepSourceIds: [x.s1],
          keepChannelIds: [x.email, x.tg],
          version: 1,
        }),
      ),
    ).rejects.toBeInstanceOf(OverLimitError);
    await expect(
      dash(x.t, (tx) =>
        saveSelection(tx, x.owner, {
          keepSourceIds: [randomUUID()],
          keepChannelIds: [],
          version: 1,
        }),
      ),
    ).rejects.toBeInstanceOf(InvalidSelectionError);
    // Keep s2 (30) + s3 (15) instead of s1 (80), the first 50 files, and Telegram.
    const keep = {
      keepSourceIds: [x.s2, x.s3, ...x.files.slice(0, 50)],
      keepChannelIds: [x.tg],
      version: 1,
    };
    const saved = await dash(x.t, (tx) => saveSelection(tx, x.owner, keep));
    expect(saved).toMatchObject({ keep: { pages: 45, files: 50, channels: 1 }, fits: true });
    await expect(dash(x.t, (tx) => saveSelection(tx, x.owner, keep))).rejects.toBeInstanceOf(
      DowngradeChangedError,
    );
    await expect(dash(x.t, (tx) => applyNow(tx, x.owner, 1))).rejects.toBeInstanceOf(
      DowngradeChangedError,
    );

    const before = await counts(x.t);
    expect(await visible(x.t, x.fact)).toBe(1);
    const r = await dash(x.t, (tx) => applyNow(tx, x.owner, 2));
    expect(r).toMatchObject({
      from_plan: 'growth',
      to_plan: 'starter',
      paused_sources: 3,
      paused_channels: 1,
    });
    expect(await counts(x.t)).toEqual(before);
    const pausedNow = await owner.query(
      `select id from kb_sources where tenant_id = $1 and paused_at is not null`,
      [x.t],
    );
    expect(pausedNow.rows.map((x) => x.id).sort()).toEqual([x.s1, x.files[50], x.files[51]].sort());
    const ch = await owner.query(
      `select state, plan_paused_at is not null as paused from channel_connections where id = $1`,
      [x.email],
    );
    expect(ch.rows[0]).toEqual({ state: 'offline', paused: true });
    // s2's fact is kept and visible; it would be hidden had s2 been paused.
    expect(await visible(x.t, x.fact)).toBe(1);
    expect((await owner.query(`select plan from tenants where id = $1`, [x.t])).rows[0].plan).toBe(
      'starter',
    );
    expect(await dash(x.t, (tx) => planUsage(tx, x.t))).toMatchObject({
      pages: 45,
      files: 50,
      channels: 1,
    });
    const applied = (await chain(x.t)).filter((e) => e.event_type === 'plan.downgrade_applied');
    expect(applied).toEqual([
      {
        event_type: 'plan.downgrade_applied',
        payload: {
          from: 'growth',
          to: 'starter',
          pausedSources: 3,
          pausedChannels: 1,
          by: 'owner',
        },
      },
    ]);
    expect(
      (await chain(x.t)).find((e) => e.event_type === 'plan.downgrade_choice_saved')?.payload,
    ).toEqual({
      keptSources: 52,
      pausedSources: 3,
      keptChannels: 1,
    });
    await expect(dash(x.t, (tx) => previewDowngrade(tx, x.t))).rejects.toBeInstanceOf(
      NoPendingDowngradeError,
    );
    expect((await verifyChain(tdb.zone('dashboard'), x.t)).ok).toBe(true);
  });

  it('the scheduler applies a due downgrade once with the default; its facts leave visitors', async () => {
    const x = await overStarter();
    const { pending } = await changePlan(tdb.zone('operator'), x.t, 'starter', actor());
    const outbox = tdb.zone('outbox');
    expect(await withTenant(outbox, x.t, (tx) => applyDue(tx, x.t, pending!.id, x.user))).toBe(
      true,
    );
    expect(await withTenant(outbox, x.t, (tx) => applyDue(tx, x.t, pending!.id, x.user))).toBe(
      false,
    );
    expect(await visible(x.t, x.fact)).toBe(0); // s2 paused by the default
    const n = await owner.query(
      `select kind from notifications where tenant_id = $1 and channel = 'email' order by created_at`,
      [x.t],
    );
    expect(n.rows.map((r) => r.kind)).toEqual([
      'plan_downgrade_scheduled',
      'plan_downgrade_applied',
    ]);
    expect((await chain(x.t)).at(-1)?.payload).toMatchObject({ by: 'scheduler', pausedSources: 3 });
  });
});

describe('resume (AC-9)', () => {
  it('needs room; brings back a source (visible again, its waiting stage queued) and a channel (still offline)', async () => {
    const x = await overStarter();
    const { pending } = await changePlan(tdb.zone('operator'), x.t, 'starter', actor());
    await withTenant(tdb.zone('outbox'), x.t, (tx) => applyDue(tx, x.t, pending!.id, x.user));
    // No room on Starter for s2's 30 pages (95 used) nor a second channel.
    await expect(dash(x.t, (tx) => resume(tx, x.owner, 'source', x.s2))).rejects.toBeInstanceOf(
      PlanLimitError,
    );
    await expect(dash(x.t, (tx) => resume(tx, x.owner, 'channel', x.tg))).rejects.toMatchObject({
      metric: 'channels',
    });
    await expect(dash(x.t, (tx) => resume(tx, x.owner, 'source', x.s1))).rejects.toBeInstanceOf(
      NotPausedError,
    );
    await changePlan(tdb.zone('operator'), x.t, 'growth', actor());
    // A source paused while its crawl was queued gets its stage queued again.
    await owner.query(
      `update kb_sources set status = 'queued', stage = 'crawl', page_limit = 30 where id = $1`,
      [x.s2],
    );
    await dash(x.t, (tx) => resume(tx, x.owner, 'source', x.s2));
    expect(await visible(x.t, x.fact)).toBe(1);
    const job = await owner.query(
      `select payload from outbox where group_key = $1 and payload->>'stage' = 'crawl'`,
      [x.s2],
    );
    expect(job.rowCount).toBe(1);
    await dash(x.t, (tx) => resume(tx, x.owner, 'channel', x.tg));
    const ch = await owner.query(
      `select state, plan_paused_at from channel_connections where id = $1`,
      [x.tg],
    );
    expect(ch.rows[0]).toEqual({ state: 'offline', plan_paused_at: null });
    expect((await chain(x.t)).map((e) => e.event_type).slice(-2)).toEqual([
      'plan.source_resumed',
      'plan.channel_resumed',
    ]);
  });
});
