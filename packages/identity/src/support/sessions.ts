import { sql, type Tx } from '@kaki/db';
import { audit, auditCode, auditId } from '@kaki/governance';
import { operatorAudit } from '../operators/audit.js';
import { SupportError } from './errors.js';
import { SUPPORT_IDLE_MINUTES, type SupportArea, type SupportEndReason } from './grants.js';

/**
 * Support sessions (DSH-06, UC-33; FEAT-063 §5.1, D2, D4, D13), operator side. Every function
 * runs in the caller's `withTenant(operatorDb, tenantId, …)` transaction; the operator and
 * console-session IDs come from the verified operator session only. Each start and end is
 * written once to the tenant chain (IDs and codes) and once to the operator audit.
 */
export interface SupportActor {
  operatorId: string;
  operatorName: string;
  /** The operator's console session (`operator_sessions.id`). */
  operatorSessionId: string;
  ip?: string | null | undefined;
}

export interface OpenSupportSession {
  id: string;
  grantId: string;
  areas: SupportArea[];
  expiresAt: Date;
  grantedBy: string | null;
  startedAt: Date;
  lastSeenAt: Date;
}

export type SupportSessionState =
  | { open: true; session: OpenSupportSession }
  | { open: false; reason: SupportEndReason | 'no_session' };

export const SUPPORT_VIEWS = [
  'conversations',
  'conversation',
  'messages',
  'facts',
  'sources',
] as const;
export type SupportViewKind = (typeof SUPPORT_VIEWS)[number];

interface Row extends Record<string, unknown> {
  id: string;
  grant_id: string;
  operator_session_id: string;
  started_at: Date;
  last_seen_at: Date;
  ended_at: Date | null;
  end_reason: SupportEndReason | null;
  areas: SupportArea[];
  expires_at: Date;
  granted_by: string | null;
  revoked_at: Date | null;
  idle: boolean;
  expired: boolean;
}

const toOpen = (r: Row): OpenSupportSession => ({
  id: r.id,
  grantId: r.grant_id,
  areas: r.areas,
  expiresAt: new Date(r.expires_at),
  grantedBy: r.granted_by,
  startedAt: new Date(r.started_at),
  lastSeenAt: new Date(r.last_seen_at),
});

const SESSION_COLUMNS = sql`s.id, s.grant_id, s.operator_session_id, s.started_at, s.last_seen_at,
  s.ended_at, s.end_reason, g.areas, g.expires_at, g.granted_by, g.revoked_at,
  s.last_seen_at <= now() - make_interval(mins => ${SUPPORT_IDLE_MINUTES}) as idle,
  g.expires_at <= now() as expired`;

/** Why an open row can no longer be used, or null if it can. */
function endReasonOf(
  r: Row,
  actor: Pick<SupportActor, 'operatorSessionId'>,
): SupportEndReason | null {
  if (r.revoked_at) return 'revoked';
  if (r.expired) return 'expired';
  if (r.idle) return 'idle';
  // A support session belongs to one console session; a newer sign-in starts a new one.
  if (r.operator_session_id !== actor.operatorSessionId) return 'signed_out';
  return null;
}

/**
 * Ends one open session with `reason`, audited once in both logs; a no-op (false) when it was
 * already ended (the conditional update guards against a double audit).
 */
async function close(
  tx: Tx,
  tenantId: string,
  sessionId: string,
  grantId: string,
  reason: SupportEndReason,
  actor: Pick<SupportActor, 'operatorId' | 'ip'>,
): Promise<boolean> {
  const { rows } = await tx.execute<{ id: string }>(
    sql`update support_sessions set ended_at = now(), end_reason = ${reason}
         where id = ${sessionId} and ended_at is null returning id`,
  );
  if (!rows[0]) return false;
  await audit.append(tx, tenantId, {
    action: 'support.session_ended',
    actorType: 'operator',
    actorId: actor.operatorId,
    subjectType: 'support_session',
    subjectId: sessionId,
    related: [{ type: 'support_grant', id: grantId }],
    payload: { grantId: auditId(grantId), reason: auditCode(reason) },
  });
  await operatorAudit(tx, {
    actor: 'operator',
    operatorId: actor.operatorId,
    action: 'support.session_ended',
    tenantId,
    detail: { sessionId, reason },
    ip: actor.ip,
  });
  return true;
}

/**
 * Starts (or resumes) this operator's support session on the tenant's live grant (§3 `POST
 * …/support/sessions`): `tenant_suspended`, `no_grant`, `grant_in_use` (bound to another
 * operator, D2). The first session binds the grant to the operator. An open, usable session of
 * this operator under the grant is returned as is (`created: false`); an unusable one is ended
 * first.
 */
export async function startSupportSession(
  tx: Tx,
  tenantId: string,
  actor: SupportActor,
): Promise<{ session: OpenSupportSession; created: boolean }> {
  const tenant = await tx.execute<{ status: string }>(
    sql`select status from tenants where id = ${tenantId}`,
  );
  if (!tenant.rows[0]) throw new SupportError('not_found');
  if (tenant.rows[0].status === 'suspended') throw new SupportError('tenant_suspended');
  const { rows: grants } = await tx.execute<{ id: string; operator_id: string | null }>(
    sql`select id, operator_id from support_grants
         where revoked_at is null and expires_at > now()
         order by granted_at desc limit 1
           for update`,
  );
  const grant = grants[0];
  if (!grant) throw new SupportError('no_grant');
  if (grant.operator_id && grant.operator_id !== actor.operatorId)
    throw new SupportError('grant_in_use');
  if (!grant.operator_id) {
    const bound = await tx.execute(
      sql`update support_grants set operator_id = ${actor.operatorId}, operator_name = ${actor.operatorName}
           where id = ${grant.id} and operator_id is null returning id`,
    );
    if (!bound.rows[0]) throw new SupportError('grant_in_use');
  }
  const { rows: open } = await tx.execute<Row>(
    sql`select ${SESSION_COLUMNS} from support_sessions s join support_grants g on g.id = s.grant_id
         where s.grant_id = ${grant.id} and s.operator_id = ${actor.operatorId} and s.ended_at is null`,
  );
  const existing = open[0];
  if (existing) {
    const reason = endReasonOf(existing, actor);
    if (!reason) return { session: toOpen(existing), created: false };
    await close(tx, tenantId, existing.id, existing.grant_id, reason, actor);
  }
  const { rows: inserted } = await tx.execute<{ id: string }>(
    sql`insert into support_sessions (tenant_id, grant_id, operator_id, operator_name, operator_session_id)
        values (${tenantId}, ${grant.id}, ${actor.operatorId}, ${actor.operatorName}, ${actor.operatorSessionId})
        returning id`,
  );
  const sessionId = inserted[0]!.id;
  await audit.append(tx, tenantId, {
    action: 'support.session_started',
    actorType: 'operator',
    actorId: actor.operatorId,
    subjectType: 'support_session',
    subjectId: sessionId,
    related: [{ type: 'support_grant', id: grant.id }],
    payload: { grantId: auditId(grant.id), sessionId: auditId(sessionId) },
  });
  await operatorAudit(tx, {
    actor: 'operator',
    operatorId: actor.operatorId,
    action: 'support.session_started',
    tenantId,
    detail: { grantId: grant.id },
    ip: actor.ip,
  });
  const { rows } = await tx.execute<Row>(
    sql`select ${SESSION_COLUMNS} from support_sessions s join support_grants g on g.id = s.grant_id
         where s.id = ${sessionId}`,
  );
  return { session: toOpen(rows[0]!), created: true };
}

/**
 * This operator's support session in the tenant (§3 `GET …/support/session`, and the first
 * check of every `support/*` read): the open, usable one, or why there is none. A session
 * found revoked, expired, idle or from an older console session is ended here with that
 * reason, audited once.
 */
export async function supportSessionState(
  tx: Tx,
  tenantId: string,
  actor: Omit<SupportActor, 'operatorName'>,
): Promise<SupportSessionState> {
  const { rows } = await tx.execute<Row>(
    sql`select ${SESSION_COLUMNS} from support_sessions s join support_grants g on g.id = s.grant_id
         where s.operator_id = ${actor.operatorId}
         order by (s.ended_at is null) desc, s.started_at desc, s.id desc
         limit 1`,
  );
  const r = rows[0];
  if (!r) return { open: false, reason: 'no_session' };
  if (r.ended_at) return { open: false, reason: r.end_reason ?? 'operator' };
  const reason = endReasonOf(r, actor);
  if (reason) {
    await close(tx, tenantId, r.id, r.grant_id, reason, actor);
    return { open: false, reason };
  }
  return { open: true, session: toOpen(r) };
}

/** Marks the session used (at most once a minute), so it doesn't go idle while read. */
export async function touchSupportSession(tx: Tx, sessionId: string): Promise<void> {
  await tx.execute(
    sql`update support_sessions set last_seen_at = now()
         where id = ${sessionId} and ended_at is null and last_seen_at < now() - interval '1 minute'`,
  );
}

/** Ends this operator's open sessions in the tenant (§3 `POST …/support/end`); idempotent. */
export async function endSupportSession(
  tx: Tx,
  tenantId: string,
  actor: Pick<SupportActor, 'operatorId' | 'ip'>,
  reason: SupportEndReason = 'operator',
): Promise<void> {
  const { rows } = await tx.execute<{ id: string; grant_id: string }>(
    sql`select id, grant_id from support_sessions
         where operator_id = ${actor.operatorId} and ended_at is null`,
  );
  for (const r of rows) await close(tx, tenantId, r.id, r.grant_id, reason, actor);
}

/**
 * Sign-out (§5.1): ends the operator's open support sessions in every tenant with
 * `signed_out`, in the sign-out's transaction on the operator zone. `operatorSessionId` limits
 * it to the sessions of one console session (sign-out); omitted, all of them (everywhere).
 */
export async function closeSupportSessionsOnSignOut(
  tx: Tx,
  actor: {
    operatorId: string;
    operatorSessionId?: string | undefined;
    ip?: string | null | undefined;
  },
): Promise<number> {
  const { rows } = await tx.execute<{
    tenant_id: string;
    session_id: string;
    grant_id: string;
    operator_session_id: string;
  }>(sql`select tenant_id, session_id, grant_id, operator_session_id
           from ops_open_support_sessions(${actor.operatorId})`);
  let closed = 0;
  for (const r of rows) {
    if (actor.operatorSessionId && r.operator_session_id !== actor.operatorSessionId) continue;
    await tx.execute(sql`select set_config('app.tenant_id', ${r.tenant_id}, true)`);
    if (await close(tx, r.tenant_id, r.session_id, r.grant_id, 'signed_out', actor)) closed += 1;
  }
  if (rows.length) await tx.execute(sql`select set_config('app.tenant_id', '', true)`);
  return closed;
}

/**
 * One support read (§5.3, D6): a tenant-chain entry and an operator-audit row with IDs and
 * codes only; filters and search text are never recorded.
 */
export async function auditSupportRead(
  tx: Tx,
  tenantId: string,
  actor: Pick<SupportActor, 'operatorId' | 'ip'>,
  read: {
    sessionId: string;
    area: SupportArea;
    view: SupportViewKind;
    conversationId?: string | undefined;
  },
): Promise<void> {
  await audit.append(tx, tenantId, {
    action: 'support.viewed',
    actorType: 'operator',
    actorId: actor.operatorId,
    subjectType: 'support_session',
    subjectId: read.sessionId,
    related: read.conversationId ? [{ type: 'conversation', id: read.conversationId }] : undefined,
    payload: {
      sessionId: auditId(read.sessionId),
      area: auditCode(read.area),
      view: auditCode(read.view),
      ...(read.conversationId ? { conversationId: auditId(read.conversationId) } : {}),
    },
  });
  await operatorAudit(tx, {
    actor: 'operator',
    operatorId: actor.operatorId,
    action: 'support.viewed',
    tenantId,
    detail: {
      sessionId: read.sessionId,
      area: read.area,
      view: read.view,
      conversationId: read.conversationId,
    },
    ip: actor.ip,
  });
}
