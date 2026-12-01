import {
  OPS_BASE,
  OPS_COOKIE,
  OperatorMe,
  OpsAuditPage,
  OpsAuditQuery,
  OpsChallengeResult,
  OpsCodeBody,
  OpsEnrolStart,
  OpsLinkBody,
  OpsOperatorList,
  OpsPlanBody,
  OpsRecoveryCodes,
  OpsSecondFactorBody,
  OpsStepUpResult,
  OpsSuspendBody,
  OpsTenantDetail,
  OpsTenantPage,
  OpsTenantParams,
  OpsTenantQuery,
  OpsUnsuspendBody,
  OpsVerifyBody,
  OpsVerifyResult,
  TenantSuspendedEvent,
  type OpsErrorCode,
} from '@kaki/contracts';
import {
  authenticateOperator,
  confirmOperatorEnrolment,
  consumeOperatorLink,
  listOperatorAudit,
  listOperators,
  OPERATOR_SESSION_HOURS,
  operatorAudit,
  OperatorError,
  operatorStepUp,
  passOperatorChallenge,
  regenerateOperatorRecoveryCodes,
  requestOperatorLink,
  requireOperatorStepUp,
  signOutOperator,
  signOutOperatorEverywhere,
  startOperatorEnrolment,
  type OperatorAuth,
  type OperatorTwoStepDeps,
} from '@kaki/identity/operators';
import { channels } from '@kaki/platform';
import { localSealer } from '@kaki/platform/secrets';
import {
  AlreadySuspendedError,
  changePlan,
  listTenants,
  NotSuspendedError,
  SamePlanError,
  suspendTenant,
  tenantDetail,
  TenantNotFoundError,
  unsuspendTenant,
} from '@kaki/tenancy/admin';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { ZodError } from 'zod';
import { LINK_WINDOW_MS, LINKS_PER_EMAIL, sha256 } from './auth.js';
import type { App, Deps } from './server.js';

const LINKS_PER_IP = 20;

/** An operator API error (§3): `{ error, message }` plus the extras the code carries. */
export class OpsHttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: OpsErrorCode,
    readonly extra: Record<string, unknown> = {},
  ) {
    super(code);
  }
}

/** Status and message per code (§3). */
export const OPS_ERRORS: Record<OpsErrorCode, { status: number; message: string }> = {
  bad_request: { status: 400, message: 'Invalid request' },
  rate_limited: { status: 429, message: 'Too many sign-in links. Try again in a few minutes.' },
  link_invalid: {
    status: 400,
    message: 'This sign-in link has expired or was already used. Ask for a new one.',
  },
  unauthenticated: { status: 401, message: 'Sign in to continue' },
  expired: { status: 401, message: 'Your session has ended. Sign in again.' },
  two_step_required: { status: 403, message: 'Enter your authenticator code first.' },
  step_up_required: { status: 403, message: 'Confirm with a fresh authenticator code.' },
  wrong_state: { status: 409, message: 'This step does not apply to your session.' },
  code_invalid: { status: 400, message: "That code didn't work. Check it and try again." },
  locked: { status: 423, message: 'Too many wrong codes. Try again later.' },
  not_found: { status: 404, message: 'Not found' },
  same_plan: { status: 409, message: 'The tenant is already on this plan.' },
  already_suspended: { status: 409, message: 'The tenant is already suspended.' },
  not_suspended: { status: 409, message: 'The tenant is not suspended.' },
};

type OpState = OperatorAuth['state'];

/**
 * The operator API (DSH-06, AUTH-03; FEAT-070 §3, §5.4) under `/ops/v1`, in its own Fastify
 * scope with its own error handler. Only the `kaki_ops` cookie (Path=/ops/v1, SameSite=Strict)
 * is read here; the tenant session cookie never is, and `/api/v1` never reads `kaki_ops`.
 * No CORS: the console is served same-origin with `/ops/v1` (D1).
 */
export async function registerOperatorRoutes(app: App, deps: Deps) {
  const { config, operatorDb, mailer, rateLimiter, publisher } = deps;
  const secure = config.COOKIE_SECURE === 'true';
  const consoleOrigin = new URL(config.OPERATOR_CONSOLE_URL).origin;
  const links = { secret: config.OPERATOR_LINK_SECRET, consoleUrl: config.OPERATOR_CONSOLE_URL };
  const twoStep: OperatorTwoStepDeps = {
    opDb: operatorDb,
    sealer: localSealer(Buffer.from(config.MFA_SECRET_KEY, 'base64url')),
    issuer: `${config.APP_NAME} operators`,
  };

  await app.register(
    async (ops) => {
      ops.setErrorHandler((err, req, reply) => {
        const send = (code: OpsErrorCode, extra: Record<string, unknown> = {}) =>
          reply
            .code(OPS_ERRORS[code].status)
            .send({ error: code, message: OPS_ERRORS[code].message, ...extra });
        if (err instanceof OpsHttpError) {
          if (err.code === 'expired') clearSession(reply);
          return send(err.code, err.extra);
        }
        if (err instanceof ZodError) return send('bad_request');
        if (err instanceof OperatorError) {
          if (err.code === 'code_invalid')
            return send('code_invalid', { attemptsLeft: err.extra.attemptsLeft });
          if (err.code === 'locked')
            return send('locked', { until: err.extra.until?.toISOString() });
          if (
            err.code === 'link_invalid' ||
            err.code === 'step_up_required' ||
            err.code === 'not_found'
          )
            return send(err.code);
          return send('wrong_state');
        }
        if (err instanceof TenantNotFoundError) return send('not_found');
        if (err instanceof SamePlanError) return send('same_plan');
        if (err instanceof AlreadySuspendedError) return send('already_suspended');
        if (err instanceof NotSuspendedError) return send('not_suspended');
        const status = (err as { statusCode?: number }).statusCode;
        if (status && status >= 400 && status < 500) return send('bad_request');
        req.log.error({ err }, 'operator request failed');
        return reply.code(500).send({ error: 'internal', message: 'Something went wrong' });
      });

      // CSRF, second layer after SameSite=Strict: a foreign Origin never reaches a handler.
      ops.addHook('onRequest', async (req, reply) => {
        if (req.method === 'GET' || req.method === 'HEAD') return;
        const origin = req.headers.origin;
        if (origin !== undefined && origin !== consoleOrigin)
          return reply.code(403).send({ error: 'forbidden', message: 'Not allowed' });
      });

      const ipOf = (req: FastifyRequest) => req.ip;
      function clearSession(reply: FastifyReply) {
        reply.clearCookie(OPS_COOKIE, { path: OPS_BASE });
      }

      /**
       * The operator session: 401 without one, then 403 `two_step_required` unless the route
       * allows the pending state (`allow`, default `ok` only).
       */
      async function opFrom(
        req: FastifyRequest,
        opts: { allow?: readonly OpState[] } = {},
      ): Promise<OperatorAuth> {
        const token = req.cookies[OPS_COOKIE];
        if (!token) throw new OpsHttpError(401, 'unauthenticated');
        const op = await authenticateOperator(operatorDb, token);
        if (!op) throw new OpsHttpError(401, 'expired');
        const allow = opts.allow ?? ['ok'];
        if (!allow.includes(op.state))
          throw new OpsHttpError(403, op.state === 'ok' ? 'wrong_state' : 'two_step_required');
        return op;
      }

      /** Step-up (D4): a code in the last 10 minutes, else 403 `step_up_required`. */
      function requireStepUp(op: OperatorAuth) {
        requireOperatorStepUp(op);
      }

      // ---- Auth ------------------------------------------------------------------------
      ops.post('/auth/link', async (req, reply) => {
        const { email } = OpsLinkBody.parse(req.body);
        const [byEmail, byIp] = await Promise.all([
          rateLimiter.hit(
            `rl:ops:e:${sha256(email.trim().toLowerCase())}`,
            LINKS_PER_EMAIL,
            LINK_WINDOW_MS,
          ),
          rateLimiter.hit(`rl:ops:ip:${ipOf(req)}`, LINKS_PER_IP, LINK_WINDOW_MS),
        ]);
        if (!byEmail.allowed || !byIp.allowed) throw new OpsHttpError(429, 'rate_limited');
        await requestOperatorLink(operatorDb, mailer, links, email, {
          onMailError: (err) => req.log.warn({ err }, 'operator link send failed'),
        });
        // The same answer for any address (non-enumerating, AUTH-01's rules).
        return reply.code(202).send({});
      });

      ops.post('/auth/verify', async (req, reply) => {
        const { token } = OpsVerifyBody.parse(req.body);
        const r = await consumeOperatorLink(operatorDb, token, {
          ip: ipOf(req),
          userAgent: req.headers['user-agent'],
        });
        reply.setCookie(OPS_COOKIE, r.sessionToken, {
          path: OPS_BASE,
          httpOnly: true,
          sameSite: 'strict',
          secure,
          maxAge: OPERATOR_SESSION_HOURS * 3600,
        });
        return OpsVerifyResult.parse({ state: r.state });
      });

      ops.get('/me', async (req) => {
        const op = await opFrom(req, { allow: ['ok', 'challenge', 'enrol'] });
        return OperatorMe.parse({
          operator: { id: op.operatorId, email: op.email, name: op.name },
          state: op.state,
          stepUpFresh: op.stepUpFresh,
          expiresAt: op.expiresAt.toISOString(),
        });
      });

      ops.post('/auth/enrol/start', async (req) => {
        const op = await opFrom(req, { allow: ['enrol'] });
        return OpsEnrolStart.parse(await startOperatorEnrolment(twoStep, op));
      });

      ops.post('/auth/enrol/confirm', async (req) => {
        const op = await opFrom(req, { allow: ['enrol'] });
        const { code } = OpsCodeBody.parse(req.body);
        const recoveryCodes = await confirmOperatorEnrolment(twoStep, op, code, ipOf(req));
        return OpsRecoveryCodes.parse({ recoveryCodes });
      });

      ops.post('/auth/challenge', async (req) => {
        const op = await opFrom(req, { allow: ['challenge'] });
        const input = OpsSecondFactorBody.parse(req.body);
        const r = await passOperatorChallenge(twoStep, op, input, ipOf(req));
        return OpsChallengeResult.parse({ state: 'ok', ...r });
      });

      ops.post('/auth/step-up', async (req) => {
        const op = await opFrom(req);
        const input = OpsSecondFactorBody.parse(req.body);
        const r = await operatorStepUp(twoStep, op, input, ipOf(req));
        return OpsStepUpResult.parse({ stepUpUntil: r.stepUpUntil.toISOString() });
      });

      ops.post('/auth/recovery-codes', async (req) => {
        const op = await opFrom(req);
        requireStepUp(op);
        const recoveryCodes = await regenerateOperatorRecoveryCodes(twoStep, op, ipOf(req));
        return OpsRecoveryCodes.parse({ recoveryCodes });
      });

      ops.post('/auth/sign-out', async (req, reply) => {
        const op = await opFrom(req, { allow: ['ok', 'challenge', 'enrol'] });
        await signOutOperator(operatorDb, op, ipOf(req));
        clearSession(reply);
        return reply.code(204).send();
      });

      ops.post('/auth/sign-out-everywhere', async (req, reply) => {
        const op = await opFrom(req);
        await signOutOperatorEverywhere(operatorDb, op, ipOf(req));
        clearSession(reply);
        return reply.code(204).send();
      });

      // ---- Tenants ---------------------------------------------------------------------
      ops.get('/tenants', async (req) => {
        await opFrom(req);
        const q = OpsTenantQuery.parse(req.query);
        return OpsTenantPage.parse(await listTenants(operatorDb, q));
      });

      ops.get('/tenants/:id', async (req) => {
        const op = await opFrom(req);
        const { id } = OpsTenantParams.parse(req.params);
        const detail = await tenantDetail(operatorDb, id);
        // Opening a tenant is recorded (D9); list views are not.
        await operatorAudit(operatorDb.db, {
          actor: 'operator',
          operatorId: op.operatorId,
          action: 'tenant.viewed',
          tenantId: id,
          ip: ipOf(req),
        });
        return OpsTenantDetail.parse(detail);
      });

      ops.put('/tenants/:id/plan', async (req) => {
        const op = await opFrom(req);
        const { id } = OpsTenantParams.parse(req.params);
        const { plan } = OpsPlanBody.parse(req.body);
        requireStepUp(op);
        const detail = await changePlan(operatorDb, id, plan, {
          operatorId: op.operatorId,
          ip: ipOf(req),
        });
        return OpsTenantDetail.parse(detail);
      });

      ops.post('/tenants/:id/suspend', async (req) => {
        const op = await opFrom(req);
        const { id } = OpsTenantParams.parse(req.params);
        const body = OpsSuspendBody.parse(req.body);
        requireStepUp(op);
        const detail = await suspendTenant(operatorDb, id, body, {
          operatorId: op.operatorId,
          ip: ipOf(req),
        });
        // After the commit: realtime closes the tenant's sockets with 4403 (§5.5). A lost
        // publish only delays that; every tenant request is refused from now on anyway.
        const event: TenantSuspendedEvent = { type: 'tenant_suspended' };
        await publisher
          .publish(channels.inbox(id), event)
          .catch((err: unknown) => req.log.warn({ err }, 'tenant_suspended publish failed'));
        return OpsTenantDetail.parse(detail);
      });

      ops.post('/tenants/:id/unsuspend', async (req) => {
        const op = await opFrom(req);
        const { id } = OpsTenantParams.parse(req.params);
        const body = OpsUnsuspendBody.parse(req.body ?? {});
        requireStepUp(op);
        const detail = await unsuspendTenant(operatorDb, id, body, {
          operatorId: op.operatorId,
          ip: ipOf(req),
        });
        return OpsTenantDetail.parse(detail);
      });

      // ---- Operator audit --------------------------------------------------------------
      ops.get('/audit', async (req) => {
        await opFrom(req);
        const q = OpsAuditQuery.parse(req.query);
        const page = await listOperatorAudit(operatorDb, q);
        return OpsAuditPage.parse({
          items: page.items.map((e) => ({ ...e, at: e.at.toISOString() })),
          nextCursor: page.nextCursor,
        });
      });

      ops.get('/operators', async (req) => {
        await opFrom(req);
        return OpsOperatorList.parse(await listOperators(operatorDb));
      });
    },
    { prefix: OPS_BASE },
  );
}
