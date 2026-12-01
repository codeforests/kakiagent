import { schema, sql, type ZoneDb } from '@kaki/db';
import type { Email, Mailer } from '@kaki/platform';
import { createHmac, randomUUID } from 'node:crypto';
import { normaliseEmail } from '../email.js';
import { hashToken, isTokenShaped, newSessionToken } from '../tokens.js';
import { OperatorError } from './errors.js';

/**
 * Operator sign-in links (AUTH-01's rules; FEAT-070 §5.1, D3): 15 minutes, single use, only
 * for an active operator, mailed once at once. Non-enumerating: the caller answers alike.
 */
export interface OperatorLinkConfig {
  /** `OPERATOR_LINK_SECRET`. */
  secret: string;
  /** `OPERATOR_CONSOLE_URL`: the link opens `/verify` there. */
  consoleUrl: string;
}

export const OPERATOR_LINK_MINUTES = 15;
export const OPERATOR_SESSION_HOURS = 8;
const PURGE_DAYS = 30;
const MIN = 60_000;

/** HMAC under the operator secret, in its own domain (never a tenant magic link). */
export const operatorLinkToken = (secret: string, linkId: string): string =>
  createHmac('sha256', secret).update(`operator-link:${linkId}`).digest('base64url');

export const operatorLinkUrl = (cfg: OperatorLinkConfig, linkId: string) =>
  `${cfg.consoleUrl.replace(/\/$/, '')}/verify#token=${operatorLinkToken(cfg.secret, linkId)}`;

export function operatorLinkEmail(to: string, url: string): Email {
  const lead = 'Use this link to sign in to the KakiAgent operator console:';
  const tail =
    'It works once, for 15 minutes, and you will also need your authenticator code. If you didn’t ask to sign in, tell the team.';
  const safe = url.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  return {
    to,
    subject: 'Your KakiAgent operator sign-in link',
    text: [lead, '', url, '', tail].join('\n'),
    html: `<p>${lead}</p>\n<p><a href="${safe}">Sign in to the operator console</a></p>\n<p>${tail}</p>`,
  };
}

/**
 * Creates and mails a link when `email` is an active operator; does nothing otherwise.
 * A mail failure is reported to `onMailError` only, never to the caller (D3).
 */
export async function requestOperatorLink(
  opDb: ZoneDb,
  mailer: Mailer,
  cfg: OperatorLinkConfig,
  rawEmail: string,
  opts: { now?: Date; onMailError?: (err: unknown) => void } = {},
): Promise<void> {
  const now = opts.now ?? new Date();
  const email = normaliseEmail(rawEmail);
  const { rows } = await opDb.db.execute<{ id: string }>(
    sql`select id from operators where email = ${email} and status = 'active'`,
  );
  const op = rows[0];
  if (!op) return;
  const id = randomUUID();
  await opDb.db.insert(schema.operatorLinks).values({
    id,
    operatorId: op.id,
    tokenHash: hashToken(operatorLinkToken(cfg.secret, id)),
    createdAt: now,
    expiresAt: new Date(now.getTime() + OPERATOR_LINK_MINUTES * MIN),
  });
  try {
    await mailer.send(operatorLinkEmail(email, operatorLinkUrl(cfg, id)));
  } catch (err) {
    opts.onMailError?.(err);
  }
}

export interface SessionMeta {
  ip?: string | null | undefined;
  userAgent?: string | null | undefined;
}

/**
 * Uses a link once and starts a session (8 h absolute). The operator must still pass the
 * authenticator challenge, or enrol first (`state`). Purges this operator's expired links and
 * sessions that ended more than 30 days ago (D3). `link_invalid` for any bad link.
 */
export async function consumeOperatorLink(
  opDb: ZoneDb,
  token: string,
  meta: SessionMeta = {},
  now: Date = new Date(),
): Promise<{ sessionToken: string; state: 'challenge' | 'enrol'; operatorId: string }> {
  if (!isTokenShaped(token)) throw new OperatorError('link_invalid');
  return opDb.db.transaction(async (tx) => {
    const { rows } = await tx.execute<{ operator_id: string; enrolled: boolean }>(
      sql`update operator_links l set consumed_at = ${now}
            from operators o
           where l.token_hash = ${hashToken(token)} and l.consumed_at is null
             and l.expires_at > ${now} and o.id = l.operator_id and o.status = 'active'
       returning l.operator_id, o.totp_confirmed_at is not null as enrolled`,
    );
    const hit = rows[0];
    if (!hit) throw new OperatorError('link_invalid');
    const ended = new Date(now.getTime() - PURGE_DAYS * 86_400_000);
    await tx.execute(
      sql`delete from operator_links where operator_id = ${hit.operator_id} and expires_at <= ${now}`,
    );
    await tx.execute(
      sql`delete from operator_sessions where operator_id = ${hit.operator_id}
            and (revoked_at < ${ended} or expires_at < ${ended})`,
    );
    const sessionToken = newSessionToken();
    await tx.insert(schema.operatorSessions).values({
      operatorId: hit.operator_id,
      tokenHash: hashToken(sessionToken),
      createdAt: now,
      lastSeenAt: now,
      expiresAt: new Date(now.getTime() + OPERATOR_SESSION_HOURS * 60 * MIN),
      ip: meta.ip ?? null,
      userAgent: meta.userAgent ? meta.userAgent.slice(0, 256) : null,
    });
    return {
      sessionToken,
      state: hit.enrolled ? ('challenge' as const) : ('enrol' as const),
      operatorId: hit.operator_id,
    };
  });
}
