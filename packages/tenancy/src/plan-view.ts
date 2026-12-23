import type { PlanView } from '@kaki/contracts';
import { sql, type Tx } from '@kaki/db';
import { PLAN_FEATURES, PLAN_LIMITS, planLimit, planState, type PlanTier } from './admin/plans.js';
import { pendingDowngrade } from './downgrade.js';
import { planUsage } from './limits.js';

/**
 * Plan and usage (SCR-APP-046; DSH-04, DSH-07, DSH-08; FEAT-067 §3): the plan, its state, its
 * limits and features, usage from the same `planUsage` enforcement uses (AC-3), the pending
 * downgrade and what is paused. In the caller's dashboard transaction.
 */
export async function planView(
  tx: Tx,
  tenantId: string,
  opts: {
    canChoose: boolean;
    contact: string | null;
    /** Member names (the identity zone's `memberNames`), for who chose the selection. */
    names?: (userIds: string[]) => Promise<Map<string, string>>;
    now?: Date;
  },
): Promise<PlanView> {
  const now = opts.now ?? new Date();
  const { rows } = await tx.execute<{
    plan: PlanTier;
    plan_assigned_at: Date | null;
    created_at: Date;
    period_start: Date;
  }>(
    sql`select plan, plan_assigned_at, created_at,
               (date_trunc('month', now() at time zone 'Asia/Singapore') at time zone 'Asia/Singapore') as period_start
          from tenants where id = ${tenantId}`,
  );
  const t = rows[0];
  if (!t) throw new Error('planView: no tenant in this context');
  const st = planState(
    {
      plan: t.plan,
      planAssignedAt: t.plan_assigned_at ? new Date(t.plan_assigned_at) : null,
      createdAt: new Date(t.created_at),
    },
    now,
  );
  const used = await planUsage(tx, tenantId);
  const pending = await pendingDowngrade(tx);
  if (pending?.chosenBy && opts.names) {
    const names = await opts.names([pending.chosenBy.userId]);
    pending.chosenBy.name = names.get(pending.chosenBy.userId) ?? null;
  }
  const sources = (
    await tx.execute<{ id: string; kind: string; name: string; pages: number; paused_at: Date }>(
      sql`select id, kind, name, paused_at,
                 plan_source_pages(kind, status, pages_included, page_limit) as pages
            from kb_sources where paused_at is not null order by paused_at, created_at, id`,
    )
  ).rows;
  const channels = (
    await tx.execute<{ id: string; kind: string; plan_paused_at: Date }>(
      sql`select id, kind, plan_paused_at from channel_connections
           where plan_paused_at is not null order by plan_paused_at, id`,
    )
  ).rows;
  const usage = (m: 'conversations' | 'pages' | 'files' | 'channels') => ({
    used: used[m],
    limit: planLimit(t.plan, m),
  });
  return {
    plan: t.plan,
    state: st.state,
    trialEndsAt: st.trialEndsAt?.toISOString() ?? null,
    limits: PLAN_LIMITS[t.plan],
    features: PLAN_FEATURES[t.plan],
    usage: {
      conversations: usage('conversations'),
      pages: usage('pages'),
      files: usage('files'),
      channels: usage('channels'),
    },
    periodStart: new Date(t.period_start).toISOString(),
    pending,
    paused: {
      sources: sources.map((s) => ({
        id: s.id,
        kind: s.kind,
        name: s.name,
        pages: Number(s.pages),
        pausedAt: new Date(s.paused_at).toISOString(),
      })),
      channels: channels.map((c) => ({
        id: c.id,
        kind: c.kind,
        pausedAt: new Date(c.plan_paused_at).toISOString(),
      })),
    },
    contact: opts.contact,
    canChoose: opts.canChoose,
  };
}
