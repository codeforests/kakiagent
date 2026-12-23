/** Tenant administration (DSH-06; FEAT-070 §5.2, §5.5; AC-6, AC-7, AC-8). */
import { withTenant } from '@kaki/db';
import { startTestDatabase, TENANT_A, TENANT_B, type TestDatabase } from '@kaki/db/testing';
import { verifyChain } from '@kaki/governance';
import { addOperator } from '@kaki/identity/operators';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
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
} from '../src/admin/index.js';
import { visitorTenantState } from '../src/index.js';

let tdb: TestDatabase;
let owner: pg.Client;
let op: string;
const IP = '203.0.113.7';

beforeAll(async () => {
  tdb = await startTestDatabase();
  owner = new pg.Client({ connectionString: tdb.ownerUrl });
  await owner.connect();
  op = (await addOperator(tdb.zone('operator'), 'ops@kakiagent.test', 'Ops One')).id;
});

afterAll(async () => {
  await owner?.end();
  await tdb?.stop();
});

beforeEach(async () => {
  await owner.query(
    `update tenants set plan = 'growth', plan_assigned_at = null, plan_assigned_by = null,
       status = 'active', suspended_at = null, suspended_by = null, suspend_reason = null`,
  );
});

const chain = async (tenantId: string, action: string) =>
  (
    await owner.query(
      `select actor_type, actor_ref, payload from audit_entries
        where tenant_id = $1 and event_type = $2 order by seq`,
      [tenantId, action],
    )
  ).rows;
const opsAudit = async (action: string) =>
  (
    await owner.query(
      `select actor, operator_id, target_tenant_id, detail, host(ip) as ip from operator_audit
        where action = $1 order by seq`,
      [action],
    )
  ).rows;
const actor = () => ({ operatorId: op, ip: IP });

describe('plan changes (AC-6)', () => {
  it('write the columns and both logs together; the same plan again is same_plan', async () => {
    const { detail, applied } = await changePlan(tdb.zone('operator'), TENANT_B, 'pro', actor());
    expect(applied).toBe(true);
    expect(detail).toMatchObject({
      id: TENANT_B,
      plan: 'pro',
      planState: 'assigned',
      trialEndsAt: null,
      fairUse: 10000,
      planAssignedBy: { id: op, name: 'Ops One' },
    });
    expect(await chain(TENANT_B, 'plan.changed')).toEqual([
      { actor_type: 'operator', actor_ref: op, payload: { from: 'growth', to: 'pro' } },
    ]);
    expect(await opsAudit('tenant.plan_changed')).toEqual([
      {
        actor: 'operator',
        operator_id: op,
        target_tenant_id: TENANT_B,
        detail: { from: 'growth', to: 'pro' },
        ip: IP,
      },
    ]);
    await expect(changePlan(tdb.zone('operator'), TENANT_B, 'pro', actor())).rejects.toThrow(
      SamePlanError,
    );
    expect((await verifyChain(tdb.zone('dashboard'), TENANT_B)).ok).toBe(true);
  });

  it('assigning the trial plan (growth) to an unassigned tenant is a change', async () => {
    const { detail: d } = await changePlan(tdb.zone('operator'), TENANT_A, 'growth', actor());
    expect(d).toMatchObject({ plan: 'growth', planState: 'assigned' });
  });

  it('rolls back the columns and the chain entry when the operator audit fails', async () => {
    await owner.query(`create function fail_plan_audit() returns trigger language plpgsql as $$
        begin raise exception 'forced'; end $$`);
    await owner.query(`create trigger fail_plan_audit before insert on operator_audit for each row
        when (new.action = 'tenant.plan_changed') execute function fail_plan_audit()`);
    const before = (await chain(TENANT_A, 'plan.changed')).length;
    try {
      await expect(
        changePlan(tdb.zone('operator'), TENANT_A, 'starter', actor()),
      ).rejects.toThrow();
    } finally {
      await owner.query(`drop trigger fail_plan_audit on operator_audit`);
      await owner.query(`drop function fail_plan_audit()`);
    }
    const { rows } = await owner.query(`select plan, plan_assigned_at from tenants where id = $1`, [
      TENANT_A,
    ]);
    expect(rows).toEqual([{ plan: 'growth', plan_assigned_at: null }]);
    expect(await chain(TENANT_A, 'plan.changed')).toHaveLength(before);
  });

  it('an unknown or malformed tenant is not found', async () => {
    for (const id of ['00000000-0000-4000-8000-00000000dead', 'nope'])
      await expect(changePlan(tdb.zone('operator'), id, 'pro', actor())).rejects.toThrow(
        TenantNotFoundError,
      );
    await expect(
      tenantDetail(tdb.zone('operator'), '00000000-0000-4000-8000-00000000dead'),
    ).rejects.toThrow(TenantNotFoundError);
  });
});

describe('suspension (AC-7, AC-8)', () => {
  it('suspends with reason and note; the note stays out of the tenant chain', async () => {
    const d = await suspendTenant(
      tdb.zone('operator'),
      TENANT_B,
      { reason: 'aup_breach', note: 'Spam campaign reported by Ken' },
      actor(),
    );
    expect(d).toMatchObject({
      status: 'suspended',
      suspension: { by: { id: op, name: 'Ops One' }, reason: 'aup_breach' },
    });
    expect(await chain(TENANT_B, 'tenant.suspended')).toEqual([
      { actor_type: 'operator', actor_ref: op, payload: { reason: 'aup_breach' } },
    ]);
    const { rows } = await owner.query(
      `select count(*)::int as n from audit_entries where tenant_id = $1 and payload::text like '%Spam%'`,
      [TENANT_B],
    );
    expect(rows[0].n).toBe(0);
    expect((await opsAudit('tenant.suspended')).at(-1)).toMatchObject({
      target_tenant_id: TENANT_B,
      detail: { reason: 'aup_breach', note: 'Spam campaign reported by Ken' },
    });

    // The send gate's state sees it; the kill switch is untouched (D8).
    const state = await withTenant(tdb.zone('visitor'), TENANT_B, (tx) => visitorTenantState(tx));
    expect(state).toMatchObject({ suspended: true, aiPaused: false });

    await expect(
      suspendTenant(tdb.zone('operator'), TENANT_B, { reason: 'other' }, actor()),
    ).rejects.toThrow(AlreadySuspendedError);

    const back = await unsuspendTenant(tdb.zone('operator'), TENANT_B, {}, actor());
    expect(back).toMatchObject({ status: 'active', suspension: null });
    expect(await chain(TENANT_B, 'tenant.unsuspended')).toEqual([
      { actor_type: 'operator', actor_ref: op, payload: {} },
    ]);
    expect((await opsAudit('tenant.unsuspended')).at(-1)).toMatchObject({ detail: {} });
    await expect(unsuspendTenant(tdb.zone('operator'), TENANT_B, {}, actor())).rejects.toThrow(
      NotSuspendedError,
    );
    const after = await withTenant(tdb.zone('visitor'), TENANT_B, (tx) => visitorTenantState(tx));
    expect(after?.suspended).toBe(false);
    expect((await verifyChain(tdb.zone('dashboard'), TENANT_B)).ok).toBe(true);
  });

  it('the operator zone reads only its granted tenant columns', async () => {
    await expect(
      withTenant(tdb.zone('operator'), TENANT_A, (tx) =>
        tx.execute(`select name from tenants` as never),
      ),
    ).rejects.toMatchObject({ cause: { code: '42501' } });
  });
});

describe('cross-tenant reads (AC-6)', () => {
  it('list filters, sorts and pages; detail has owners and usage, no content', async () => {
    await changePlan(tdb.zone('operator'), TENANT_A, 'starter', actor());
    await suspendTenant(tdb.zone('operator'), TENANT_B, { reason: 'security' }, actor());
    const op_ = tdb.zone('operator');
    const all = await listTenants(op_, { sort: 'name', page: 1 });
    expect(all.total).toBeGreaterThanOrEqual(2);
    expect(all.pageSize).toBe(50);
    expect(all.items.map((t) => t.id)).toEqual(expect.arrayContaining([TENANT_A, TENANT_B]));
    expect((await listTenants(op_, { plan: 'starter', sort: 'name', page: 1 })).items).toEqual([
      expect.objectContaining({ id: TENANT_A, plan: 'starter', planState: 'assigned' }),
    ]);
    const trial = await listTenants(op_, { plan: 'trial', sort: 'name', page: 1 });
    expect(trial.items.map((t) => t.id)).toContain(TENANT_B);
    expect(trial.items.find((t) => t.id === TENANT_B)?.trialEndsAt).not.toBeNull();
    expect(
      (await listTenants(op_, { state: 'suspended', sort: 'name', page: 1 })).items.map(
        (t) => t.id,
      ),
    ).toEqual([TENANT_B]);
    const name = all.items.find((t) => t.id === TENANT_A)!.name;
    expect(
      (await listTenants(op_, { q: name.slice(1, 5).toUpperCase(), sort: 'name', page: 1 })).items,
    ).toEqual([expect.objectContaining({ id: TENANT_A })]);
    expect((await listTenants(op_, { sort: 'name', page: 2 })).items).toEqual([]);

    const d = await tenantDetail(op_, TENANT_A);
    expect(d.owners.length).toBeGreaterThanOrEqual(1);
    expect(Object.keys(d.owners[0]!).sort()).toEqual(['email', 'name']);
    expect(d.owners[0]!.email).toMatch(/@/);
    expect(d.usage).toMatchObject({ fairUse: 1000 });
    expect(Object.keys(d).sort()).toEqual(
      [
        'aiPaused',
        'channelList',
        'channels',
        'conversationsThisMonth',
        'createdAt',
        'deletion',
        'fairUse',
        'id',
        'lastActiveAt',
        'members',
        'mfaRequired',
        'name',
        'owners',
        // FEAT-067 §3.
        'pendingDowngrade',
        'plan',
        'planAssignedAt',
        'planAssignedBy',
        'planState',
        'slug',
        'spendUsd7d',
        'status',
        'suspension',
        'trialEndsAt',
        'usage',
      ].sort(),
    );
  });
});
