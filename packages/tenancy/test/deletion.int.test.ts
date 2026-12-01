/**
 * Tenant deletion scheduling and restore on the real schema (FEAT-010 T4; AC-5, AC-6, AC-7):
 * the dashboard-zone transaction the API runs, and the operator writes refused while deleting.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { connectTelegram, telegramChannelView } from '@kaki/channels';
import { fakeBotApi, fixtureToken } from '@kaki/channels/telegram-fake';
import { TENANT_SCOPED_TABLES, withTenant, type Tx } from '@kaki/db';
import { startTestDatabase, TENANT_A, TENANT_B, type TestDatabase } from '@kaki/db/testing';
import { verifyChain } from '@kaki/governance';
import { requestTransfer } from '@kaki/identity';
import { addOperator } from '@kaki/identity/operators';
import { localSealer } from '@kaki/platform/secrets';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  changePlan,
  suspendTenant,
  TenantDeletingError,
  unsuspendTenant,
} from '../src/admin/index.js';
import { deletionOf, DeletionError, restoreDeletion, scheduleDeletion } from '../src/deletion.js';
import { visitorTenantState } from '../src/index.js';

let tdb: TestDatabase;
let owner: pg.Client;
let ownerA: string;
let ownerB: string;
let admin: string;
let op: string;
const sealer = localSealer(randomBytes(32));
const fake = fakeBotApi();
const tgDeps = {
  sealer,
  hookUrl: (id: string) => `https://hooks.kaki.test/hooks/telegram/${id}`,
  api: { base: fake.base, fetch: fake.fetch },
};

const dash = <T>(t: string, fn: (tx: Tx) => Promise<T>) => withTenant(tdb.zone('dashboard'), t, fn);
const q = <T extends pg.QueryResultRow = Record<string, unknown>>(s: string, a: unknown[] = []) =>
  owner.query<T>(s, a);
const nameOf = async (t: string) =>
  (await q<{ name: string }>(`select name from tenants where id = $1`, [t])).rows[0]!.name;
const chain = async (t: string, action: string) =>
  (
    await q<{ payload: Record<string, unknown>; actor_type: string }>(
      `select payload, actor_type from audit_entries where tenant_id = $1 and event_type = $2 order by seq`,
      [t, action],
    )
  ).rows;
const code = (p: Promise<unknown>) =>
  p.then(
    () => null,
    (e: unknown) => (e instanceof DeletionError ? e.code : String(e)),
  );
const schedule = (t: string, by: string, confirmName: string) =>
  dash(t, (tx) => scheduleDeletion(tx, { tenantId: t, ownerId: by, confirmName, sealer }));

async function counts(t: string): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const table of TENANT_SCOPED_TABLES) {
    const col = table === 'tenants' ? 'id' : 'tenant_id';
    const { rows } = await q<{ n: string }>(
      `select count(*)::text as n from ${table} where ${col} = $1`,
      [t],
    );
    out[table] = Number(rows[0]!.n);
  }
  return out;
}

const ownerOf = async (t: string) =>
  (
    await q<{ user_id: string }>(
      `select user_id from memberships where tenant_id = $1 and role = 'owner'`,
      [t],
    )
  ).rows[0]!.user_id;

beforeAll(async () => {
  tdb = await startTestDatabase();
  owner = new pg.Client({ connectionString: tdb.ownerUrl });
  await owner.connect();
  ownerA = await ownerOf(TENANT_A);
  ownerB = await ownerOf(TENANT_B);
  admin = (
    await q<{ id: string }>(`insert into users (email) values ($1) returning id`, [
      `del-${randomUUID()}@example.test`,
    ])
  ).rows[0]!.id;
  await q(
    `insert into memberships (tenant_id, user_id, role, status) values ($1, $2, 'admin', 'active')`,
    [TENANT_A, admin],
  );
  op = (await addOperator(tdb.zone('operator'), 'ops-del@kakiagent.test', 'Ops Del')).id;
});

afterAll(async () => {
  await owner?.end();
  await tdb?.stop();
});

describe('scheduling deletion (AC-5)', () => {
  it('refuses a wrong name and changes nothing', async () => {
    expect(await code(schedule(TENANT_A, ownerA, 'Not the bakery'))).toBe('name_mismatch');
    expect(await dash(TENANT_A, (tx) => deletionOf(tx, TENANT_A))).toBeNull();
  });

  it('closes channels, unhooks Telegram, clears the domain, cancels the transfer, revokes support, notifies', async () => {
    // Telegram connected and live, the widget live, a custom email domain, a pending transfer
    // and a live support grant.
    await connectTelegram(tdb.zone('dashboard'), tgDeps, {
      tenantId: TENANT_A,
      userId: ownerA,
      token: fixtureToken(820001),
    });
    await q(
      `update channel_connections set state = 'live' where tenant_id = $1 and kind in ('widget', 'telegram')`,
      [TENANT_A],
    );
    await q(
      `insert into channel_connections (tenant_id, kind, state, offline_mode, health)
       values ($1, 'email', 'offline', 'hidden', 'ok')`,
      [TENANT_A],
    );
    await q(
      `insert into email_settings (tenant_id, connection_id, forwarding_local, domain, domain_address, domain_state)
       select $1, id, 'kaki-del-a', 'mail.kakibakery.test', 'hello@mail.kakibakery.test', 'verified'
         from channel_connections where tenant_id = $1 and kind = 'email'`,
      [TENANT_A],
    );
    const transfer = await dash(TENANT_A, (tx) =>
      requestTransfer(tx, { tenantId: TENANT_A, ownerId: ownerA, targetUserId: admin }),
    );
    const grant = (
      await q<{ id: string }>(
        `insert into support_grants (tenant_id, areas, hours, granted_by, expires_at)
         values ($1, '{conversations}', 1, $2, now() + interval '1 hour') returning id`,
        [TENANT_A, ownerA],
      )
    ).rows[0]!.id;

    const typed = `  ${(await nameOf(TENANT_A)).toUpperCase()} `;
    const { deletion, closed } = await schedule(TENANT_A, ownerA, typed);

    expect(closed).toEqual({
      liveKinds: ['telegram', 'widget'],
      telegramToken: fixtureToken(820001),
      emailDomain: 'mail.kakibakery.test',
    });
    expect(deletion).toMatchObject({ requestedBy: ownerA, restorable: true });
    const days = (Date.parse(deletion.deleteAfter) - Date.parse(deletion.requestedAt)) / 86_400_000;
    expect(days).toBe(30);

    const conns = await q<{ kind: string; state: string; credential_key_ref: string | null }>(
      `select kind, state, credential_key_ref from channel_connections where tenant_id = $1`,
      [TENANT_A],
    );
    expect(conns.rows.every((c) => c.state === 'offline')).toBe(true);
    expect(conns.rows.find((c) => c.kind === 'telegram')?.credential_key_ref).toBeNull();
    expect(
      (await q(`select 1 from telegram_settings where tenant_id = $1`, [TENANT_A])).rowCount,
    ).toBe(0);
    expect(
      (
        await q<{ domain: string | null }>(
          `select domain from email_settings where tenant_id = $1`,
          [TENANT_A],
        )
      ).rows[0]!.domain,
    ).toBeNull();
    expect((await dash(TENANT_A, (tx) => telegramChannelView(tx, TENANT_A))).connected).toBe(false);

    const t = await q<{ status: string; cancel_reason: string }>(
      `select status, cancel_reason from ownership_transfers where id = $1`,
      [transfer.id],
    );
    expect(t.rows[0]).toEqual({ status: 'cancelled', cancel_reason: 'deletion' });
    expect(
      (
        await q<{ revoked: boolean }>(
          `select revoked_at is not null as revoked from support_grants where id = $1`,
          [grant],
        )
      ).rows[0]!.revoked,
    ).toBe(true);

    expect(await chain(TENANT_A, 'tenant.deletion_scheduled')).toEqual([
      { actor_type: 'user', payload: { graceDays: 30 } },
    ]);
    const offline = await chain(TENANT_A, 'channel.offline');
    expect(offline.filter((e) => e.payload.reason === 'tenant_deletion')).toHaveLength(2);
    expect(
      offline.every((e) => e.actor_type === 'system' || e.payload.reason !== 'tenant_deletion'),
    ).toBe(true);
    expect(await chain(TENANT_A, 'support.revoked')).toHaveLength(1);
    expect(await chain(TENANT_A, 'ownership.transfer_cancelled')).toEqual([
      { actor_type: 'system', payload: { reason: 'deletion' } },
    ]);

    const notes = await q<{ user_id: string }>(
      `select distinct user_id from notifications where tenant_id = $1 and kind = 'tenant_deletion_scheduled'`,
      [TENANT_A],
    );
    expect(notes.rows.map((r) => r.user_id).sort()).toEqual([ownerA, admin].sort());

    // The send gate and the identity status (AC-5, AC-6).
    const state = await withTenant(tdb.zone('visitor'), TENANT_A, (tx) => visitorTenantState(tx));
    expect(state).toMatchObject({ deleting: true, suspended: false });
    const ws = await q<{ status: string }>(
      `select status from user_workspaces($1) where tenant_id = $2`,
      [ownerA, TENANT_A],
    );
    expect(ws.rows[0]!.status).toBe('deleting');

    expect(await code(schedule(TENANT_A, ownerA, typed))).toBe('already_scheduled');
    expect((await verifyChain(tdb.zone('dashboard'), TENANT_A)).ok).toBe(true);
  });

  it('operator plan and suspension writes answer tenant_deleting (AC-6, D12)', async () => {
    const actor = { operatorId: op, ip: null };
    await expect(changePlan(tdb.zone('operator'), TENANT_A, 'pro', actor)).rejects.toThrow(
      TenantDeletingError,
    );
    await expect(
      suspendTenant(tdb.zone('operator'), TENANT_A, { reason: 'security' }, actor),
    ).rejects.toThrow(TenantDeletingError);
    await expect(unsuspendTenant(tdb.zone('operator'), TENANT_A, {}, actor)).rejects.toThrow(
      TenantDeletingError,
    );
  });
});

describe('restoring (AC-7)', () => {
  it('clears the schedule, keeps every row and lists the channels to turn back on', async () => {
    const before = await counts(TENANT_A);
    const r = await dash(TENANT_A, (tx) =>
      restoreDeletion(tx, { tenantId: TENANT_A, ownerId: ownerA }),
    );
    expect(r).toEqual({ channelsToReconnect: ['telegram', 'widget'] });
    const after = await counts(TENANT_A);
    // Only the restore's own chain entry is new.
    expect(after).toEqual({ ...before, audit_entries: before.audit_entries! + 1 });

    expect(await dash(TENANT_A, (tx) => deletionOf(tx, TENANT_A))).toBeNull();
    const conns = await q<{ state: string }>(
      `select state from channel_connections where tenant_id = $1`,
      [TENANT_A],
    );
    expect(conns.rows.every((c) => c.state === 'offline')).toBe(true);
    const state = await withTenant(tdb.zone('visitor'), TENANT_A, (tx) => visitorTenantState(tx));
    expect(state?.deleting).toBe(false);
    expect(await chain(TENANT_A, 'tenant.deletion_cancelled')).toEqual([
      { actor_type: 'user', payload: { channels: ['telegram', 'widget'] } },
    ]);
    expect((await verifyChain(tdb.zone('dashboard'), TENANT_A)).ok).toBe(true);
  });

  it('not scheduled → not_scheduled; claimed or past the date → purge_started', async () => {
    const restore = () =>
      dash(TENANT_B, (tx) => restoreDeletion(tx, { tenantId: TENANT_B, ownerId: ownerB }));
    expect(await code(restore())).toBe('not_scheduled');
    await schedule(TENANT_B, ownerB, await nameOf(TENANT_B));
    await q(`update tenants set purge_started_at = now() where id = $1`, [TENANT_B]);
    expect(await code(restore())).toBe('purge_started');
    expect((await dash(TENANT_B, (tx) => deletionOf(tx, TENANT_B)))?.restorable).toBe(false);
    await q(
      `update tenants set purge_started_at = null, delete_after = now() - interval '1 minute' where id = $1`,
      [TENANT_B],
    );
    expect(await code(restore())).toBe('purge_started');
    await q(
      `update tenants set deletion_requested_at = null, deletion_requested_by = null, delete_after = null where id = $1`,
      [TENANT_B],
    );
  });

  it('a suspended business cannot be scheduled', async () => {
    await q(
      `update tenants set status = 'suspended', suspended_at = now(), suspend_reason = 'security' where id = $1`,
      [TENANT_B],
    );
    try {
      expect(await code(schedule(TENANT_B, ownerB, await nameOf(TENANT_B)))).toBe(
        'tenant_suspended',
      );
    } finally {
      await q(
        `update tenants set status = 'active', suspended_at = null, suspend_reason = null where id = $1`,
        [TENANT_B],
      );
    }
  });
});
