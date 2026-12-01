/**
 * Ownership transfer on the real schema (FEAT-010 T3; AC-1–AC-4, AC-10): requests, cancels and
 * declines in the dashboard zone, accepts through ownership_swap() under withMember, and the
 * target's role change in the identity zone.
 */
import { randomUUID } from 'node:crypto';
import { withMember, withTenant } from '@kaki/db';
import { startTestDatabase, TENANT_A, TENANT_B, type TestDatabase } from '@kaki/db/testing';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  acceptTransfer,
  can,
  cancelTransfer,
  declineTransfer,
  incomingTransfer,
  OwnershipError,
  ownershipState,
  requestTransfer,
  updateMember,
} from '../src/index.js';

let tdb: TestDatabase;
let owner: pg.Client;
let ownerA: string;

const dash = <T>(t: string, fn: Parameters<typeof withTenant<T>>[2]) =>
  withTenant(tdb.zone('dashboard'), t, fn);
const asMember = <T>(t: string, user: string, fn: Parameters<typeof withTenant<T>>[2]) =>
  withMember(tdb.zone('dashboard'), t, user, fn);
const q = <T extends pg.QueryResultRow = Record<string, unknown>>(s: string, a: unknown[] = []) =>
  owner.query<T>(s, a);

async function member(role: 'admin' | 'agent', t = TENANT_A, status = 'active') {
  const id = (
    await q<{ id: string }>(
      `insert into users (email, display_name) values ($1, null) returning id`,
      [`own-${randomUUID()}@example.test`],
    )
  ).rows[0]!.id;
  await q(`insert into memberships (tenant_id, user_id, role, status) values ($1, $2, $3, $4)`, [
    t,
    id,
    role,
    status,
  ]);
  return id;
}
const roleOf = async (t: string, user: string) =>
  (
    await q<{ role: string }>(
      `select role from memberships where tenant_id = $1 and user_id = $2`,
      [t, user],
    )
  ).rows[0]?.role;
const owners = async (t: string) =>
  (
    await q<{ user_id: string }>(
      `select user_id from memberships where tenant_id = $1 and role = 'owner'`,
      [t],
    )
  ).rows.map((r) => r.user_id);
const chain = async (t: string, action: string) =>
  (
    await q<{ payload: Record<string, unknown>; actor_ref: string | null }>(
      `select payload, actor_ref from audit_entries where tenant_id = $1 and event_type = $2 order by seq`,
      [t, action],
    )
  ).rows;
const alerts = async (t: string, kind: string) =>
  (
    await q<{ user_id: string; status: string }>(
      `select user_id, status from notifications where tenant_id = $1 and kind = $2 and channel = 'email'`,
      [t, kind],
    )
  ).rows;
const expectCode = async (p: Promise<unknown>, code: string) => {
  await expect(p).rejects.toBeInstanceOf(OwnershipError);
  await expect(p).rejects.toMatchObject({ code });
};

beforeAll(async () => {
  tdb = await startTestDatabase();
  owner = new pg.Client({ connectionString: tdb.ownerUrl });
  await owner.connect();
  ownerA = (await owners(TENANT_A))[0]!;
});

afterEach(async () => {
  // Hand ownership back to the seeded Owner and clear transfers between cases.
  const current = (await owners(TENANT_A))[0];
  if (current && current !== ownerA) {
    await q(`update memberships set role = 'admin' where tenant_id = $1 and user_id = $2`, [
      TENANT_A,
      current,
    ]);
    await q(`update memberships set role = 'owner' where tenant_id = $1 and user_id = $2`, [
      TENANT_A,
      ownerA,
    ]);
  }
  await q(`delete from notifications where kind like 'ownership_%'`);
  await q(`delete from ownership_transfers`);
  await q(`update tenants set deletion_requested_at = null, delete_after = null`);
});

afterAll(async () => {
  await owner?.end();
  await tdb?.stop();
});

describe('requestTransfer (AC-1)', () => {
  it('records the request, audits it and alerts the target', async () => {
    const admin = await member('admin');
    const t = await dash(TENANT_A, (tx) =>
      requestTransfer(tx, { tenantId: TENANT_A, ownerId: ownerA, targetUserId: admin }),
    );
    expect(t).toMatchObject({
      fromUser: ownerA,
      toUser: admin,
      state: 'pending',
      answeredAt: null,
    });
    expect(new Date(t.expiresAt).getTime() - new Date(t.createdAt).getTime()).toBe(7 * 86_400_000);
    expect(await chain(TENANT_A, 'ownership.transfer_requested')).toEqual([
      { payload: { transferId: t.id, to: admin }, actor_ref: ownerA },
    ]);
    expect(await alerts(TENANT_A, 'ownership_transfer_requested')).toEqual([
      { user_id: admin, status: 'pending' },
    ]);
    const view = await dash(TENANT_A, (tx) => ownershipState(tx, TENANT_A));
    expect(view.adminIds).toContain(admin);
    expect(view.transfer?.id).toBe(t.id);
    expect((await dash(TENANT_A, (tx) => incomingTransfer(tx, TENANT_A, admin)))?.id).toBe(t.id);
    expect(await dash(TENANT_A, (tx) => incomingTransfer(tx, TENANT_A, ownerA))).toBeNull();
  });

  it('refuses a non-Admin target, a second pending transfer and a deleting tenant', async () => {
    const agent = await member('agent');
    const off = await member('admin', TENANT_A, 'deactivated');
    const other = await member('admin', TENANT_B);
    const nobody = randomUUID();
    for (const target of [agent, off, other, nobody, ownerA])
      await expectCode(
        dash(TENANT_A, (tx) =>
          requestTransfer(tx, { tenantId: TENANT_A, ownerId: ownerA, targetUserId: target }),
        ),
        'not_admin',
      );
    const a1 = await member('admin');
    const a2 = await member('admin');
    await dash(TENANT_A, (tx) =>
      requestTransfer(tx, { tenantId: TENANT_A, ownerId: ownerA, targetUserId: a1 }),
    );
    await expectCode(
      dash(TENANT_A, (tx) =>
        requestTransfer(tx, { tenantId: TENANT_A, ownerId: ownerA, targetUserId: a2 }),
      ),
      'transfer_pending',
    );
    await q(`delete from ownership_transfers`);
    await q(
      `update tenants set deletion_requested_at = now(), delete_after = now() + interval '30 days' where id = $1`,
      [TENANT_A],
    );
    await expectCode(
      dash(TENANT_A, (tx) =>
        requestTransfer(tx, { tenantId: TENANT_A, ownerId: ownerA, targetUserId: a1 }),
      ),
      'tenant_deleting',
    );
  });

  it('a stale pending transfer reads expired, refuses answers, and a new request is allowed (AC-4)', async () => {
    const a1 = await member('admin');
    const a2 = await member('admin');
    const old = (
      await q<{ id: string }>(
        `insert into ownership_transfers (tenant_id, from_user, to_user, created_at, expires_at)
         values ($1, $2, $3, now() - interval '8 days', now() - interval '1 day') returning id`,
        [TENANT_A, ownerA, a1],
      )
    ).rows[0]!.id;
    expect((await dash(TENANT_A, (tx) => ownershipState(tx, TENANT_A))).transfer).toMatchObject({
      id: old,
      state: 'expired',
    });
    expect(await dash(TENANT_A, (tx) => incomingTransfer(tx, TENANT_A, a1))).toBeNull();
    await expectCode(
      asMember(TENANT_A, a1, (tx) =>
        acceptTransfer(tx, { tenantId: TENANT_A, userId: a1, transferId: old }),
      ),
      'transfer_expired',
    );
    await expectCode(
      dash(TENANT_A, (tx) =>
        declineTransfer(tx, { tenantId: TENANT_A, userId: a1, transferId: old }),
      ),
      'transfer_expired',
    );
    const next = await dash(TENANT_A, (tx) =>
      requestTransfer(tx, { tenantId: TENANT_A, ownerId: ownerA, targetUserId: a2 }),
    );
    expect(next.state).toBe('pending');
    expect(
      (await q(`select status, cancel_reason from ownership_transfers where id = $1`, [old]))
        .rows[0],
    ).toEqual({ status: 'cancelled', cancel_reason: 'expired' });
  });
});

describe('acceptTransfer (AC-2, AC-3)', () => {
  it('swaps the roles, audits, and alerts the old Owner', async () => {
    const admin = await member('admin');
    const t = await dash(TENANT_A, (tx) =>
      requestTransfer(tx, { tenantId: TENANT_A, ownerId: ownerA, targetUserId: admin }),
    );
    const other = await member('admin');
    await expectCode(
      asMember(TENANT_A, other, (tx) =>
        acceptTransfer(tx, { tenantId: TENANT_A, userId: other, transferId: t.id }),
      ),
      'not_found',
    );
    const r = await asMember(TENANT_A, admin, (tx) =>
      acceptTransfer(tx, { tenantId: TENANT_A, userId: admin, transferId: t.id }),
    );
    expect(r).toEqual({ fromUser: ownerA, toUser: admin });
    expect(await owners(TENANT_A)).toEqual([admin]);
    expect(await roleOf(TENANT_A, ownerA)).toBe('admin');
    expect(can('owner', 'tenant.ownership')).toBe(true);
    expect(can('admin', 'tenant.ownership')).toBe(false);
    expect(await chain(TENANT_A, 'ownership.transferred')).toEqual([
      { payload: { transferId: t.id, from: ownerA, to: admin }, actor_ref: admin },
    ]);
    expect(await alerts(TENANT_A, 'ownership_transfer_requested')).toEqual([
      { user_id: admin, status: 'cancelled' },
    ]);
    expect(await alerts(TENANT_A, 'ownership_transfer_answered')).toEqual([
      { user_id: ownerA, status: 'pending' },
    ]);
    await expectCode(
      asMember(TENANT_A, admin, (tx) =>
        acceptTransfer(tx, { tenantId: TENANT_A, userId: admin, transferId: t.id }),
      ),
      'not_pending',
    );
  });

  it('two parallel accepts, and an accept racing a cancel, leave exactly one Owner', async () => {
    const admin = await member('admin');
    const t = await dash(TENANT_A, (tx) =>
      requestTransfer(tx, { tenantId: TENANT_A, ownerId: ownerA, targetUserId: admin }),
    );
    const results = await Promise.allSettled([
      asMember(TENANT_A, admin, (tx) =>
        acceptTransfer(tx, { tenantId: TENANT_A, userId: admin, transferId: t.id }),
      ),
      asMember(TENANT_A, admin, (tx) =>
        acceptTransfer(tx, { tenantId: TENANT_A, userId: admin, transferId: t.id }),
      ),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.find((r) => r.status === 'rejected')).toMatchObject({
      reason: { code: 'not_pending' },
    });
    expect(await owners(TENANT_A)).toEqual([admin]);

    // Back to the seeded Owner, then race an accept against the Owner's cancel.
    await q(`update memberships set role = 'admin' where tenant_id = $1 and user_id = $2`, [
      TENANT_A,
      admin,
    ]);
    await q(`update memberships set role = 'owner' where tenant_id = $1 and user_id = $2`, [
      TENANT_A,
      ownerA,
    ]);
    const t2 = await dash(TENANT_A, (tx) =>
      requestTransfer(tx, { tenantId: TENANT_A, ownerId: ownerA, targetUserId: admin }),
    );
    const race = await Promise.allSettled([
      asMember(TENANT_A, admin, (tx) =>
        acceptTransfer(tx, { tenantId: TENANT_A, userId: admin, transferId: t2.id }),
      ),
      dash(TENANT_A, (tx) =>
        cancelTransfer(tx, {
          tenantId: TENANT_A,
          actorId: ownerA,
          transferId: t2.id,
          reason: 'owner',
        }),
      ),
    ]);
    expect(race.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(await owners(TENANT_A)).toHaveLength(1);
    const final = (
      await q<{ status: string }>(`select status from ownership_transfers where id = $1`, [t2.id])
    ).rows[0]!.status;
    expect(final === 'accepted' ? [admin] : [ownerA]).toEqual(await owners(TENANT_A));
  });

  it('answers owner_changed when the sender is no longer the Owner, not_admin when the target was demoted', async () => {
    const admin = await member('admin');
    const t = await dash(TENANT_A, (tx) =>
      requestTransfer(tx, { tenantId: TENANT_A, ownerId: ownerA, targetUserId: admin }),
    );
    const other = await member('admin');
    await q(`update memberships set role = 'admin' where tenant_id = $1 and user_id = $2`, [
      TENANT_A,
      ownerA,
    ]);
    await q(`update memberships set role = 'owner' where tenant_id = $1 and user_id = $2`, [
      TENANT_A,
      other,
    ]);
    await expectCode(
      asMember(TENANT_A, admin, (tx) =>
        acceptTransfer(tx, { tenantId: TENANT_A, userId: admin, transferId: t.id }),
      ),
      'owner_changed',
    );
    await q(`update memberships set role = 'admin' where tenant_id = $1 and user_id = $2`, [
      TENANT_A,
      other,
    ]);
    await q(`update memberships set role = 'owner' where tenant_id = $1 and user_id = $2`, [
      TENANT_A,
      ownerA,
    ]);
    await q(`update memberships set role = 'agent' where tenant_id = $1 and user_id = $2`, [
      TENANT_A,
      admin,
    ]);
    await expectCode(
      asMember(TENANT_A, admin, (tx) =>
        acceptTransfer(tx, { tenantId: TENANT_A, userId: admin, transferId: t.id }),
      ),
      'not_admin',
    );
  });
});

describe('decline, cancel and member changes (AC-4)', () => {
  it('a decline sets declined and alerts the old Owner', async () => {
    const admin = await member('admin');
    const t = await dash(TENANT_A, (tx) =>
      requestTransfer(tx, { tenantId: TENANT_A, ownerId: ownerA, targetUserId: admin }),
    );
    await expectCode(
      dash(TENANT_A, (tx) =>
        declineTransfer(tx, { tenantId: TENANT_A, userId: ownerA, transferId: t.id }),
      ),
      'not_found',
    );
    await dash(TENANT_A, (tx) =>
      declineTransfer(tx, { tenantId: TENANT_A, userId: admin, transferId: t.id }),
    );
    expect((await dash(TENANT_A, (tx) => ownershipState(tx, TENANT_A))).transfer).toMatchObject({
      id: t.id,
      state: 'declined',
    });
    expect(await chain(TENANT_A, 'ownership.transfer_declined')).toHaveLength(1);
    expect(await alerts(TENANT_A, 'ownership_transfer_answered')).toEqual([
      { user_id: ownerA, status: 'pending' },
    ]);
    await expectCode(
      dash(TENANT_A, (tx) =>
        declineTransfer(tx, { tenantId: TENANT_A, userId: admin, transferId: t.id }),
      ),
      'not_pending',
    );
    expect(await roleOf(TENANT_A, admin)).toBe('admin');
  });

  it("the Owner's cancel, and the target's role change or deactivation, cancel it", async () => {
    const admin = await member('admin');
    const earlier = (await chain(TENANT_A, 'ownership.transfer_cancelled')).length;
    const t = await dash(TENANT_A, (tx) =>
      requestTransfer(tx, { tenantId: TENANT_A, ownerId: ownerA, targetUserId: admin }),
    );
    const c = await dash(TENANT_A, (tx) =>
      cancelTransfer(tx, {
        tenantId: TENANT_A,
        actorId: ownerA,
        transferId: t.id,
        reason: 'owner',
      }),
    );
    expect(c?.state).toBe('cancelled');
    await expectCode(
      dash(TENANT_A, (tx) =>
        cancelTransfer(tx, {
          tenantId: TENANT_A,
          actorId: ownerA,
          transferId: t.id,
          reason: 'owner',
        }),
      ),
      'not_pending',
    );
    await expectCode(
      dash(TENANT_A, (tx) =>
        cancelTransfer(tx, {
          tenantId: TENANT_A,
          actorId: ownerA,
          transferId: randomUUID(),
          reason: 'owner',
        }),
      ),
      'not_found',
    );
    expect(await alerts(TENANT_A, 'ownership_transfer_requested')).toEqual([
      { user_id: admin, status: 'cancelled' },
    ]);

    for (const patch of [{ role: 'agent' as const }, { status: 'deactivated' as const }]) {
      await q(
        `update memberships set role = 'admin', status = 'active' where tenant_id = $1 and user_id = $2`,
        [TENANT_A, admin],
      );
      const p = await dash(TENANT_A, (tx) =>
        requestTransfer(tx, { tenantId: TENANT_A, ownerId: ownerA, targetUserId: admin }),
      );
      await updateMember(
        tdb.zone('identity'),
        { tenantId: TENANT_A, userId: ownerA, role: 'owner' },
        admin,
        patch,
      );
      expect(
        (await q(`select status, cancel_reason from ownership_transfers where id = $1`, [p.id]))
          .rows[0],
      ).toEqual({
        status: 'cancelled',
        cancel_reason: 'member_changed',
      });
    }
    expect(
      (await chain(TENANT_A, 'ownership.transfer_cancelled'))
        .slice(earlier)
        .map((e) => e.payload.reason),
    ).toEqual(['owner', 'member_changed', 'member_changed']);
  });

  it('tenant B sees none of tenant A’s transfers', async () => {
    const admin = await member('admin');
    const t = await dash(TENANT_A, (tx) =>
      requestTransfer(tx, { tenantId: TENANT_A, ownerId: ownerA, targetUserId: admin }),
    );
    expect((await dash(TENANT_B, (tx) => ownershipState(tx, TENANT_B))).transfer).toBeNull();
    await expectCode(
      dash(TENANT_B, (tx) =>
        cancelTransfer(tx, {
          tenantId: TENANT_B,
          actorId: ownerA,
          transferId: t.id,
          reason: 'owner',
        }),
      ),
      'not_found',
    );
  });
});
