/**
 * Tenant deletion with a 30-day grace period (AUTH-07, UC-08; FEAT-010 §5.2, D5–D9). Every
 * function runs in the caller's `withTenant(dashboardDb, …)` transaction. Scheduling closes
 * the channels, cancels a pending ownership transfer, revokes a live support grant and
 * notifies the Owner and Admins in the same transaction; the route unhooks Telegram, removes
 * the email sending identity and publishes `tenant_deleting` after the commit. A restore
 * clears the schedule before the purge claims the tenant; channels stay offline.
 */
import {
  DELETION_GRACE_DAYS,
  namesMatch,
  type ChannelKind,
  type OwnershipErrorCode,
} from '@kaki/contracts';
import { closeChannelsForDeletion, type ChannelsClosed } from '@kaki/channels';
import { sql, type Tx } from '@kaki/db';
import { audit, auditCode } from '@kaki/governance';
import { cancelTransfer } from '@kaki/identity';
import { revokeGrant } from '@kaki/identity/support';
import { cancelNotifications, notify } from '@kaki/platform/notifications';
import type { SecretSealer } from '@kaki/platform/secrets';

export type DeletionErrorCode = Extract<
  OwnershipErrorCode,
  'name_mismatch' | 'already_scheduled' | 'not_scheduled' | 'purge_started' | 'tenant_suspended'
>;

export class DeletionError extends Error {
  override name = 'DeletionError';
  constructor(readonly code: DeletionErrorCode) {
    super(code);
  }
}

/** `TenantDeletion` without the requester's name, which the API resolves (identity zone). */
export interface DeletionRecord {
  requestedAt: string;
  deleteAfter: string;
  requestedBy: string | null;
  restorable: boolean;
}

const iso = (d: Date | string) => new Date(d).toISOString();
const SUBJECT = (tenantId: string) => ({ type: 'tenant' as const, id: tenantId });

interface DeletionRow extends Record<string, unknown> {
  deletion_requested_at: Date | string | null;
  deletion_requested_by: string | null;
  delete_after: Date | string | null;
  restorable: boolean;
}

/** `GET /tenant/deletion`: the schedule, or null when none is set. */
export async function deletionOf(tx: Tx, tenantId: string): Promise<DeletionRecord | null> {
  const { rows } = await tx.execute<DeletionRow>(
    sql`select deletion_requested_at, deletion_requested_by, delete_after,
               (delete_after > now() and purge_started_at is null) as restorable
          from tenants where id = ${tenantId}`,
  );
  const r = rows[0];
  if (!r?.delete_after || !r.deletion_requested_at) return null;
  return {
    requestedAt: iso(r.deletion_requested_at),
    deleteAfter: iso(r.delete_after),
    requestedBy: r.deletion_requested_by,
    restorable: r.restorable,
  };
}

/**
 * `POST /tenant/deletion` (§3, AC-5): the Owner, with the business name typed. Returns the
 * schedule and what the route needs after the commit (the Telegram token, the domain).
 */
export async function scheduleDeletion(
  tx: Tx,
  input: { tenantId: string; ownerId: string; confirmName: string; sealer: SecretSealer },
): Promise<{ deletion: DeletionRecord; closed: ChannelsClosed }> {
  const { tenantId, ownerId } = input;
  const { rows } = await tx.execute<{ name: string; status: string; scheduled: boolean }>(
    sql`select name, status, delete_after is not null as scheduled
          from tenants where id = ${tenantId} for update`,
  );
  const t = rows[0];
  if (!t) throw new Error('scheduleDeletion: tenant not visible');
  if (t.scheduled) throw new DeletionError('already_scheduled');
  if (t.status !== 'active') throw new DeletionError('tenant_suspended');
  if (!namesMatch(input.confirmName, t.name)) throw new DeletionError('name_mismatch');

  await tx.execute(
    sql`update tenants
           set deletion_requested_at = now(), deletion_requested_by = ${ownerId},
               delete_after = now() + make_interval(days => ${DELETION_GRACE_DAYS})
         where id = ${tenantId}`,
  );
  await audit.append(tx, tenantId, {
    action: 'tenant.deletion_scheduled',
    actorType: 'user',
    actorId: ownerId,
    subjectType: 'tenant',
    subjectId: tenantId,
    payload: { graceDays: DELETION_GRACE_DAYS },
  });

  const closed = await closeChannelsForDeletion(tx, { tenantId, sealer: input.sealer });
  await cancelTransfer(tx, { tenantId, actorId: null, reason: 'deletion' });
  const grants = await tx.execute<{ id: string }>(
    sql`select id from support_grants where revoked_at is null and expires_at > now()`,
  );
  for (const g of grants.rows) {
    await revokeGrant(tx, { tenantId, userId: ownerId, grantId: g.id });
  }

  const people = await tx.execute<{ user_id: string }>(
    sql`select user_id from memberships
         where tenant_id = ${tenantId} and status = 'active' and role in ('owner', 'admin')`,
  );
  const deletion = (await deletionOf(tx, tenantId))!;
  await notify(tx, {
    tenantId,
    kind: 'tenant_deletion_scheduled',
    recipients: people.rows.map((p) => p.user_id),
    subject: SUBJECT(tenantId),
    dedupeKey: `deletion:${tenantId}:${deletion.requestedAt}`,
  });
  return { deletion, closed };
}

/**
 * `POST /tenant/deletion/restore` (§3, AC-7): clears the schedule while it can still be
 * restored. The response names the channels that were live at scheduling, read from that
 * schedule's `channel.offline` entries.
 */
export async function restoreDeletion(
  tx: Tx,
  input: { tenantId: string; ownerId: string },
): Promise<{ channelsToReconnect: ChannelKind[] }> {
  const { tenantId, ownerId } = input;
  const { rows } = await tx.execute<{ id: string }>(
    sql`update tenants
           set deletion_requested_at = null, deletion_requested_by = null,
               delete_after = null, deletion_reminded_at = null
         where id = ${tenantId} and delete_after is not null
           and purge_started_at is null and delete_after > now()
        returning id`,
  );
  if (!rows[0]) {
    const s = await tx.execute<{ scheduled: boolean }>(
      sql`select delete_after is not null as scheduled from tenants where id = ${tenantId}`,
    );
    throw new DeletionError(s.rows[0]?.scheduled ? 'purge_started' : 'not_scheduled');
  }
  const kinds = await tx.execute<{ kind: ChannelKind }>(
    sql`select distinct e.payload->>'kind' as kind
          from audit_entries e
         where e.tenant_id = ${tenantId}
           and e.event_type = 'channel.offline'
           and e.payload->>'reason' = 'tenant_deletion'
           and e.seq > (select max(s.seq) from audit_entries s
                         where s.tenant_id = ${tenantId}
                           and s.event_type = 'tenant.deletion_scheduled')
         order by 1`,
  );
  await audit.append(tx, tenantId, {
    action: 'tenant.deletion_cancelled',
    actorType: 'user',
    actorId: ownerId,
    subjectType: 'tenant',
    subjectId: tenantId,
    payload: { channels: kinds.rows.map((k) => auditCode(k.kind)) },
  });
  await cancelNotifications(tx, tenantId, SUBJECT(tenantId));
  return { channelsToReconnect: kinds.rows.map((k) => k.kind) };
}
