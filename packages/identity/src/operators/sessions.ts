import { sql, type ZoneDb } from '@kaki/db';
import { hashToken, isTokenShaped } from '../tokens.js';
import { closeSupportSessionsOnSignOut } from '../support/sessions.js';
import { operatorAudit } from './audit.js';

/**
 * Operator sessions (AUTH-02, ADR-020; FEAT-070 §5.1, D4): 30 minutes idle, 8 hours absolute;
 * a revoked session or a disabled operator ends at once. Step-up is fresh for 10 minutes.
 */
export const OPERATOR_IDLE_MINUTES = 30;
export const STEP_UP_MINUTES = 10;
const MIN = 60_000;

export interface OperatorAuth {
  sessionId: string;
  operatorId: string;
  email: string;
  name: string;
  state: 'ok' | 'challenge' | 'enrol';
  stepUpFresh: boolean;
  expiresAt: Date;
}

interface Row extends Record<string, unknown> {
  id: string;
  operator_id: string;
  email: string;
  display_name: string;
  last_seen_at: Date;
  expires_at: Date;
  two_step_at: Date | null;
  step_up_at: Date | null;
  enrolled: boolean;
}

export async function authenticateOperator(
  opDb: ZoneDb,
  token: string | undefined,
  now: Date = new Date(),
): Promise<OperatorAuth | null> {
  if (!isTokenShaped(token)) return null;
  const idleSince = new Date(now.getTime() - OPERATOR_IDLE_MINUTES * MIN);
  const { rows } = await opDb.db.execute<Row>(
    sql`select s.id, s.operator_id, o.email, o.display_name, s.last_seen_at, s.expires_at,
               s.two_step_at, s.step_up_at, o.totp_confirmed_at is not null as enrolled
          from operator_sessions s join operators o on o.id = s.operator_id
         where s.token_hash = ${hashToken(token)} and s.revoked_at is null
           and s.expires_at > ${now} and s.last_seen_at > ${idleSince}
           and o.status = 'active'`,
  );
  const r = rows[0];
  if (!r) return null;
  if (now.getTime() - new Date(r.last_seen_at).getTime() >= MIN)
    await opDb.db.execute(
      sql`update operator_sessions set last_seen_at = ${now} where id = ${r.id}`,
    );
  const state = r.two_step_at ? 'ok' : r.enrolled ? 'challenge' : 'enrol';
  return {
    sessionId: r.id,
    operatorId: r.operator_id,
    email: r.email,
    name: r.display_name,
    state,
    stepUpFresh:
      state === 'ok' &&
      r.step_up_at !== null &&
      now.getTime() - new Date(r.step_up_at).getTime() < STEP_UP_MINUTES * MIN,
    expiresAt: new Date(r.expires_at),
  };
}

type Who = Pick<OperatorAuth, 'sessionId' | 'operatorId'>;

export async function signOutOperator(opDb: ZoneDb, who: Who, ip?: string | null): Promise<void> {
  await opDb.db.transaction(async (tx) => {
    await tx.execute(
      sql`update operator_sessions set revoked_at = now() where id = ${who.sessionId} and revoked_at is null`,
    );
    // FEAT-063 §5.1: this console session's support sessions end with it.
    await closeSupportSessionsOnSignOut(tx, {
      operatorId: who.operatorId,
      operatorSessionId: who.sessionId,
      ip,
    });
    await operatorAudit(tx, {
      actor: 'operator',
      operatorId: who.operatorId,
      action: 'operator.signed_out',
      ip,
    });
  });
}

export async function signOutOperatorEverywhere(
  opDb: ZoneDb,
  who: Who,
  ip?: string | null,
): Promise<void> {
  await opDb.db.transaction(async (tx) => {
    await tx.execute(
      sql`update operator_sessions set revoked_at = now()
           where operator_id = ${who.operatorId} and revoked_at is null`,
    );
    await closeSupportSessionsOnSignOut(tx, { operatorId: who.operatorId, ip });
    await operatorAudit(tx, {
      actor: 'operator',
      operatorId: who.operatorId,
      action: 'operator.signed_out_everywhere',
      ip,
    });
  });
}
