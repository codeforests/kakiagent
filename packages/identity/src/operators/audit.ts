import { schema, type Db, type Tx } from '@kaki/db';

/**
 * The operator audit (DSH-06; FEAT-070 §5.3, D9): the only writer of `operator_audit`.
 * `detail` is checked per action, so only codes, plan names and the operator's note get in.
 */
export type OpsAuditAction = (typeof schema.OPS_AUDIT_ACTIONS)[number];

export interface OperatorAuditInput {
  actor: 'operator' | 'cli';
  operatorId: string | null;
  action: OpsAuditAction;
  tenantId?: string | null | undefined;
  detail?: Record<string, unknown>;
  ip?: string | null | undefined;
}

export class OperatorAuditError extends Error {
  override name = 'OperatorAuditError';
}

const NOTE_MAX = 500;
const CLI_ACTIONS: readonly OpsAuditAction[] = [
  'operator.added',
  'operator.disabled',
  'operator.two_step_reset',
];
const TENANT_ACTIONS: readonly OpsAuditAction[] = [
  'tenant.viewed',
  'tenant.plan_changed',
  'tenant.suspended',
  'tenant.unsuspended',
];
const plan = (v: unknown) =>
  typeof v === 'string' && (schema.PLAN_TIERS as readonly string[]).includes(v);
const reason = (v: unknown) =>
  typeof v === 'string' && (schema.SUSPEND_REASONS as readonly string[]).includes(v);
const method = (v: unknown) => v === 'totp' || v === 'recovery';
const note = (v: unknown) => typeof v === 'string' && v.length >= 1 && v.length <= NOTE_MAX;

/** Allowed detail keys per action: required keys first, then optional ones. */
const SHAPES: Partial<
  Record<
    OpsAuditAction,
    {
      required: Record<string, (v: unknown) => boolean>;
      optional?: Record<string, (v: unknown) => boolean>;
    }
  >
> = {
  'operator.signed_in': { required: { method } },
  'operator.step_up': { required: { method } },
  'tenant.plan_changed': { required: { from: plan, to: plan } },
  'tenant.suspended': { required: { reason }, optional: { note } },
  'tenant.unsuspended': { required: {}, optional: { note } },
};

/** Throws `OperatorAuditError` unless the entry has §5.3's shape. */
export function assertOperatorAudit(e: OperatorAuditInput): void {
  if (!(schema.OPS_AUDIT_ACTIONS as readonly string[]).includes(e.action))
    throw new OperatorAuditError('action: unknown');
  if ((e.actor === 'cli') !== CLI_ACTIONS.includes(e.action))
    throw new OperatorAuditError('actor: cli only for the CLI actions');
  if (TENANT_ACTIONS.includes(e.action) !== Boolean(e.tenantId))
    throw new OperatorAuditError('tenantId: required for tenant actions only');
  if (e.actor === 'operator' && !e.operatorId) throw new OperatorAuditError('operatorId: required');
  const detail = e.detail ?? {};
  const shape = SHAPES[e.action] ?? { required: {} };
  const allowed = { ...shape.required, ...(shape.optional ?? {}) };
  for (const [k, v] of Object.entries(detail)) {
    const check = allowed[k];
    if (!check) throw new OperatorAuditError(`detail.${k}: not allowed for ${e.action}`);
    if (v === undefined) continue;
    if (!check(v)) throw new OperatorAuditError(`detail.${k}: invalid`);
  }
  for (const k of Object.keys(shape.required))
    if (detail[k] === undefined) throw new OperatorAuditError(`detail.${k}: required`);
}

export async function operatorAudit(tx: Tx | Db, e: OperatorAuditInput): Promise<void> {
  assertOperatorAudit(e);
  const detail = Object.fromEntries(
    Object.entries(e.detail ?? {}).filter(([, v]) => v !== undefined),
  );
  await tx.insert(schema.operatorAudit).values({
    actor: e.actor,
    operatorId: e.operatorId,
    action: e.action,
    targetTenantId: e.tenantId ?? null,
    detail,
    ip: e.ip ?? null,
  });
}
