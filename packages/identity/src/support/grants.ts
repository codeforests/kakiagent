import { sql, type Tx } from '@kaki/db';
import { audit, auditCode } from '@kaki/governance';
import { SupportError } from './errors.js';

/**
 * Support access grants (DSH-06, UC-33; FEAT-063 §5.1, D1, D13), dashboard side. Every
 * function runs in the caller's `withTenant(dashboardDb, …)` transaction.
 */
export const SUPPORT_AREAS = ['conversations', 'knowledge'] as const;
export type SupportArea = (typeof SUPPORT_AREAS)[number];
export const SUPPORT_HOURS = [1, 4, 24] as const;
export type SupportHours = (typeof SUPPORT_HOURS)[number];
export type SupportEndReason = 'operator' | 'signed_out' | 'expired' | 'revoked' | 'idle';
/** A support session with no request for this long is idle (D4). */
export const SUPPORT_IDLE_MINUTES = 30;
export const SUPPORT_HISTORY = 20;

/** Names for user IDs (identity's `memberNames` through the identity zone). */
export type NameResolver = (userIds: string[]) => Promise<Map<string, string>>;

export interface SupportGrantSessionRecord {
  operatorName: string;
  startedAt: string;
  lastSeenAt: string;
  endedAt: string | null;
  endReason: SupportEndReason | null;
}

export interface SupportGrantRecord {
  id: string;
  areas: SupportArea[];
  hours: SupportHours;
  note: string | null;
  grantedAt: string;
  expiresAt: string;
  grantedBy: { id: string; name: string | null } | null;
  state: 'active' | 'expired' | 'revoked';
  revokedAt: string | null;
  revokedBy: { id: string; name: string | null } | null;
  sessions: SupportGrantSessionRecord[];
}

const lockKey = (tenantId: string) => sql`hashtext(${`support:${tenantId}`})`;
const iso = (d: Date | string) => new Date(d).toISOString();

/** Creates the tenant's one live grant (§3 `POST /support-access`); `grant_exists` while one is live. */
export async function createGrant(
  tx: Tx,
  input: {
    tenantId: string;
    userId: string;
    hours: SupportHours;
    areas: readonly SupportArea[];
    note?: string | null | undefined;
  },
): Promise<string> {
  await tx.execute(sql`select pg_advisory_xact_lock(${lockKey(input.tenantId)})`);
  const live = await tx.execute(
    sql`select id from support_grants where revoked_at is null and expires_at > now() limit 1`,
  );
  if (live.rows[0]) throw new SupportError('grant_exists');
  const areas = [...new Set(input.areas)];
  const note = input.note?.trim() ? input.note.trim() : null;
  const { rows } = await tx.execute<{ id: string }>(
    sql`insert into support_grants (tenant_id, areas, hours, note, granted_by, expires_at)
        values (${input.tenantId}, ${`{${areas.join(',')}}`}::text[], ${input.hours}, ${note},
                ${input.userId}, now() + make_interval(hours => ${input.hours}))
        returning id`,
  );
  const id = rows[0]!.id;
  // The note stays out of the chain (D1): codes and numbers only.
  await audit.append(tx, input.tenantId, {
    action: 'support.granted',
    actorType: 'user',
    actorId: input.userId,
    subjectType: 'support_grant',
    subjectId: id,
    payload: { areas: areas.map((a) => auditCode(a)), hours: input.hours },
  });
  return id;
}

/**
 * Revokes a live grant (§3 `POST /support-access/:id/revoke`): `not_active` when already
 * revoked or expired, `not_found` when absent. Open sessions stop at once (the check reads
 * the grant on every statement) and are ended by the operator side (D13).
 */
export async function revokeGrant(
  tx: Tx,
  input: { tenantId: string; userId: string; grantId: string },
): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(${lockKey(input.tenantId)})`);
  const { rows } = await tx.execute<{ id: string }>(
    sql`update support_grants set revoked_at = now(), revoked_by = ${input.userId}
         where id = ${input.grantId} and revoked_at is null and expires_at > now()
        returning id`,
  );
  if (!rows[0]) {
    const found = await tx.execute(sql`select id from support_grants where id = ${input.grantId}`);
    throw new SupportError(found.rows[0] ? 'not_active' : 'not_found');
  }
  await audit.append(tx, input.tenantId, {
    action: 'support.revoked',
    actorType: 'user',
    actorId: input.userId,
    subjectType: 'support_grant',
    subjectId: input.grantId,
  });
}

interface GrantRow extends Record<string, unknown> {
  id: string;
  areas: SupportArea[];
  hours: number;
  note: string | null;
  granted_by: string | null;
  granted_at: Date;
  expires_at: Date;
  revoked_at: Date | null;
  revoked_by: string | null;
  state: 'active' | 'expired' | 'revoked';
}

interface SessionRow extends Record<string, unknown> {
  grant_id: string;
  operator_name: string;
  started_at: Date;
  last_seen_at: Date;
  ended_at: Date | null;
  end_reason: SupportEndReason | null;
  idle_at: Date;
}

/**
 * A session as the Owner sees it (D13): an open row whose grant was revoked or expired, or
 * which went idle, shows as ended with that reason and time, as the operator side will record
 * it on its next request.
 */
function sessionView(s: SessionRow, g: GrantRow, now: Date): SupportGrantSessionRecord {
  const base = {
    operatorName: s.operator_name,
    startedAt: iso(s.started_at),
    lastSeenAt: iso(s.last_seen_at),
  };
  if (s.ended_at) return { ...base, endedAt: iso(s.ended_at), endReason: s.end_reason };
  if (g.revoked_at) return { ...base, endedAt: iso(g.revoked_at), endReason: 'revoked' };
  if (new Date(g.expires_at) <= now)
    return { ...base, endedAt: iso(g.expires_at), endReason: 'expired' };
  if (new Date(s.idle_at) <= now) return { ...base, endedAt: iso(s.idle_at), endReason: 'idle' };
  return { ...base, endedAt: null, endReason: null };
}

/** The Support access page (§3 `GET /support-access`): the live grant and the 20 latest others. */
export async function supportView(
  tx: Tx,
  names: NameResolver,
): Promise<{ current: SupportGrantRecord | null; history: SupportGrantRecord[] }> {
  const { rows: grants } = await tx.execute<GrantRow>(
    sql`(select g.*, 'active' as state from support_grants g
          where g.revoked_at is null and g.expires_at > now()
          order by g.granted_at desc limit 1)
        union all
        (select g.*, case when g.revoked_at is not null then 'revoked' else 'expired' end as state
           from support_grants g
          where g.revoked_at is not null or g.expires_at <= now()
          order by g.granted_at desc, g.id desc limit ${SUPPORT_HISTORY})`,
  );
  const ids = grants.map((g) => g.id);
  const { rows: sessions } = ids.length
    ? await tx.execute<SessionRow>(
        sql`select grant_id, operator_name, started_at, last_seen_at, ended_at, end_reason,
                   last_seen_at + make_interval(mins => ${SUPPORT_IDLE_MINUTES}) as idle_at
              from support_sessions
             where grant_id = any(${`{${ids.join(',')}}`}::uuid[])
             order by started_at, id`,
      )
    : { rows: [] as SessionRow[] };
  const people = [
    ...new Set(grants.flatMap((g) => [g.granted_by, g.revoked_by]).filter((x): x is string => !!x)),
  ];
  const named = people.length ? await names(people) : new Map<string, string>();
  const person = (id: string | null) => (id ? { id, name: named.get(id) ?? null } : null);
  const now = new Date(
    ((await tx.execute<{ now: Date }>(sql`select now() as now`)).rows[0] as { now: Date }).now,
  );
  const records = grants.map((g): SupportGrantRecord => ({
    id: g.id,
    areas: g.areas,
    hours: g.hours as SupportHours,
    note: g.note,
    grantedAt: iso(g.granted_at),
    expiresAt: iso(g.expires_at),
    grantedBy: person(g.granted_by),
    state: g.state,
    revokedAt: g.revoked_at ? iso(g.revoked_at) : null,
    revokedBy: person(g.revoked_by),
    sessions: sessions.filter((s) => s.grant_id === g.id).map((s) => sessionView(s, g, now)),
  }));
  const current = records.find((r) => r.state === 'active') ?? null;
  return { current, history: records.filter((r) => r !== current) };
}

/** The banner (§3 `GET /me` `supportAccess`): the live grant and whether a session is in use. */
export async function liveGrant(
  tx: Tx,
): Promise<{ areas: SupportArea[]; expiresAt: string; inUse: boolean } | null> {
  const { rows } = await tx.execute<{ areas: SupportArea[]; expires_at: Date; in_use: boolean }>(
    sql`select g.areas, g.expires_at,
               exists (select 1 from support_sessions s
                        where s.grant_id = g.id and s.ended_at is null
                          and s.last_seen_at > now() - make_interval(mins => ${SUPPORT_IDLE_MINUTES})) as in_use
          from support_grants g
         where g.revoked_at is null and g.expires_at > now()
         order by g.granted_at desc limit 1`,
  );
  const r = rows[0];
  return r ? { areas: r.areas, expiresAt: iso(r.expires_at), inUse: r.in_use } : null;
}
