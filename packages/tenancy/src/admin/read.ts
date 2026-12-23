import {
  OPS_PAGE_SIZE,
  type OpsTenantDetail,
  type OpsTenantPage,
  type OpsTenantQuery,
  type OpsTenantRow,
  type PendingDowngrade,
} from '@kaki/contracts';
import { sql, withTenant, type ZoneDb } from '@kaki/db';
import { TenantNotFoundError } from './errors.js';
import { planState, type PlanTier } from './plans.js';

/**
 * Cross-tenant reads for the operator console (DSH-06; FEAT-070 §5.2, D6): only through the
 * `ops_tenants()`/`ops_tenant()` SECURITY DEFINER functions (migration 0063), which return
 * metadata, counts and sums, never content. The operator zone has no other read on tenants.
 */
interface RowBase extends Record<string, unknown> {
  id: string;
  name: string;
  slug: string;
  status: 'active' | 'suspended' | 'deleting';
  plan: PlanTier;
  plan_assigned_at: Date | string | null;
  created_at: Date | string;
  conversations_this_month: string | number;
  fair_use: number;
  spend_usd_7d: string | number;
  last_active_at: Date | string | null;
}

interface ListRow extends RowBase {
  channels_live: number;
  channels_offline: number;
  channels_degraded: number;
  total: string | number;
}

interface DetailRow extends RowBase {
  plan_assigned_by_id: string | null;
  plan_assigned_by_name: string | null;
  mfa_required: boolean;
  ai_paused: boolean;
  suspended_at: Date | string | null;
  suspended_by_id: string | null;
  suspended_by_name: string | null;
  suspend_reason: NonNullable<OpsTenantDetail['suspension']>['reason'] | null;
  conversations_last_month: string | number;
  spend_usd_this_month: string | number;
  spend_usd_30d: string | number;
  members: number;
  owners: { name: string | null; email: string }[];
  /** FEAT-010: the deletion schedule (0065). */
  deletion_requested_at: Date | string | null;
  delete_after: Date | string | null;
  channel_list: {
    kind: string;
    state: string;
    health: string;
    healthReason: string | null;
    degradedSince: string | null;
  }[];
}

const iso = (v: Date | string) => new Date(v).toISOString();
const isoOrNull = (v: Date | string | null) => (v === null ? null : iso(v));
/** Money to the cent's hundredth: numeric arrives as a string. */
const usd = (v: string | number) => Math.round(Number(v) * 10_000) / 10_000;

function rowOf(r: RowBase, channels: OpsTenantRow['channels'], now: Date): OpsTenantRow {
  const created = new Date(r.created_at);
  const assigned = r.plan_assigned_at === null ? null : new Date(r.plan_assigned_at);
  const ps = planState({ plan: r.plan, planAssignedAt: assigned, createdAt: created }, now);
  return {
    id: r.id,
    name: r.name,
    slug: r.slug,
    status: r.status,
    plan: r.plan,
    planState: ps.state,
    trialEndsAt: ps.trialEndsAt?.toISOString() ?? null,
    conversationsThisMonth: Number(r.conversations_this_month),
    fairUse: r.fair_use,
    spendUsd7d: usd(r.spend_usd_7d),
    channels,
    lastActiveAt: isoOrNull(r.last_active_at),
    createdAt: created.toISOString(),
  };
}

/** One page of the tenant list (§3): filters, sort and 50 a page are the function's. */
export async function listTenants(
  opDb: ZoneDb,
  f: OpsTenantQuery,
  now: Date = new Date(),
): Promise<OpsTenantPage> {
  const { rows } = await opDb.db.execute<ListRow>(
    sql`select * from ops_tenants(${f.q ?? null}, ${f.plan ?? null}, ${f.state ?? null},
                                  ${f.health ?? null}, ${f.overFairUse ?? null}, ${f.sort},
                                  ${f.page})`,
  );
  return {
    items: rows.map((r) =>
      rowOf(
        r,
        { live: r.channels_live, offline: r.channels_offline, degraded: r.channels_degraded },
        now,
      ),
    ),
    total: rows[0] ? Number(rows[0].total) : 0,
    page: f.page,
    pageSize: OPS_PAGE_SIZE,
  };
}

/** One tenant's detail (§3); `TenantNotFoundError` for an unknown ID. */
export async function tenantDetail(
  opDb: ZoneDb,
  tenantId: string,
  now: Date = new Date(),
): Promise<OpsTenantDetail> {
  const { rows } = await opDb.db.execute<DetailRow>(
    sql`select * from ops_tenant(${tenantId}::uuid)`,
  );
  const r = rows[0];
  if (!r) throw new TenantNotFoundError();
  const pendingDowngrade = await pendingDowngradeOf(opDb, tenantId);
  const channels = {
    live: r.channel_list.filter((c) => c.state === 'live').length,
    offline: r.channel_list.filter((c) => c.state === 'offline').length,
    degraded: r.channel_list.filter((c) => c.health !== 'ok' && c.health !== 'unknown').length,
  };
  return {
    ...rowOf(r, channels, now),
    owners: r.owners,
    members: r.members,
    mfaRequired: r.mfa_required,
    aiPaused: r.ai_paused,
    planAssignedAt: isoOrNull(r.plan_assigned_at),
    planAssignedBy:
      r.plan_assigned_by_id && r.plan_assigned_by_name !== null
        ? { id: r.plan_assigned_by_id, name: r.plan_assigned_by_name }
        : null,
    suspension:
      r.suspended_at !== null && r.suspend_reason !== null
        ? {
            at: iso(r.suspended_at),
            by:
              r.suspended_by_id && r.suspended_by_name !== null
                ? { id: r.suspended_by_id, name: r.suspended_by_name }
                : null,
            reason: r.suspend_reason,
          }
        : null,
    usage: {
      conversationsThisMonth: Number(r.conversations_this_month),
      conversationsLastMonth: Number(r.conversations_last_month),
      fairUse: r.fair_use,
      spendUsdThisMonth: usd(r.spend_usd_this_month),
      spendUsd30d: usd(r.spend_usd_30d),
    },
    deletion:
      r.deletion_requested_at !== null && r.delete_after !== null
        ? { requestedAt: iso(r.deletion_requested_at), deleteAfter: iso(r.delete_after) }
        : null,
    pendingDowngrade,
    channelList: r.channel_list.map((c) => ({
      ...c,
      degradedSince: c.degradedSince === null ? null : iso(c.degradedSince),
    })),
  };
}

/** The tenant's pending downgrade (FEAT-067 §3), read in its context on the operator zone. */
async function pendingDowngradeOf(
  opDb: ZoneDb,
  tenantId: string,
): Promise<PendingDowngrade | null> {
  return withTenant(opDb, tenantId, async (tx) => {
    const { rows } = await tx.execute<{
      id: string;
      from_plan: PlanTier;
      to_plan: PlanTier;
      effective_at: Date | string;
      chosen_at: Date | string | null;
      chosen_by: string | null;
      version: number;
    }>(
      sql`select id, from_plan, to_plan, effective_at, chosen_at, chosen_by, version
            from plan_downgrades where state = 'pending'`,
    );
    const p = rows[0];
    if (!p) return null;
    return {
      id: p.id,
      from: p.from_plan,
      to: p.to_plan,
      effectiveAt: iso(p.effective_at),
      chosenAt: isoOrNull(p.chosen_at),
      chosenBy: p.chosen_by ? { userId: p.chosen_by, name: null } : null,
      version: p.version,
    };
  });
}
