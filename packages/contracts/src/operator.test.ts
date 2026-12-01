import { describe, expect, it } from 'vitest';
import {
  OPS_NOTE_MAX,
  OperatorMe,
  OpsAuditEntry,
  OpsAuditQuery,
  OpsLinkBody,
  OpsPlanBody,
  OpsSecondFactorBody,
  OpsSuspendBody,
  OpsTenantDetail,
  OpsTenantPage,
  OpsTenantQuery,
  OpsUnsuspendBody,
  OpsVerifyBody,
} from './index.js';

const id = '7f1c2a8e-3b4d-4e5f-8a9b-0c1d2e3f4a5b';
const at = '2026-12-01T02:00:00.000Z';
const row = {
  id,
  name: 'Kaki Bakery',
  slug: 'kaki-bakery',
  status: 'active',
  plan: 'growth',
  planState: 'trial',
  trialEndsAt: at,
  conversationsThisMonth: 12,
  fairUse: 3000,
  spendUsd7d: 0.42,
  channels: { live: 1, offline: 0, degraded: 0 },
  lastActiveAt: null,
  createdAt: at,
};

describe('operator API contracts (FEAT-070 §3)', () => {
  it('round-trips each request body', () => {
    for (const [schema, body] of [
      [OpsLinkBody, { email: 'ops@kakiagent.test' }],
      [OpsVerifyBody, { token: 'a'.repeat(43) }],
      [OpsSecondFactorBody, { code: '123456' }],
      [OpsSecondFactorBody, { recoveryCode: 'abcde-fghjk' }],
      [OpsPlanBody, { plan: 'pro' }],
      [OpsSuspendBody, { reason: 'aup_breach', note: 'Spam reports' }],
      [OpsSuspendBody, { reason: 'security' }],
      [OpsUnsuspendBody, {}],
    ] as const)
      expect(schema.parse(body)).toEqual(body);
  });

  it('rejects bad bodies', () => {
    expect(OpsSecondFactorBody.safeParse({ code: '12345' }).success).toBe(false);
    expect(OpsSecondFactorBody.safeParse({ code: '123456', recoveryCode: 'x' }).success).toBe(
      false,
    );
    expect(OpsPlanBody.safeParse({ plan: 'enterprise' }).success).toBe(false);
    expect(OpsSuspendBody.safeParse({ reason: 'bored' }).success).toBe(false);
    expect(OpsSuspendBody.safeParse({ reason: 'other', extra: 1 }).success).toBe(false);
    expect(OpsLinkBody.safeParse({ email: 'nope' }).success).toBe(false);
  });

  it('caps the note at 500 characters', () => {
    expect(
      OpsSuspendBody.safeParse({ reason: 'other', note: 'x'.repeat(OPS_NOTE_MAX) }).success,
    ).toBe(true);
    expect(
      OpsSuspendBody.safeParse({ reason: 'other', note: 'x'.repeat(OPS_NOTE_MAX + 1) }).success,
    ).toBe(false);
    expect(OpsUnsuspendBody.safeParse({ note: 'x'.repeat(OPS_NOTE_MAX + 1) }).success).toBe(false);
  });

  it('parses the tenant query with defaults and string booleans', () => {
    expect(OpsTenantQuery.parse({})).toEqual({ sort: 'name', page: 1 });
    expect(
      OpsTenantQuery.parse({ q: ' kaki ', plan: 'trial', overFairUse: 'true', page: '3' }),
    ).toEqual({ q: 'kaki', plan: 'trial', overFairUse: true, sort: 'name', page: 3 });
    expect(OpsTenantQuery.safeParse({ q: 'x'.repeat(101) }).success).toBe(false);
    expect(OpsTenantQuery.safeParse({ sort: 'random' }).success).toBe(false);
    expect(OpsTenantQuery.safeParse({ health: 'ok' }).success).toBe(false);
  });

  it('parses responses', () => {
    expect(
      OpsTenantPage.parse({ items: [row], total: 1, page: 1, pageSize: 50 }).items,
    ).toHaveLength(1);
    const detail = {
      ...row,
      owners: [{ name: null, email: 'owner@kaki-bakery.test' }],
      members: 2,
      mfaRequired: false,
      aiPaused: false,
      planAssignedAt: null,
      planAssignedBy: null,
      suspension: { at, by: { id, name: 'Dev Operator' }, reason: 'aup_breach' },
      usage: {
        conversationsThisMonth: 12,
        conversationsLastMonth: 30,
        fairUse: 3000,
        spendUsdThisMonth: 1.2,
        spendUsd30d: 2.5,
      },
      channelList: [
        { kind: 'widget', state: 'live', health: 'ok', healthReason: null, degradedSince: null },
      ],
    };
    expect(OpsTenantDetail.parse(detail)).toEqual(detail);
    const me = {
      operator: { id, email: 'ops@kakiagent.test', name: 'Dev Operator' },
      state: 'ok',
      stepUpFresh: true,
      expiresAt: at,
    };
    expect(OperatorMe.parse(me)).toEqual(me);
    const entry = {
      seq: 7,
      at,
      actor: 'operator',
      operator: { id, name: 'Dev Operator' },
      action: 'tenant.plan_changed',
      tenant: { id, name: 'Kaki Bakery' },
      detail: { from: 'growth', to: 'pro' },
      ip: '203.0.113.5',
    };
    expect(OpsAuditEntry.parse(entry)).toEqual(entry);
    expect(OpsAuditQuery.parse({ from: '2026-12-01', cursor: '40' })).toEqual({
      from: '2026-12-01',
      cursor: 40,
    });
    expect(OpsAuditQuery.safeParse({ action: 'tenant.deleted' }).success).toBe(false);
  });
});
