import type { PlanGate } from '@kaki/kb';
import { sql, type Tx } from '@kaki/db';
import {
  lowerLimit,
  PLAN_FEATURES,
  PLAN_METRICS,
  planLimit,
  type LimitedMetric,
  type PlanFeature,
  type PlanMetric,
  type PlanTier,
} from './admin/plans.js';

/**
 * Plan limits and usage (DSH-04, DSH-08; FEAT-067 §5.1): `@kaki/tenancy/limits`. One usage
 * function, SQL `plan_usage_of()`, feeds both enforcement (`assertRoom`) and the meter
 * (`planView`), so the figures always match. Every function runs in the caller's tenant
 * transaction (dashboard, operator or outbox zone).
 */

/** 409 `plan_limit`: adding would pass the plan's limit (the API maps it, §3). */
export class PlanLimitError extends Error {
  constructor(
    readonly metric: LimitedMetric,
    readonly limit: number,
    readonly used: number,
    readonly plan: PlanTier,
  ) {
    super(`plan limit: ${metric}`);
  }
}

export interface EffectivePlan {
  plan: PlanTier;
  /** The plan of a pending downgrade, if any. */
  pendingTo: PlanTier | null;
  /** Per metric, the lower of the current and the pending plan's limit (null = unlimited). */
  limits: Record<PlanMetric, number | null>;
  /** Per metric, the plan whose limit applies (named in `PlanLimitError`). */
  limitedBy: Record<PlanMetric, PlanTier>;
}

/**
 * The limits in force: the current plan's, or per metric the lower of the current and the
 * pending plan's while a downgrade waits, so nothing is added that would pause in 7 days.
 * A trial (or ended trial) tenant is on `growth` (SRS D10).
 */
export async function effectivePlan(tx: Tx, tenantId: string): Promise<EffectivePlan> {
  const { rows } = await tx.execute<{ plan: PlanTier; pending_to: PlanTier | null }>(
    sql`select t.plan,
               (select d.to_plan from plan_downgrades d
                 where d.tenant_id = t.id and d.state = 'pending') as pending_to
          from tenants t where t.id = ${tenantId}`,
  );
  const row = rows[0];
  if (!row) throw new Error('effectivePlan: no tenant in this context');
  const limits = {} as Record<PlanMetric, number | null>;
  const limitedBy = {} as Record<PlanMetric, PlanTier>;
  for (const m of PLAN_METRICS) {
    const cur = planLimit(row.plan, m);
    const pend = row.pending_to ? planLimit(row.pending_to, m) : null;
    const low = row.pending_to ? lowerLimit(cur, pend) : cur;
    limits[m] = low;
    limitedBy[m] = row.pending_to && low !== cur ? row.pending_to : row.plan;
  }
  return { plan: row.plan, pendingTo: row.pending_to, limits, limitedBy };
}

/** Usage per metric (§5.1): the counts `assertRoom` and the meter use. */
export async function planUsage(tx: Tx, tenantId: string): Promise<Record<PlanMetric, number>> {
  const { rows } = await tx.execute<{ metric: PlanMetric; used: number }>(
    sql`select metric, used from plan_usage_of(${tenantId})`,
  );
  const out = { conversations: 0, pages: 0, files: 0, channels: 0 };
  for (const r of rows) out[r.metric] = Number(r.used);
  return out;
}

/** One addition per metric per tenant at a time, so two can't both take the last slot. */
async function lockMetric(tx: Tx, tenantId: string, metric: LimitedMetric) {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`plan.${metric}:${tenantId}`}, 0))`,
  );
}

/** What is left under the effective limit (null = unlimited, never negative). */
export async function room(
  tx: Tx,
  tenantId: string,
  metric: LimitedMetric,
): Promise<number | null> {
  await lockMetric(tx, tenantId, metric);
  const [eff, used] = [await effectivePlan(tx, tenantId), await planUsage(tx, tenantId)];
  const limit = eff.limits[metric];
  return limit === null ? null : Math.max(0, limit - used[metric]);
}

/** Throws `PlanLimitError` when `adding` more of `metric` would pass the effective limit. */
export async function assertRoom(
  tx: Tx,
  tenantId: string,
  metric: LimitedMetric,
  adding = 1,
): Promise<void> {
  await lockMetric(tx, tenantId, metric);
  const [eff, used] = [await effectivePlan(tx, tenantId), await planUsage(tx, tenantId)];
  const limit = eff.limits[metric];
  if (limit !== null && used[metric] + adding > limit)
    throw new PlanLimitError(metric, limit, used[metric], eff.limitedBy[metric]);
}

/** The gate kb's source writers take (they can't import tenancy). */
export const planGate: PlanGate = { room, assertRoom };

/** Whether the tenant's current plan has a feature (D10; FEAT-030 and FEAT-053 call it). */
export async function planFeature(tx: Tx, tenantId: string, feature: PlanFeature) {
  const { plan } = await effectivePlan(tx, tenantId);
  return PLAN_FEATURES[plan][feature];
}

/** 409 `channel_paused`: a channel paused by a downgrade goes live only after a resume. */
export class ChannelPausedError extends Error {}

/**
 * The channel limit at go-live (D1): non-widget channels about to go live (not live yet) must
 * fit, and none may be paused. The widget always goes live.
 */
export async function assertChannelsRoom(tx: Tx, tenantId: string, ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  const { rows } = await tx.execute<{ kind: string; state: string; paused: boolean }>(
    sql`select kind, state, plan_paused_at is not null as paused from channel_connections
         where tenant_id = ${tenantId} and id = any(${`{${ids.join(',')}}`}::uuid[])`,
  );
  if (rows.some((r) => r.paused)) throw new ChannelPausedError('channel paused');
  const adding = rows.filter((r) => r.kind !== 'widget' && r.state !== 'live').length;
  if (adding > 0) await assertRoom(tx, tenantId, 'channels', adding);
}
