import {
  AcceptTransferResponse,
  IncomingTransfer,
  OwnershipTransfer,
  OwnershipView,
  RequestTransferBody,
  TenantDeletion,
  TransferParams,
  type MemberEvent,
  type OwnershipErrorCode,
} from '@kaki/contracts';
import { eq, schema, withMember, withTenant, type Tx } from '@kaki/db';
import {
  acceptTransfer,
  can,
  cancelTransfer,
  declineTransfer,
  incomingTransfer,
  memberContacts,
  OwnershipError,
  ownershipState,
  requestTransfer,
  requireReauth,
  transferFor,
  type TransferRecord,
} from '@kaki/identity';
import { channels } from '@kaki/platform';
import { DeletionError, deletionOf, type DeletionRecord } from '@kaki/tenancy/deletion';
import type { FastifyBaseLogger, FastifyRequest } from 'fastify';
import type { SessionFrom, TenantSession } from './auth.js';
import { ForbiddenError } from './facts.js';
import type { App, Deps } from './server.js';

const MESSAGES: Record<OwnershipErrorCode, { status: number; message: string }> = {
  not_admin: { status: 400, message: 'Choose an active Admin of this business.' },
  transfer_pending: { status: 409, message: 'A transfer is already waiting for an answer.' },
  not_pending: { status: 409, message: 'This transfer is no longer waiting for an answer.' },
  transfer_expired: { status: 409, message: 'This transfer has expired.' },
  owner_changed: { status: 409, message: 'The person who sent this is no longer the Owner.' },
  tenant_deleting: { status: 409, message: 'This business is scheduled for deletion.' },
  name_mismatch: { status: 400, message: "The name doesn't match this business's name." },
  already_scheduled: { status: 409, message: 'This business is already scheduled for deletion.' },
  not_scheduled: { status: 409, message: 'This business is not scheduled for deletion.' },
  purge_started: { status: 409, message: 'The deletion has started and can no longer be undone.' },
  tenant_suspended: { status: 409, message: 'This workspace is suspended.' },
};

/**
 * `OwnershipError` and `DeletionError` → status and `{ error, message }` (FEAT-010 §3). An
 * accept that isn't the caller's is 404, not 409 (AC-2); `not_admin` on accept is 409 (§3).
 */
export function ownershipErrorReply(
  err: unknown,
  url: string,
): { status: number; body: { error: string; message: string } } | null {
  if (!(err instanceof OwnershipError) && !(err instanceof DeletionError)) return null;
  if (err.code === 'not_found')
    return { status: 404, body: { error: 'not_found', message: 'No such transfer' } };
  const e = MESSAGES[err.code];
  const accept = /\/ownership\/incoming\/[^/]+\/accept$/.test(url.split('?')[0]!);
  const status = err.code === 'not_admin' && accept ? 409 : e.status;
  return { status, body: { error: err.code, message: e.message } };
}

/** `TenantDeletion` with the requester's name (identity zone). */
export async function deletionView(
  deps: Pick<Deps, 'identityDb'>,
  tenantId: string,
  d: DeletionRecord | null,
): Promise<TenantDeletion | null> {
  if (!d) return null;
  const by = d.requestedBy;
  const names = by
    ? await withTenant(deps.identityDb, tenantId, (tx) => memberContacts(tx, [by]))
    : new Map<string, { name: string | null }>();
  return TenantDeletion.parse({
    requestedAt: d.requestedAt,
    deleteAfter: d.deleteAfter,
    requestedBy: by ? { userId: by, name: names.get(by)?.name ?? null } : null,
    restorable: d.restorable,
  });
}

/** After an accepted transfer: both people refetch `/me` (§3 MemberEvent). Best effort. */
async function publishRoleChanged(
  deps: Pick<Deps, 'publisher'>,
  log: FastifyBaseLogger,
  tenantId: string,
  users: string[],
) {
  const event: MemberEvent = { type: 'role_changed' };
  await Promise.all(
    users.map((u) =>
      deps.publisher
        .publish(channels.member(tenantId, u), event)
        .catch((err: unknown) => log.warn({ err }, 'role_changed publish failed')),
    ),
  );
}

/**
 * Ownership transfer (SCR-APP-053, SCR-APP-060; AUTH-06, UC-07, AUTH-03; FEAT-010 §3, §5.4):
 * the Owner views, requests (re-auth) and cancels; the target reads, accepts (re-auth) or
 * declines. The tenant comes from the session; the target check is `to_user = session user`.
 */
export function registerOwnershipRoutes(app: App, deps: Deps, sessionFrom: SessionFrom) {
  const { dashboardDb, identityDb } = deps;

  async function ownerOf(req: FastifyRequest) {
    const s = await sessionFrom(req);
    if (!can(s.role, 'tenant.ownership')) throw new ForbiddenError('tenant.ownership');
    return s;
  }
  const inTenant = <T>(s: TenantSession, fn: (tx: Tx) => Promise<T>) =>
    withTenant(dashboardDb, s.tenantId, fn);
  const contacts = (t: string, ids: string[]) =>
    withTenant(identityDb, t, (tx) => memberContacts(tx, ids));

  async function shape(t: string, r: TransferRecord): Promise<OwnershipTransfer> {
    const c = await contacts(t, [r.fromUser, r.toUser]);
    return OwnershipTransfer.parse({
      id: r.id,
      to: {
        userId: r.toUser,
        name: c.get(r.toUser)?.name ?? null,
        email: c.get(r.toUser)?.email ?? '',
      },
      from: { userId: r.fromUser, name: c.get(r.fromUser)?.name ?? null },
      state: r.state,
      createdAt: r.createdAt,
      expiresAt: r.expiresAt,
      answeredAt: r.answeredAt,
    });
  }

  app.get('/api/v1/ownership', async (req) => {
    const s = await ownerOf(req);
    const [state, deletion] = await inTenant(
      s,
      async (tx) =>
        [await ownershipState(tx, s.tenantId), await deletionOf(tx, s.tenantId)] as const,
    );
    const c = await contacts(s.tenantId, state.adminIds);
    return OwnershipView.parse({
      admins: state.adminIds.flatMap((id) => {
        const m = c.get(id);
        return m ? [{ userId: id, name: m.name, email: m.email }] : [];
      }),
      transfer: state.transfer ? await shape(s.tenantId, state.transfer) : null,
      deletion: await deletionView(deps, s.tenantId, deletion),
    });
  });

  app.post('/api/v1/ownership/transfer', async (req, reply) => {
    const s = await ownerOf(req);
    const body = RequestTransferBody.parse(req.body);
    // AUTH-03: transferring ownership is a sensitive action.
    requireReauth(s);
    const t = await inTenant(s, (tx) =>
      requestTransfer(tx, { tenantId: s.tenantId, ownerId: s.userId, targetUserId: body.userId }),
    );
    return reply.code(201).send(await shape(s.tenantId, t));
  });

  app.post('/api/v1/ownership/transfer/:id/cancel', async (req) => {
    const s = await ownerOf(req);
    const { id } = TransferParams.parse(req.params);
    // No re-auth: a cancel only reduces change (D3).
    const t = await inTenant(s, (tx) =>
      cancelTransfer(tx, {
        tenantId: s.tenantId,
        actorId: s.userId,
        transferId: id,
        reason: 'owner',
      }),
    );
    return shape(s.tenantId, t!);
  });

  app.get('/api/v1/ownership/incoming', async (req) => {
    const s = await sessionFrom(req);
    const [t, business] = await inTenant(
      s,
      async (tx) =>
        [
          await incomingTransfer(tx, s.tenantId, s.userId),
          (
            await tx
              .select({ name: schema.tenants.name })
              .from(schema.tenants)
              .where(eq(schema.tenants.id, s.tenantId))
          )[0]?.name ?? '',
        ] as const,
    );
    if (!t) return null;
    const c = await contacts(s.tenantId, [t.fromUser]);
    return IncomingTransfer.parse({
      id: t.id,
      from: { name: c.get(t.fromUser)?.name ?? null, email: c.get(t.fromUser)?.email ?? '' },
      business,
      expiresAt: t.expiresAt,
      state: t.state,
    });
  });

  /** The caller's own transfer, or 404, before anything else (AC-2: another member gets 404). */
  async function mine(s: TenantSession, id: string) {
    const t = await inTenant(s, (tx) => transferFor(tx, s.tenantId, s.userId, id));
    if (!t) throw new OwnershipError('not_found');
    return t;
  }

  app.post('/api/v1/ownership/incoming/:id/accept', async (req) => {
    const s = await sessionFrom(req);
    const { id } = TransferParams.parse(req.params);
    await mine(s, id);
    // AUTH-03 and D2: accepting ownership needs the target's own fresh re-auth.
    requireReauth(s);
    const r = await withMember(dashboardDb, s.tenantId, s.userId, (tx) =>
      acceptTransfer(tx, { tenantId: s.tenantId, userId: s.userId, transferId: id }),
    );
    await publishRoleChanged(deps, req.log, s.tenantId, [r.fromUser, r.toUser]);
    return AcceptTransferResponse.parse({ role: 'owner' });
  });

  app.post('/api/v1/ownership/incoming/:id/decline', async (req, reply) => {
    const s = await sessionFrom(req);
    const { id } = TransferParams.parse(req.params);
    await inTenant(s, (tx) =>
      declineTransfer(tx, { tenantId: s.tenantId, userId: s.userId, transferId: id }),
    );
    return reply.code(204).send();
  });
}
