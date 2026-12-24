import {
  AuthOptions,
  CreateWorkspaceBody,
  CreateWorkspaceResponse,
  MagicLinkRequest,
  MagicLinkResponse,
  MagicLinkVerifyBody,
  MagicLinkVerifyResponse,
  Me,
  type SessionEndedEvent,
} from '@kaki/contracts';
import { approvalLinkKey, readApprovalLink } from '@kaki/approvals';
import { eq, schema, withTenant } from '@kaki/db';
import {
  authenticate,
  can,
  canApprove,
  consumeMagicLink,
  createWorkspace,
  currentTerms,
  incomingTransfer,
  memberContacts,
  OAUTH_COOKIE,
  OAUTH_COOKIE_TTL_S,
  requestMagicLink,
  revokeAllSessions,
  revokeSession,
  sendMagicLink,
  SESSION_COOKIE,
  signInWithGoogle,
  InvitationError,
  TERMS_DOCUMENTS,
  MfaChallengeError,
  MfaEnrolmentError,
  type AuthContext,
  type MagicLinkConfig,
  type Role,
} from '@kaki/identity';
import { liveGrant } from '@kaki/identity/support';
import { channels, type Publisher } from '@kaki/platform';
import { pendingDowngrade, planState } from '@kaki/tenancy';
import { createHash } from 'node:crypto';
import type { FastifyBaseLogger, FastifyReply, FastifyRequest } from 'fastify';
import type { App, Deps } from './server.js';

/** No session (401): `expired` when a cookie was sent but its session is gone (AUTH-02). */
export class UnauthenticatedError extends Error {
  constructor(readonly expired: boolean) {
    super(expired ? 'session expired' : 'no session');
  }
}
/** Signed in, but no active workspace (403 `no_workspace`, FEAT-005 §3.6). */
export class NoWorkspaceError extends Error {}
/** The active tenant is suspended by an operator (403 `tenant_suspended`, FEAT-070 §5.5). */
export class TenantSuspendedError extends Error {}
/**
 * The active tenant is scheduled for deletion (403 `tenant_deleting`, FEAT-010 §3, §5.4): every
 * tenant route but the deletion and export routes (`allowDeleting`).
 */
export class TenantDeletingError extends Error {}
/** Too many sign-in links (429, AUTH-01). */
export class RateLimitedError extends Error {}
/** A dependency the request can't do without is down (503). */
export class UnavailableError extends Error {}

/** A session on a tenant route: the tenant and role are present. */
export interface TenantSession {
  sessionId: string;
  userId: string;
  tenantId: string;
  role: Role;
  /** The Owner's grant to decide approvals (D3; FEAT-007). */
  approvalRights: boolean;
  /** For `requireReauth` (AUTH-03; FEAT-006 §5.3). */
  reauthFresh: boolean;
  mfaEnrolled: boolean;
  /** Scheduled for deletion (FEAT-010): only `allowDeleting` routes see a session with it set. */
  deleting: boolean;
}

/** FEAT-010 §5.4: only the deletion and export routes pass `allowDeleting`. */
export interface SessionOpts {
  allowDeleting?: boolean;
}
export type SessionFrom = (req: FastifyRequest, opts?: SessionOpts) => Promise<TenantSession>;

/** Which pending two-step states a route accepts (FEAT-006 §3); none by default. */
export interface AuthOpts {
  allow?: readonly ('challenge' | 'enrol')[];
}
export type AuthFrom = (req: FastifyRequest, opts?: AuthOpts) => Promise<AuthContext>;
export type MeOf = (a: AuthContext) => Promise<Me>;

export const LINK_WINDOW_MS = 15 * 60_000;
export const LINKS_PER_EMAIL = 5;
const LINKS_PER_IP = 20;
const SESSION_MAX_AGE_S = 30 * 24 * 3600;

/** Tells the realtime role to close each session's sockets (FEAT-008 §5.3), after commit. */
export async function publishSessionsEnded(
  publisher: Publisher,
  log: FastifyBaseLogger,
  sessionIds: readonly string[],
) {
  const event: SessionEndedEvent = { type: 'session_ended' };
  await Promise.all(
    sessionIds.map((id) =>
      publisher
        .publish(channels.session(id), event)
        .catch((err: unknown) => log.warn({ err }, 'session_ended publish failed')),
    ),
  );
}

export const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

/** Where the Google callback sends each `next` (FEAT-005 §3.3, FEAT-006 §3). */
const GOOGLE_NEXT = {
  mfa: '/two-step',
  'mfa-enrol': '/two-step/setup',
  app: '/',
  'create-workspace': '/welcome',
} as const;

/** Back to the approval link's landing (FEAT-056 §3), after two-step when it is owed. */
const APPROVE_NEXT = {
  mfa: '/two-step?next=%2Fapprove',
  'mfa-enrol': '/two-step/setup?next=%2Fapprove',
  app: '/approve',
  'create-workspace': '/approve',
} as const;

/** The `next` values the Google start accepts: the invitation page or the approval landing. */
const OAUTH_NEXT_COOKIE = 'kaki_oauth_next';

/**
 * Sign-in, sessions and workspaces (FEAT-005 design §3), plus the session readers every
 * dashboard route uses. The session is re-validated against Postgres on every request
 * (ADR-020, D5), so sign-out, expiry and deactivation apply at once.
 */
export function registerAuth(app: App, deps: Deps) {
  const { config, identityDb, dashboardDb, mailer, rateLimiter, google, publisher } = deps;
  const clock = deps.now ?? (() => new Date());
  const appOrigin = new URL(config.PUBLIC_APP_URL).origin;
  const secure = config.COOKIE_SECURE === 'true';
  const approvalKey = approvalLinkKey(config.MAGIC_LINK_SECRET);
  const links: MagicLinkConfig = {
    secret: config.MAGIC_LINK_SECRET,
    appUrl: config.PUBLIC_APP_URL,
  };

  const setSession = (reply: FastifyReply, token: string) =>
    reply.setCookie(SESSION_COOKIE, token, {
      path: '/',
      httpOnly: true,
      sameSite: 'lax',
      secure,
      maxAge: SESSION_MAX_AGE_S,
    });

  // CSRF, second layer after SameSite=Lax (D7): a browser always sends Origin on a
  // cross-origin POST, so a foreign one is refused before any handler runs.
  app.addHook('onRequest', async (req, reply) => {
    if (!req.url.startsWith('/api/')) return;
    if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return;
    const origin = req.headers.origin;
    if (origin !== undefined && origin !== appOrigin)
      return reply.code(403).send({ error: 'forbidden', message: 'Not allowed' });
  });

  /**
   * The signed-in session. A session that still owes the code challenge or enrolment
   * (FEAT-006 §5.2) is refused unless the route allows that state, so every existing
   * route is closed to it without changing.
   */
  async function authFrom(req: FastifyRequest, opts: AuthOpts = {}): Promise<AuthContext> {
    const r = await authenticate(identityDb, req.cookies[SESSION_COOKIE]);
    if (!r.ok) throw new UnauthenticatedError(r.reason !== 'missing');
    const { mfa } = r.auth;
    if (mfa !== 'ok' && !opts.allow?.includes(mfa))
      throw mfa === 'challenge' ? new MfaChallengeError() : new MfaEnrolmentError();
    return r.auth;
  }

  async function sessionFrom(req: FastifyRequest, opts: SessionOpts = {}): Promise<TenantSession> {
    const a = await authFrom(req);
    if (!a.tenantId || !a.role) throw new NoWorkspaceError();
    // Tenant routes close while suspended; authFrom routes (/me, account, workspaces,
    // sign-out) stay open so a member can sign out or switch workspace (FEAT-070 §5.5).
    if (a.tenantStatus === 'suspended') throw new TenantSuspendedError();
    // And while scheduled for deletion, except the routes that allow it (FEAT-010 §5.4).
    const deleting = a.tenantStatus === 'deleting';
    if (deleting && !opts.allowDeleting) throw new TenantDeletingError();
    return {
      sessionId: a.sessionId,
      userId: a.userId,
      tenantId: a.tenantId,
      role: a.role,
      approvalRights: a.approvalRights,
      reauthFresh: a.reauthFresh,
      mfaEnrolled: a.mfaEnrolled,
      deleting,
    };
  }

  // The versions in effect now (FEAT-073 AC-1), read from the published versions.
  app.get('/api/v1/auth/options', async () => {
    const current = await identityDb.db.transaction((tx) => currentTerms(tx, clock()));
    return AuthOptions.parse({
      google: google !== null,
      terms: TERMS_DOCUMENTS.map((document) => ({ document, ...current[document] })),
    });
  });

  app.post('/api/v1/auth/magic-link', async (req, reply) => {
    const { email, invitation, approvalLink } = MagicLinkRequest.parse(req.body);
    // The landing sends its approval link's token (FEAT-056 D1); only a signed one rides along,
    // and never with an invitation. Expiry is ignored: the landing already refused an expired one.
    if (approvalLink !== undefined) {
      const read = readApprovalLink(approvalKey, approvalLink, new Date());
      if (invitation !== undefined || (!read.ok && read.error === 'link_invalid'))
        return reply
          .code(400)
          .send({ error: 'link_invalid', message: "This approval link isn't valid." });
    }
    // Counted per request, so the answer is the same for registered and unknown addresses.
    let allowed: boolean;
    try {
      const [byEmail, byIp] = await Promise.all([
        rateLimiter.hit(`rl:ml:e:${sha256(email)}`, LINKS_PER_EMAIL, LINK_WINDOW_MS),
        rateLimiter.hit(`rl:ml:ip:${req.ip}`, LINKS_PER_IP, LINK_WINDOW_MS),
      ]);
      allowed = byEmail.allowed && byIp.allowed;
    } catch (err) {
      req.log.error({ err }, 'rate limiter unavailable');
      throw new UnavailableError('rate limiter');
    }
    if (!allowed) throw new RateLimitedError();
    let link: { id: string };
    try {
      link = await requestMagicLink(identityDb, links, email, undefined, invitation, approvalLink);
    } catch (err) {
      // The page sends only the invited address, so this is a bug or tampering: 400 (§3).
      if (err instanceof InvitationError)
        return reply
          .code(400)
          .send({ error: err.code, message: 'Use the address this invitation was sent to.' });
      throw err;
    }
    const sent = await sendMagicLink(identityDb, mailer, links, link.id);
    if (!sent) req.log.warn({ linkId: link.id }, 'magic link send failed; queued for retry');
    return reply.code(202).send(MagicLinkResponse.parse({ delayed: !sent }));
  });

  app.post('/api/v1/auth/magic-link/verify', async (req, reply) => {
    const { token } = MagicLinkVerifyBody.parse(req.body);
    // A re-auth link counts only in the browser of the session that asked for it (FEAT-006).
    const current = await authenticate(identityDb, req.cookies[SESSION_COOKIE]);
    const result = await consumeMagicLink(
      identityDb,
      token,
      current.ok ? current.auth.sessionId : null,
      req.headers['user-agent'],
    );
    if (result.next === 'reauthed') return MagicLinkVerifyResponse.parse({ next: result.next });
    setSession(reply, result.token);
    return MagicLinkVerifyResponse.parse({
      next: result.next,
      ...(result.approvalLink ? { approvalLink: result.approvalLink } : {}),
    });
  });

  app.get('/api/v1/auth/google/start', async (req, reply) => {
    if (!google) return reply.code(404).send({ error: 'not_found', message: 'Not found' });
    const { url, cookie } = await google.start();
    const oauthCookie = {
      path: '/api/v1/auth/google',
      httpOnly: true,
      sameSite: 'lax',
      secure,
      maxAge: OAUTH_COOKIE_TTL_S,
    } as const;
    // `next` is allow-listed: `invite` (FEAT-007 D4) and `approve` (FEAT-056 §3); anything
    // else is ignored.
    const next = (req.query as { next?: unknown }).next;
    if (next === 'invite' || next === 'approve')
      reply.setCookie(OAUTH_NEXT_COOKIE, next, oauthCookie);
    else reply.clearCookie(OAUTH_NEXT_COOKIE, { path: '/api/v1/auth/google' });
    return reply.setCookie(OAUTH_COOKIE, cookie, oauthCookie).redirect(url, 302);
  });

  app.get('/api/v1/auth/google/callback', async (req, reply) => {
    if (!google) return reply.code(404).send({ error: 'not_found', message: 'Not found' });
    reply.clearCookie(OAUTH_COOKIE, { path: '/api/v1/auth/google' });
    const back = req.cookies[OAUTH_NEXT_COOKIE];
    const toInvite = back === 'invite';
    const toApprove = back === 'approve';
    if (toInvite || toApprove)
      reply.clearCookie(OAUTH_NEXT_COOKIE, { path: '/api/v1/auth/google' });
    try {
      const who = await google.finish(new URL(req.url, appOrigin), req.cookies[OAUTH_COOKIE]);
      const signedIn = await signInWithGoogle(identityDb, who, req.headers['user-agent']);
      setSession(reply, signedIn.token);
      // Back to the invitation, which joins (FEAT-007 D4); two-step comes first if owed.
      const invite = toInvite && (signedIn.next === 'app' || signedIn.next === 'create-workspace');
      if (toApprove) return reply.redirect(APPROVE_NEXT[signedIn.next], 302);
      return reply.redirect(invite ? '/invite' : GOOGLE_NEXT[signedIn.next], 302);
    } catch (err) {
      req.log.warn({ err }, 'google sign-in refused');
      return reply.redirect('/sign-in?error=google', 302);
    }
  });

  app.post('/api/v1/auth/sign-out', async (req, reply) => {
    const r = await authenticate(identityDb, req.cookies[SESSION_COOKIE]);
    if (r.ok) {
      await revokeSession(identityDb, r.auth.sessionId);
      await publishSessionsEnded(publisher, req.log, [r.auth.sessionId]);
    }
    return reply.clearCookie(SESSION_COOKIE, { path: '/' }).code(204).send();
  });

  app.post('/api/v1/auth/sign-out-everywhere', async (req, reply) => {
    const a = await authFrom(req, { allow: ['challenge', 'enrol'] });
    const revoked = await revokeAllSessions(identityDb, a.userId);
    await publishSessionsEnded(publisher, req.log, revoked);
    return reply.clearCookie(SESSION_COOKIE, { path: '/' }).code(204).send();
  });

  /** The plan and its trial state for `Me.tenant.plan` (FEAT-067 §3, AC-5). */
  function planStateOf(row: typeof schema.tenants.$inferSelect) {
    const st = planState(row, new Date());
    return { tier: row.plan, state: st.state, trialEndsAt: st.trialEndsAt?.toISOString() ?? null };
  }

  /** `Me` for an authenticated session; also the answer to accept and switch (FEAT-007 §3). */
  async function meOf(a: AuthContext): Promise<Me> {
    let tenant = null;
    let supportAccess = null;
    let incoming = null;
    if (a.tenantId) {
      const tenantId = a.tenantId;
      const [row, live, transfer, pending] = await withTenant(
        dashboardDb,
        tenantId,
        async (tx) =>
          [
            (await tx.select().from(schema.tenants).where(eq(schema.tenants.id, tenantId)))[0],
            // FEAT-063 §3: the support banner for every member (D7).
            await liveGrant(tx),
            // FEAT-010 §3: the Home notice for a pending transfer to this member.
            await incomingTransfer(tx, tenantId, a.userId),
            // FEAT-067 §3: banner 2 on every page.
            await pendingDowngrade(tx),
          ] as const,
      );
      if (row) {
        // FEAT-010 §3: `deleting` while scheduled (suspended wins: they can't both start).
        const deleting = row.status === 'active' && row.deleteAfter !== null;
        tenant = {
          id: row.id,
          name: row.name,
          status: deleting ? ('deleting' as const) : row.status,
          deletion:
            deleting && row.deletionRequestedAt && row.deleteAfter
              ? {
                  requestedAt: row.deletionRequestedAt.toISOString(),
                  deleteAfter: row.deleteAfter.toISOString(),
                }
              : null,
          plan: {
            ...planStateOf(row),
            pending: pending ? { to: pending.to, effectiveAt: pending.effectiveAt } : null,
          },
        };
        supportAccess = live;
        if (transfer) {
          const names = await withTenant(identityDb, tenantId, (tx) =>
            memberContacts(tx, [transfer.fromUser]),
          );
          incoming = {
            id: transfer.id,
            fromName: names.get(transfer.fromUser)?.name ?? null,
            expiresAt: transfer.expiresAt,
          };
        }
      }
    }
    return Me.parse({
      user: { id: a.userId, email: a.email, displayName: a.displayName },
      role: tenant ? a.role : null,
      tenant,
      canApprove:
        tenant && a.role ? canApprove({ role: a.role, approvalRights: a.approvalRights }) : false,
      canReassign: tenant && a.role ? can(a.role, 'inbox.reassign') : false,
      supportAccess,
      incomingTransfer: incoming,
    });
  }

  app.get('/api/v1/me', async (req) => meOf(await authFrom(req)));

  app.post('/api/v1/workspaces', async (req, reply) => {
    const a = await authFrom(req);
    const body = CreateWorkspaceBody.parse(req.body);
    const tenant = await createWorkspace(identityDb, a, body, clock());
    return reply.code(201).send(CreateWorkspaceResponse.parse({ tenant }));
  });

  return { authFrom, sessionFrom, meOf };
}
