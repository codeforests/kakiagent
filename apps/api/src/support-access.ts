import {
  CreateSupportGrantBody,
  SupportAccessView,
  SupportGrant,
  SupportGrantParams,
} from '@kaki/contracts';
import { withTenant, type Tx } from '@kaki/db';
import { can, memberNames, requireReauth } from '@kaki/identity';
import { createGrant, revokeGrant, SupportError, supportView } from '@kaki/identity/support';
import type { FastifyRequest } from 'fastify';
import type { TenantSession } from './auth.js';
import { ForbiddenError } from './facts.js';
import type { App, Deps } from './server.js';

const DASHBOARD_ERRORS = {
  grant_exists: { status: 409, message: 'Support access is already granted. Revoke it first.' },
  not_active: { status: 409, message: 'This grant has already ended.' },
  not_found: { status: 404, message: 'No such grant' },
} as const;

/** `SupportError` from the dashboard routes → status and `{ error, message }` (FEAT-063 §3). */
export function supportErrorReply(
  err: unknown,
): { status: number; body: { error: string; message: string } } | null {
  if (!(err instanceof SupportError)) return null;
  if (!(err.code in DASHBOARD_ERRORS)) return null;
  const e = DASHBOARD_ERRORS[err.code as keyof typeof DASHBOARD_ERRORS];
  return { status: e.status, body: { error: err.code, message: e.message } };
}

/**
 * Support access, dashboard side (SCR-APP-052; DSH-06, UC-33 1 and 3, AUTH-03; FEAT-063 §3,
 * §5.4): the Owner sees the live grant and history, grants after re-auth, and revokes. Owner
 * only (`support.manage`, D11); the tenant comes from the session.
 */
export function registerSupportAccessRoutes(
  app: App,
  deps: Deps,
  sessionFrom: (req: FastifyRequest) => Promise<TenantSession>,
) {
  const { dashboardDb, identityDb } = deps;

  async function ownerOf(req: FastifyRequest) {
    const s = await sessionFrom(req);
    if (!can(s.role, 'support.manage')) throw new ForbiddenError('support.manage');
    return s;
  }
  const inTenant = <T>(s: TenantSession, fn: (tx: Tx) => Promise<T>) =>
    withTenant(dashboardDb, s.tenantId, fn);
  const namesIn = (t: string) => (ids: string[]) =>
    withTenant(identityDb, t, (tx) => memberNames(tx, ids));
  const view = (s: TenantSession) => inTenant(s, (tx) => supportView(tx, namesIn(s.tenantId)));
  async function grantOf(s: TenantSession, id: string): Promise<SupportGrant> {
    const v = await view(s);
    const g = [v.current, ...v.history].find((x) => x?.id === id);
    if (!g) throw new SupportError('not_found');
    return SupportGrant.parse(g);
  }

  app.get('/api/v1/support-access', async (req) => {
    const s = await ownerOf(req);
    return SupportAccessView.parse(await view(s));
  });

  app.post('/api/v1/support-access', async (req, reply) => {
    const s = await ownerOf(req);
    const body = CreateSupportGrantBody.parse(req.body);
    // AUTH-03: granting support access is a sensitive action (D1).
    requireReauth(s);
    const id = await inTenant(s, (tx) =>
      createGrant(tx, {
        tenantId: s.tenantId,
        userId: s.userId,
        hours: body.hours,
        areas: body.areas,
        note: body.note,
      }),
    );
    return reply.code(201).send(await grantOf(s, id));
  });

  app.post('/api/v1/support-access/:id/revoke', async (req) => {
    const s = await ownerOf(req);
    const parsed = SupportGrantParams.safeParse(req.params);
    if (!parsed.success) throw new SupportError('not_found');
    const grantId = parsed.data.id;
    await inTenant(s, (tx) => revokeGrant(tx, { tenantId: s.tenantId, userId: s.userId, grantId }));
    return grantOf(s, grantId);
  });
}
