import type { OpsPlanPreview, OpsTenantDetail, PendingDowngrade } from '@kaki/contracts';
import { sql, type Tx, type ZoneDb } from '@kaki/db';
import { audit, auditCode } from '@kaki/governance';
import { operatorAudit } from '@kaki/identity/operators';
import { notify } from '@kaki/platform/notifications';
import { planUsage } from '../limits.js';
import { NoPendingDowngradeError } from '../downgrade.js';
import { TenantNotFoundError } from './errors.js';
import { DOWNGRADE_NOTICE_DAYS, PLAN_LIMITS, type PlanTier } from './plans.js';
import { tenantDetail } from './read.js';
import { inTenant } from './tenant-tx.js';
import type { OperatorActor } from './tenant-tx.js';

/**
 * Pending downgrades, the operator's side (DSH-07; FEAT-067 §3, §5.2): the preview before a
 * plan change, scheduling one (from `changePlan`), and cancelling one. Each in the tenant's
 * context on the operator zone, with the tenant chain (codes and counts) and the operator
 * audit in the same transaction.
 */

const DAY_MS = 86_400_000;

interface Row extends Record<string, unknown> {
  id: string;
  from_plan: PlanTier;
  to_plan: PlanTier;
  effective_at: Date;
  chosen_at: Date | null;
  chosen_by: string | null;
  version: number;
}

const toPending = (r: Row): PendingDowngrade => ({
  id: r.id,
  from: r.from_plan,
  to: r.to_plan,
  effectiveAt: new Date(r.effective_at).toISOString(),
  chosenAt: r.chosen_at ? new Date(r.chosen_at).toISOString() : null,
  chosenBy: r.chosen_by ? { userId: r.chosen_by, name: null } : null,
  version: r.version,
});

/** `GET /tenants/:id/plan-preview?plan=`: whether usage fits, what is over, and when. */
export async function planPreview(
  opDb: ZoneDb,
  tenantId: string,
  plan: PlanTier,
  now: Date = new Date(),
): Promise<OpsPlanPreview> {
  const usage = await inTenant(opDb, tenantId, async (tx) => {
    const { rows } = await tx.execute(sql`select id from tenants where id = ${tenantId}`);
    if (!rows[0]) return null;
    return planUsage(tx, tenantId);
  });
  if (!usage) throw new TenantNotFoundError();
  const over: OpsPlanPreview['over'] = {};
  for (const m of ['pages', 'files', 'channels'] as const) {
    const limit = PLAN_LIMITS[plan][m];
    if (limit !== null && usage[m] > limit) over[m] = { used: usage[m], limit };
  }
  const fits = Object.keys(over).length === 0;
  return {
    plan,
    fits,
    over,
    effectiveAt: new Date(
      fits ? now.getTime() : now.getTime() + DOWNGRADE_NOTICE_DAYS * DAY_MS,
    ).toISOString(),
  };
}

/** Inserts the pending row 7 days out, audits both logs and alerts the Owner (from `changePlan`). */
export async function schedule(
  tx: Tx,
  tenantId: string,
  from: PlanTier,
  to: PlanTier,
  actor: OperatorActor,
): Promise<PendingDowngrade> {
  const { rows } = await tx.execute<Row>(
    sql`insert into plan_downgrades (tenant_id, from_plan, to_plan, requested_by, effective_at)
        values (${tenantId}, ${from}, ${to}, ${actor.operatorId},
                now() + make_interval(days => ${DOWNGRADE_NOTICE_DAYS}))
        returning id, from_plan, to_plan, effective_at, chosen_at, chosen_by, version`,
  );
  const row = rows[0]!;
  await audit.append(tx, tenantId, {
    action: 'plan.downgrade_scheduled',
    actorType: 'operator',
    actorId: actor.operatorId,
    subjectType: 'tenant',
    subjectId: tenantId,
    payload: { from: auditCode(from), to: auditCode(to), days: DOWNGRADE_NOTICE_DAYS },
  });
  await operatorAudit(tx, {
    actor: 'operator',
    operatorId: actor.operatorId,
    action: 'tenant.plan_changed',
    tenantId,
    detail: { from, to, pending: true },
    ip: actor.ip,
  });
  const { rows: owners } = await tx.execute<{ user_id: string }>(
    sql`select user_id from memberships where role = 'owner' and status = 'active'`,
  );
  if (owners[0])
    await notify(tx, {
      tenantId,
      kind: 'plan_downgrade_scheduled',
      recipients: [owners[0].user_id],
      subject: { type: 'plan', id: row.id },
      dedupeKey: `plan_downgrade_scheduled:${row.id}`,
    });
  return toPending(row);
}

/** Cancels the pending downgrade in this transaction, audited; false when there is none. */
export async function cancelPendingIn(
  tx: Tx,
  tenantId: string,
  actor: OperatorActor,
): Promise<boolean> {
  const { rows } = await tx.execute<Row>(
    sql`update plan_downgrades set state = 'cancelled', version = version + 1
         where state = 'pending'
        returning id, from_plan, to_plan, effective_at, chosen_at, chosen_by, version`,
  );
  const row = rows[0];
  if (!row) return false;
  await audit.append(tx, tenantId, {
    action: 'plan.downgrade_cancelled',
    actorType: 'operator',
    actorId: actor.operatorId,
    subjectType: 'tenant',
    subjectId: tenantId,
    payload: { from: auditCode(row.from_plan), to: auditCode(row.to_plan) },
  });
  await operatorAudit(tx, {
    actor: 'operator',
    operatorId: actor.operatorId,
    action: 'tenant.plan_changed',
    tenantId,
    detail: { from: row.to_plan, to: row.from_plan, pending: false },
    ip: actor.ip,
  });
  return true;
}

/** `DELETE /tenants/:id/plan/pending`: `NoPendingDowngradeError` when none. */
export async function cancelPending(
  opDb: ZoneDb,
  tenantId: string,
  actor: OperatorActor,
): Promise<OpsTenantDetail> {
  await inTenant(opDb, tenantId, async (tx) => {
    if (!(await cancelPendingIn(tx, tenantId, actor))) throw new NoPendingDowngradeError();
  });
  return tenantDetail(opDb, tenantId);
}
