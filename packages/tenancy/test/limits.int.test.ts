/**
 * Plan limits (DSH-04, DSH-08; FEAT-067 §5.1, AC-1–AC-3): each limit on Starter through the
 * real callers, the page ceiling, the widget always live, trial = Growth, and a pending
 * downgrade holding new additions to the lower limits.
 */
import { withTenant, type Tx } from '@kaki/db';
import { startTestDatabase, type TestDatabase } from '@kaki/db/testing';
import { createFileSource, createWebsiteSource, dashboardKb, parseWebsite } from '@kaki/kb';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { goLiveOne } from '../src/index.js';
import {
  assertRoom,
  ChannelPausedError,
  effectivePlan,
  planFeature,
  planGate,
  PlanLimitError,
  planUsage,
} from '../src/limits.js';

let tdb: TestDatabase;
let owner: pg.Client;
const TODAY = '2026-12-23';

beforeAll(async () => {
  tdb = await startTestDatabase();
  owner = new pg.Client({ connectionString: tdb.ownerUrl });
  await owner.connect();
});
afterAll(async () => {
  await owner?.end();
  await tdb?.stop();
});

const dash = <T>(tenantId: string, fn: (tx: Tx) => Promise<T>) =>
  withTenant(tdb.zone('dashboard'), tenantId, fn);

/** A tenant past its first go-live, on `plan` (assigned unless `trial`). */
async function tenant(plan: 'starter' | 'growth' | 'pro' | 'trial') {
  const id = randomUUID();
  const slug = `l-${id.slice(0, 8)}`;
  await owner.query(
    `insert into tenants (id, slug, name, widget_key, plan, plan_assigned_at)
     values ($1, $2, 'Limits Co', $3, $4, $5)`,
    [
      id,
      slug,
      `wk_${slug}`,
      plan === 'trial' ? 'growth' : plan,
      plan === 'trial' ? null : new Date(),
    ],
  );
  const user = (
    await owner.query<{ id: string }>(`insert into users (email) values ($1) returning id`, [
      `${slug}@limits.test`,
    ])
  ).rows[0]!.id;
  await owner.query(
    `insert into onboarding_progress (tenant_id, first_live_at, first_live_by) values ($1, now(), $2)`,
    [id, user],
  );
  return { tenantId: id, userId: user };
}

const files = (t: string, n: number) =>
  owner.query(
    `insert into kb_sources (tenant_id, kind, name, upload_key, file_size, created_by, status)
     select $1, 'file', 'f.pdf', 'up/' || gen_random_uuid(), 10, 'u', 'ready' from generate_series(1, $2::int)`,
    [t, n],
  );

const addFile = (t: { tenantId: string; userId: string }) =>
  dash(t.tenantId, (tx) =>
    createFileSource(
      dashboardKb(tx, t.tenantId, t.userId),
      { uploadId: randomUUID(), fileName: 'menu.pdf', sizeBytes: 100 },
      { plan: planGate },
    ),
  );

const addSite = (t: { tenantId: string; userId: string }, host: string) =>
  dash(t.tenantId, (tx) =>
    createWebsiteSource(dashboardKb(tx, t.tenantId, t.userId), parseWebsite(`https://${host}/`), {
      pageLimit: 2000,
      plan: planGate,
    }),
  );

async function channel(t: string, kind: string, state = 'offline') {
  const { rows } = await owner.query<{ id: string; version: number }>(
    `insert into channel_connections (tenant_id, kind, state, offline_mode) values ($1, $2, $3, 'message')
     on conflict (tenant_id, kind) do update set state = excluded.state
     returning id, version`,
    [t, kind, state],
  );
  return rows[0]!;
}

const goLive = (t: { tenantId: string; userId: string }, c: { id: string; version: number }) =>
  dash(t.tenantId, (tx) => goLiveOne(tx, { ...t, id: c.id, version: c.version, today: TODAY }));

describe('plan limits (FEAT-067 §5.1)', () => {
  it('Starter: the 51st file is refused with the plan_limit shape', async () => {
    const t = await tenant('starter');
    await files(t.tenantId, 49);
    await addFile(t);
    const err = await addFile(t).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PlanLimitError);
    expect(err).toMatchObject({ metric: 'files', limit: 50, used: 50, plan: 'starter' });
  });

  it('Starter: a website gets the pages left (40 of 100); none left is refused', async () => {
    const t = await tenant('starter');
    const a = await addSite(t, 'a.limits.test');
    expect(a.pageLimit).toBe(100);
    await owner.query(
      `update kb_sources set status = 'ready', stage = null, pages_included = 60 where id = $1`,
      [a.id],
    );
    expect((await addSite(t, 'b.limits.test')).pageLimit).toBe(40);
    await expect(addSite(t, 'c.limits.test')).rejects.toMatchObject({
      metric: 'pages',
      limit: 100,
      used: 100,
    });
  });

  it('Starter: one non-widget channel live; the widget always goes live; a paused channel never', async () => {
    const t = await tenant('starter');
    const w = await channel(t.tenantId, 'widget');
    const email = await channel(t.tenantId, 'email');
    const tg = await channel(t.tenantId, 'telegram');
    expect(await goLive(t, email)).toMatchObject({ state: 'live' });
    await expect(goLive(t, tg)).rejects.toMatchObject({ metric: 'channels', limit: 1, used: 1 });
    expect(await goLive(t, w)).toMatchObject({ state: 'live' });
    // Re-going live on a live channel needs no extra room.
    await owner.query(`update channel_connections set plan_paused_at = now() where id = $1`, [
      tg.id,
    ]);
    await expect(goLive(t, tg)).rejects.toBeInstanceOf(ChannelPausedError);
  });

  it('a trial (and an ended trial) has Growth limits and features', async () => {
    const t = await tenant('trial');
    await owner.query(`update tenants set created_at = now() - interval '15 days' where id = $1`, [
      t.tenantId,
    ]);
    const eff = await dash(t.tenantId, (tx) => effectivePlan(tx, t.tenantId));
    expect(eff).toMatchObject({ plan: 'growth', pendingTo: null });
    expect(eff.limits).toEqual({ conversations: 3000, pages: 500, files: 200, channels: null });
    expect(await dash(t.tenantId, (tx) => planFeature(tx, t.tenantId, 'proactiveGreetings'))).toBe(
      true,
    );
    expect(await dash(t.tenantId, (tx) => planFeature(tx, t.tenantId, 'webhooks'))).toBe(false);
    await files(t.tenantId, 120);
    await addFile(t); // 121 of 200
  });

  it('a pending downgrade holds new additions to the lower limits', async () => {
    const t = await tenant('growth');
    await files(t.tenantId, 50);
    await owner.query(
      `insert into plan_downgrades (tenant_id, from_plan, to_plan, effective_at) values ($1, 'growth', 'starter', now() + interval '7 days')`,
      [t.tenantId],
    );
    const eff = await dash(t.tenantId, (tx) => effectivePlan(tx, t.tenantId));
    expect(eff).toMatchObject({ plan: 'growth', pendingTo: 'starter' });
    expect(eff.limits).toEqual({ conversations: 1000, pages: 100, files: 50, channels: 1 });
    await expect(addFile(t)).rejects.toMatchObject({ metric: 'files', limit: 50, plan: 'starter' });
    // Conversations are never refused: there is no conversations gate.
    const used = await dash(t.tenantId, (tx) => planUsage(tx, t.tenantId));
    expect(used).toMatchObject({ files: 50, channels: 0 });
    await expect(
      dash(t.tenantId, (tx) => assertRoom(tx, t.tenantId, 'channels', 1)),
    ).resolves.toBeUndefined();
  });
});
