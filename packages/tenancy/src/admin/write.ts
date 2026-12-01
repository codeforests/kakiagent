import type { OpsTenantDetail, SuspendReason } from '@kaki/contracts';
import { sql, withTenant, type Tx, type ZoneDb } from '@kaki/db';
import { audit, auditCode } from '@kaki/governance';
import { operatorAudit } from '@kaki/identity/operators';
import {
  AlreadySuspendedError,
  NotSuspendedError,
  SamePlanError,
  TenantDeletingError,
  TenantNotFoundError,
} from './errors.js';
import type { PlanTier } from './plans.js';
import { tenantDetail } from './read.js';

/**
 * Plan changes and suspension (DSH-06; FEAT-070 §5.2, D8, D9). Each runs in one transaction
 * in the tenant's context on the operator zone, which may update only the plan and
 * suspension columns: the conditional update, the tenant-chain entry (codes only, never the
 * note) and the operator-audit row (with the note) commit or roll back together.
 */
export interface OperatorActor {
  operatorId: string;
  ip?: string | null | undefined;
}

interface Current extends Record<string, unknown> {
  status: 'active' | 'suspended';
  plan: PlanTier;
  plan_assigned_at: Date | null;
  deleting: boolean;
}

async function current(tx: Tx, tenantId: string): Promise<Current> {
  const { rows } = await tx.execute<Current>(
    sql`select status, plan, plan_assigned_at, delete_after is not null as deleting
          from tenants where id = ${tenantId} for update`,
  );
  if (!rows[0]) throw new TenantNotFoundError();
  // FEAT-010 D12: nothing changes on a business that is scheduled for deletion.
  if (rows[0].deleting) throw new TenantDeletingError();
  return rows[0];
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function inTenant<T>(opDb: ZoneDb, tenantId: string, fn: (tx: Tx) => Promise<T>) {
  // A malformed ID can't name a tenant; checked here so Postgres never sees it.
  if (!UUID_RE.test(tenantId)) throw new TenantNotFoundError();
  return withTenant(opDb, tenantId, fn);
}

/** Assigns a plan (§3 `PUT /tenants/:id/plan`); `SamePlanError` when already assigned to it. */
export async function changePlan(
  opDb: ZoneDb,
  tenantId: string,
  plan: PlanTier,
  actor: OperatorActor,
): Promise<OpsTenantDetail> {
  await inTenant(opDb, tenantId, async (tx) => {
    const before = await current(tx, tenantId);
    if (before.plan === plan && before.plan_assigned_at !== null) throw new SamePlanError();
    const { rows } = await tx.execute(
      sql`update tenants
             set plan = ${plan}, plan_assigned_at = now(), plan_assigned_by = ${actor.operatorId}
           where id = ${tenantId}
             and (plan is distinct from ${plan} or plan_assigned_at is null)
          returning id`,
    );
    if (!rows[0]) throw new SamePlanError();
    await audit.append(tx, tenantId, {
      action: 'plan.changed',
      actorType: 'operator',
      actorId: actor.operatorId,
      subjectType: 'tenant',
      subjectId: tenantId,
      payload: { from: auditCode(before.plan), to: auditCode(plan) },
    });
    await operatorAudit(tx, {
      actor: 'operator',
      operatorId: actor.operatorId,
      action: 'tenant.plan_changed',
      tenantId,
      detail: { from: before.plan, to: plan },
      ip: actor.ip,
    });
  });
  return tenantDetail(opDb, tenantId);
}

/**
 * Suspends a tenant (§3, §5.5): status and suspension columns, both logs. The caller publishes
 * `tenant_suspended` after the commit so realtime closes the tenant's sockets.
 */
export async function suspendTenant(
  opDb: ZoneDb,
  tenantId: string,
  input: { reason: SuspendReason; note?: string | undefined },
  actor: OperatorActor,
): Promise<OpsTenantDetail> {
  await inTenant(opDb, tenantId, async (tx) => {
    await current(tx, tenantId);
    const { rows } = await tx.execute(
      sql`update tenants
             set status = 'suspended', suspended_at = now(), suspended_by = ${actor.operatorId},
                 suspend_reason = ${input.reason}
           where id = ${tenantId} and status = 'active'
          returning id`,
    );
    if (!rows[0]) throw new AlreadySuspendedError();
    await audit.append(tx, tenantId, {
      action: 'tenant.suspended',
      actorType: 'operator',
      actorId: actor.operatorId,
      subjectType: 'tenant',
      subjectId: tenantId,
      payload: { reason: auditCode(input.reason) },
    });
    await operatorAudit(tx, {
      actor: 'operator',
      operatorId: actor.operatorId,
      action: 'tenant.suspended',
      tenantId,
      detail: { reason: input.reason, note: input.note || undefined },
      ip: actor.ip,
    });
  });
  return tenantDetail(opDb, tenantId);
}

/** Lifts a suspension (§3); the kill switch keeps whatever state it had (D8). */
export async function unsuspendTenant(
  opDb: ZoneDb,
  tenantId: string,
  input: { note?: string | undefined },
  actor: OperatorActor,
): Promise<OpsTenantDetail> {
  await inTenant(opDb, tenantId, async (tx) => {
    await current(tx, tenantId);
    const { rows } = await tx.execute(
      sql`update tenants
             set status = 'active', suspended_at = null, suspended_by = null, suspend_reason = null
           where id = ${tenantId} and status = 'suspended'
          returning id`,
    );
    if (!rows[0]) throw new NotSuspendedError();
    await audit.append(tx, tenantId, {
      action: 'tenant.unsuspended',
      actorType: 'operator',
      actorId: actor.operatorId,
      subjectType: 'tenant',
      subjectId: tenantId,
      payload: {},
    });
    await operatorAudit(tx, {
      actor: 'operator',
      operatorId: actor.operatorId,
      action: 'tenant.unsuspended',
      tenantId,
      detail: { note: input.note || undefined },
      ip: actor.ip,
    });
  });
  return tenantDetail(opDb, tenantId);
}
