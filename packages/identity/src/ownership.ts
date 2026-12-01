import { sql, type Tx } from '@kaki/db';
import { audit, auditCode, auditId } from '@kaki/governance';
import { cancelNotifications, notify } from '@kaki/platform/notifications';

/**
 * Ownership transfer (AUTH-06, UC-07; FEAT-010 §5.1, D1–D4). Every function runs in the
 * caller's `withTenant(dashboardDb, …)` transaction (`acceptTransfer` in `withMember`, because
 * `ownership_swap()` reads the caller from `app.user_id`). User IDs reach the chain only as
 * `auditId`s; names and emails are resolved by the caller through the identity zone.
 */
export const TRANSFER_DAYS = 7;
export type TransferStatus = 'pending' | 'accepted' | 'declined' | 'cancelled';
export type TransferState = TransferStatus | 'expired';
export type TransferCancelReason = 'owner' | 'member_changed' | 'deletion' | 'expired';

export type OwnershipErrorCode =
  | 'not_admin'
  | 'transfer_pending'
  | 'not_pending'
  | 'transfer_expired'
  | 'owner_changed'
  | 'not_found'
  | 'tenant_deleting';

export class OwnershipError extends Error {
  override name = 'OwnershipError';
  constructor(readonly code: OwnershipErrorCode) {
    super(code);
  }
}

export interface TransferRecord {
  id: string;
  fromUser: string;
  toUser: string;
  state: TransferState;
  createdAt: string;
  expiresAt: string;
  answeredAt: string | null;
}

interface TransferRow extends Record<string, unknown> {
  id: string;
  from_user: string;
  to_user: string;
  state: TransferState;
  created_at: Date | string;
  expires_at: Date | string;
  answered_at: Date | string | null;
}

const iso = (d: Date | string) => new Date(d).toISOString();
const lockKey = (tenantId: string) => sql`hashtext(${`ownership:${tenantId}`})`;
const SUBJECT = (id: string) => ({ type: 'ownership_transfer' as const, id });
/** `expired` is computed: a pending row past its expiry (D1, no timer job). */
const STATE = sql`case when status = 'pending' and expires_at <= now() then 'expired' else status end`;

const toRecord = (r: TransferRow): TransferRecord => ({
  id: r.id,
  fromUser: r.from_user,
  toUser: r.to_user,
  state: r.state,
  createdAt: iso(r.created_at),
  expiresAt: iso(r.expires_at),
  answeredAt: r.answered_at ? iso(r.answered_at) : null,
});

async function transferById(tx: Tx, tenantId: string, id: string, lock = false) {
  const { rows } = await tx.execute<TransferRow>(
    sql`select id, from_user, to_user, ${STATE} as state, created_at, expires_at, answered_at
        from ownership_transfers where tenant_id = ${tenantId} and id = ${id}
        ${lock ? sql`for update` : sql``}`,
  );
  return rows[0] ? toRecord(rows[0]) : null;
}

async function isDeleting(tx: Tx, tenantId: string): Promise<boolean> {
  const { rows } = await tx.execute<{ deleting: boolean }>(
    sql`select delete_after is not null as deleting from tenants where id = ${tenantId}`,
  );
  return rows[0]?.deleting ?? false;
}

/** Marks a stale pending transfer (past its expiry) cancelled/expired, so a new one can start. */
async function closeStale(tx: Tx, tenantId: string): Promise<void> {
  const { rows } = await tx.execute<{ id: string }>(
    sql`update ownership_transfers set status = 'cancelled', cancel_reason = 'expired'
        where tenant_id = ${tenantId} and status = 'pending' and expires_at <= now()
        returning id`,
  );
  for (const r of rows) await cancelNotifications(tx, tenantId, SUBJECT(r.id));
}

/**
 * The Owner asks an active Admin to take over (§3 `POST /ownership/transfer`). One pending per
 * tenant (advisory lock and the partial unique index); refused while deleting.
 */
export async function requestTransfer(
  tx: Tx,
  input: { tenantId: string; ownerId: string; targetUserId: string },
): Promise<TransferRecord> {
  const { tenantId, ownerId, targetUserId } = input;
  await tx.execute(sql`select pg_advisory_xact_lock(${lockKey(tenantId)})`);
  if (await isDeleting(tx, tenantId)) throw new OwnershipError('tenant_deleting');
  await closeStale(tx, tenantId);
  if (targetUserId === ownerId) throw new OwnershipError('not_admin');
  const target = await tx.execute<{ role: string; status: string }>(
    sql`select role, status from memberships where tenant_id = ${tenantId} and user_id = ${targetUserId}`,
  );
  const m = target.rows[0];
  if (!m || m.role !== 'admin' || m.status !== 'active') throw new OwnershipError('not_admin');
  const pending = await tx.execute(
    sql`select 1 from ownership_transfers where tenant_id = ${tenantId} and status = 'pending'`,
  );
  if (pending.rows[0]) throw new OwnershipError('transfer_pending');

  const { rows } = await tx.execute<{ id: string }>(
    sql`insert into ownership_transfers (tenant_id, from_user, to_user, expires_at)
        values (${tenantId}, ${ownerId}, ${targetUserId},
                now() + make_interval(days => ${TRANSFER_DAYS}))
        returning id`,
  );
  const id = rows[0]!.id;
  await audit.append(tx, tenantId, {
    action: 'ownership.transfer_requested',
    actorType: 'user',
    actorId: ownerId,
    subjectType: 'ownership_transfer',
    subjectId: id,
    payload: { transferId: auditId(id), to: auditId(targetUserId) },
  });
  await notify(tx, {
    tenantId,
    kind: 'ownership_transfer_requested',
    recipients: [targetUserId],
    subject: SUBJECT(id),
    dedupeKey: `ownership:${id}`,
  });
  return (await transferById(tx, tenantId, id))!;
}

/**
 * Cancels the pending transfer: by the Owner (§3 cancel, D3), on the target's role change or
 * deactivation (`member_changed`), or when deletion is scheduled (`deletion`). Returns the
 * transfer, or null for the internal callers when none was pending.
 */
export async function cancelTransfer(
  tx: Tx,
  input: {
    tenantId: string;
    actorId: string | null;
    transferId?: string;
    reason: Exclude<TransferCancelReason, 'expired'>;
  },
): Promise<TransferRecord | null> {
  const { tenantId, actorId, transferId, reason } = input;
  if (transferId && !(await transferById(tx, tenantId, transferId))) {
    throw new OwnershipError('not_found');
  }
  const { rows } = await tx.execute<{ id: string }>(
    sql`update ownership_transfers set status = 'cancelled', cancel_reason = ${reason},
               answered_at = now()
        where tenant_id = ${tenantId} and status = 'pending'
          ${transferId ? sql`and id = ${transferId}` : sql``}
        returning id`,
  );
  const id = rows[0]?.id;
  if (!id) {
    if (transferId) throw new OwnershipError('not_pending');
    return null;
  }
  await audit.append(tx, tenantId, {
    action: 'ownership.transfer_cancelled',
    actorType: actorId ? 'user' : 'system',
    ...(actorId ? { actorId } : {}),
    subjectType: 'ownership_transfer',
    subjectId: id,
    payload: { reason: auditCode(reason) },
  });
  await cancelNotifications(tx, tenantId, SUBJECT(id));
  return transferById(tx, tenantId, id);
}

/**
 * The target's role changed or they were deactivated (§5.1, AC-4): their pending transfer is
 * cancelled (`member_changed`) in the same transaction. Identity zone: only the columns it
 * is granted.
 */
export async function cancelTransferToMember(
  tx: Tx,
  input: { tenantId: string; actorId: string; memberId: string },
): Promise<void> {
  const { rows } = await tx.execute<{ id: string }>(
    sql`update ownership_transfers set status = 'cancelled', cancel_reason = 'member_changed',
               answered_at = now()
        where tenant_id = ${input.tenantId} and to_user = ${input.memberId} and status = 'pending'
        returning id`,
  );
  for (const r of rows) {
    await audit.append(tx, input.tenantId, {
      action: 'ownership.transfer_cancelled',
      actorType: 'user',
      actorId: input.actorId,
      subjectType: 'ownership_transfer',
      subjectId: r.id,
      payload: { reason: auditCode('member_changed') },
    });
    await cancelNotifications(tx, input.tenantId, SUBJECT(r.id));
  }
}

const SWAP_ERRORS: Record<string, OwnershipErrorCode> = {
  KO001: 'not_pending',
  KO002: 'transfer_expired',
  KO003: 'not_admin',
  KO004: 'owner_changed',
  KO005: 'not_found',
};

function swapError(e: unknown): never {
  const code =
    (e as { code?: string; cause?: { code?: string } }).cause?.code ??
    (e as { code?: string }).code;
  const mapped = code ? SWAP_ERRORS[code] : undefined;
  if (mapped) throw new OwnershipError(mapped);
  throw e;
}

/**
 * The target accepts (§3 accept, D2): `ownership_swap()` locks, checks and swaps the roles in
 * this transaction. Run it in `withMember(dashboardDb, tenantId, userId, …)`. No session is
 * revoked (D4); the caller publishes `role_changed` to both people after commit.
 */
export async function acceptTransfer(
  tx: Tx,
  input: { tenantId: string; userId: string; transferId: string },
): Promise<{ fromUser: string; toUser: string }> {
  const { tenantId, userId, transferId } = input;
  if (await isDeleting(tx, tenantId)) throw new OwnershipError('tenant_deleting');
  let swapped: { from_user: string; to_user: string } | undefined;
  try {
    const { rows } = await tx.execute<{ from_user: string; to_user: string }>(
      sql`select from_user, to_user from ownership_swap(${transferId})`,
    );
    swapped = rows[0];
  } catch (e) {
    swapError(e);
  }
  if (!swapped) throw new OwnershipError('not_found');
  await audit.append(tx, tenantId, {
    action: 'ownership.transferred',
    actorType: 'user',
    actorId: userId,
    subjectType: 'ownership_transfer',
    subjectId: transferId,
    payload: {
      transferId: auditId(transferId),
      from: auditId(swapped.from_user),
      to: auditId(swapped.to_user),
    },
  });
  await cancelNotifications(tx, tenantId, SUBJECT(transferId), 'ownership_transfer_requested');
  await notify(tx, {
    tenantId,
    kind: 'ownership_transfer_answered',
    recipients: [swapped.from_user],
    subject: SUBJECT(transferId),
    dedupeKey: `ownership-answer:${transferId}`,
  });
  return { fromUser: swapped.from_user, toUser: swapped.to_user };
}

/** The target declines (§3 decline, no re-auth). */
export async function declineTransfer(
  tx: Tx,
  input: { tenantId: string; userId: string; transferId: string },
): Promise<void> {
  const { tenantId, userId, transferId } = input;
  const t = await transferById(tx, tenantId, transferId, true);
  if (!t || t.toUser !== userId) throw new OwnershipError('not_found');
  if (t.state === 'expired') throw new OwnershipError('transfer_expired');
  if (t.state !== 'pending') throw new OwnershipError('not_pending');
  await tx.execute(
    sql`update ownership_transfers set status = 'declined', answered_at = now()
        where tenant_id = ${tenantId} and id = ${transferId} and status = 'pending'`,
  );
  await audit.append(tx, tenantId, {
    action: 'ownership.transfer_declined',
    actorType: 'user',
    actorId: userId,
    subjectType: 'ownership_transfer',
    subjectId: transferId,
  });
  await cancelNotifications(tx, tenantId, SUBJECT(transferId), 'ownership_transfer_requested');
  await notify(tx, {
    tenantId,
    kind: 'ownership_transfer_answered',
    recipients: [t.fromUser],
    subject: SUBJECT(transferId),
    dedupeKey: `ownership-answer:${transferId}`,
  });
}

/** For the target's accept/decline checks before re-auth: the transfer, if it is theirs. */
export async function transferFor(
  tx: Tx,
  tenantId: string,
  userId: string,
  transferId: string,
): Promise<TransferRecord | null> {
  const t = await transferById(tx, tenantId, transferId);
  return t && t.toUser === userId ? t : null;
}

/**
 * The Owner's view (§3 `GET /ownership`): active Admins' IDs, and the pending transfer or the
 * last one that ended within the last 7 days. Names and emails are the caller's.
 */
export async function ownershipState(
  tx: Tx,
  tenantId: string,
): Promise<{ adminIds: string[]; transfer: TransferRecord | null }> {
  const admins = await tx.execute<{ user_id: string }>(
    sql`select user_id from memberships
        where tenant_id = ${tenantId} and role = 'admin' and status = 'active'
        order by created_at, user_id`,
  );
  const { rows } = await tx.execute<TransferRow>(
    sql`select id, from_user, to_user, ${STATE} as state, created_at, expires_at, answered_at
        from ownership_transfers
        where tenant_id = ${tenantId}
          and (status = 'pending' or coalesce(answered_at, expires_at) > now() - make_interval(days => ${TRANSFER_DAYS}))
        order by (status = 'pending') desc, created_at desc
        limit 1`,
  );
  return {
    adminIds: admins.rows.map((r) => r.user_id),
    transfer: rows[0] ? toRecord(rows[0]) : null,
  };
}

/** The pending, unexpired transfer to this member in this tenant (§3 incoming, `/me`). */
export async function incomingTransfer(
  tx: Tx,
  tenantId: string,
  userId: string,
): Promise<TransferRecord | null> {
  const { rows } = await tx.execute<TransferRow>(
    sql`select id, from_user, to_user, ${STATE} as state, created_at, expires_at, answered_at
        from ownership_transfers
        where tenant_id = ${tenantId} and to_user = ${userId}
          and status = 'pending' and expires_at > now()
        limit 1`,
  );
  return rows[0] ? toRecord(rows[0]) : null;
}
