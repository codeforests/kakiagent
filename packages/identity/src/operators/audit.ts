import { schema, sql, type Db, type Tx, type ZoneDb } from '@kaki/db';

type SQL = ReturnType<typeof sql>;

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
  'support.session_started',
  'support.session_ended',
  'support.viewed',
  'alert.acknowledged',
  // FEAT-072: the incident actions about one tenant.
  'incident.tenant_added',
  'incident.tenant_assessed',
  'incident.notice_queued',
];
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const uuid = (v: unknown) => typeof v === 'string' && UUID_RE.test(v);
const oneOf = (list: readonly string[]) => (v: unknown) =>
  typeof v === 'string' && list.includes(v);
const plan = (v: unknown) =>
  typeof v === 'string' && (schema.PLAN_TIERS as readonly string[]).includes(v);
const reason = (v: unknown) =>
  typeof v === 'string' && (schema.SUSPEND_REASONS as readonly string[]).includes(v);
const method = (v: unknown) => v === 'totp' || v === 'recovery';
const incidentRef = (v: unknown) => typeof v === 'string' && /^INC-\d{4}-\d{3,}$/.test(v);
const incident = { incidentId: uuid, ref: incidentRef };
const legal = {
  versionId: uuid,
  document: oneOf(['tos', 'aup', 'dpa', 'subprocessors']),
  version: (v: unknown) => typeof v === 'string' && /^[a-z0-9][a-z0-9_.:-]{0,63}$/.test(v),
  material: (v: unknown) => typeof v === 'boolean',
  notices: (v: unknown) => typeof v === 'number' && Number.isInteger(v) && v >= 0,
};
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
  // FEAT-067: `pending` when the change waits as a downgrade (true) or cancels one (false).
  'tenant.plan_changed': {
    required: { from: plan, to: plan },
    optional: { pending: (v: unknown) => typeof v === 'boolean' },
  },
  'tenant.suspended': { required: { reason }, optional: { note } },
  'tenant.unsuspended': { required: {}, optional: { note } },
  // FEAT-063 §5.3, D6: IDs and codes only, never filters or search text.
  'support.session_started': { required: { grantId: uuid } },
  'support.session_ended': {
    required: {
      sessionId: uuid,
      reason: oneOf(['operator', 'signed_out', 'expired', 'revoked', 'idle']),
    },
  },
  'support.viewed': {
    required: {
      sessionId: uuid,
      area: oneOf(['conversations', 'knowledge']),
      view: oneOf(['conversations', 'conversation', 'messages', 'facts', 'sources']),
    },
    optional: { conversationId: uuid },
  },
  // FEAT-071 §3: the alert and its kind only.
  'alert.acknowledged': {
    required: {
      alertId: uuid,
      kind: oneOf([
        'spend_spike',
        'conversation_limit',
        'message_limit',
        'automation_suspect',
        'incident_notice_due',
        'incident_notice_failed',
      ]),
    },
  },
  // FEAT-072 §3: the incident and codes only, never the operator's text.
  'incident.recorded': { required: incident },
  'incident.updated': { required: incident },
  'incident.status_changed': {
    required: { ...incident, status: oneOf(['assessing', 'confirmed', 'closed']) },
    optional: { outcome: oneOf(['breach', 'not_breach']) },
  },
  'incident.tenant_added': { required: incident },
  'incident.tenant_assessed': {
    required: { ...incident, state: oneOf(['affected', 'not_affected']) },
  },
  'incident.notice_queued': {
    required: { ...incident, kind: oneOf(['initial', 'update']), noticeId: uuid },
  },
  // FEAT-073 §3: the version and codes only, never its text.
  'legal.published': { required: legal },
  'legal.withdrawn': { required: legal },
  'incident.noted': { required: incident },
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

export const OPS_AUDIT_PAGE = 50;

export interface OperatorAuditFilter {
  operator?: string | undefined;
  action?: OpsAuditAction | undefined;
  tenant?: string | undefined;
  /** SGT dates (`YYYY-MM-DD`), inclusive. */
  from?: string | undefined;
  to?: string | undefined;
  /** The last `seq` of the previous page. */
  cursor?: number | undefined;
}

export interface OperatorAuditRecord {
  seq: number;
  at: Date;
  actor: 'operator' | 'cli';
  operator: { id: string; name: string } | null;
  action: OpsAuditAction;
  /** Null for operator actions; a deleted tenant keeps its ID with the ID as its name. */
  tenant: { id: string; name: string } | null;
  detail: Record<string, string>;
  ip: string | null;
}

interface AuditRow extends Record<string, unknown> {
  seq: string | number;
  at: Date;
  actor: 'operator' | 'cli';
  operator_id: string | null;
  operator_name: string | null;
  action: OpsAuditAction;
  target_tenant_id: string | null;
  detail: Record<string, string>;
  ip: string | null;
}

/**
 * The operator audit page (§3 `GET /audit`): 50 a page, newest first, keyset on `seq`.
 * Tenant names come from `ops_tenant_names()` (the zone can't read `tenants.name`).
 */
export async function listOperatorAudit(
  opDb: ZoneDb,
  f: OperatorAuditFilter,
): Promise<{ items: OperatorAuditRecord[]; nextCursor: number | null }> {
  const where: SQL[] = [sql`true`];
  if (f.operator) where.push(sql`a.operator_id = ${f.operator}`);
  if (f.action) where.push(sql`a.action = ${f.action}`);
  if (f.tenant) where.push(sql`a.target_tenant_id = ${f.tenant}`);
  if (f.from) where.push(sql`a.at >= (${f.from}::date::timestamp at time zone 'Asia/Singapore')`);
  if (f.to) where.push(sql`a.at < ((${f.to}::date + 1)::timestamp at time zone 'Asia/Singapore')`);
  if (f.cursor) where.push(sql`a.seq < ${f.cursor}`);
  const { rows } = await opDb.db.execute<AuditRow>(
    sql`select a.seq, a.at, a.actor, a.operator_id, o.display_name as operator_name, a.action,
               a.target_tenant_id, a.detail, host(a.ip) as ip
          from operator_audit a left join operators o on o.id = a.operator_id
         where ${sql.join(where, sql` and `)}
         order by a.seq desc
         limit ${OPS_AUDIT_PAGE + 1}`,
  );
  const page = rows.slice(0, OPS_AUDIT_PAGE);
  const ids = [...new Set(page.map((r) => r.target_tenant_id).filter((x): x is string => !!x))];
  const names = new Map<string, string>();
  if (ids.length) {
    const res = await opDb.db.execute<{ id: string; name: string }>(
      sql`select id, name from ops_tenant_names(${`{${ids.join(',')}}`}::uuid[])`,
    );
    for (const r of res.rows) names.set(r.id, r.name);
  }
  const items = page.map((r) => ({
    seq: Number(r.seq),
    at: new Date(r.at),
    actor: r.actor,
    operator:
      r.operator_id && r.operator_name !== null
        ? { id: r.operator_id, name: r.operator_name }
        : null,
    action: r.action,
    tenant: r.target_tenant_id
      ? { id: r.target_tenant_id, name: names.get(r.target_tenant_id) ?? r.target_tenant_id }
      : null,
    detail: r.detail,
    ip: r.ip,
  }));
  return {
    items,
    nextCursor: rows.length > OPS_AUDIT_PAGE ? items[items.length - 1]!.seq : null,
  };
}

/** Every operator, for the audit page's filter (§3 `GET /operators`). */
export async function listOperators(
  opDb: ZoneDb,
): Promise<{ id: string; name: string; status: 'active' | 'disabled' }[]> {
  const { rows } = await opDb.db.execute<{
    id: string;
    name: string;
    status: 'active' | 'disabled';
  }>(sql`select id, display_name as name, status from operators order by lower(display_name), id`);
  return rows;
}
