import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  DowngradePreview,
  DowngradeSelectionBody,
  Me,
  OpsAuditDetail,
  OpsPlanPreview,
  OpsTenantDetail,
  OverLimitError,
  PLAN_METRICS,
  PlanLimitError,
  PlanView,
  ResumeBody,
} from './index.js';

const id = '7f1c2a8e-3b4d-4e5f-8a9b-0c1d2e3f4a5b';
const at = '2026-12-23T02:00:00.000Z';
const migration = readFileSync(
  fileURLToPath(new URL('../../db/drizzle/0066_plans_limits.sql', import.meta.url)),
  'utf8',
);
const pending = {
  id,
  from: 'growth',
  to: 'starter',
  effectiveAt: at,
  chosenAt: null,
  chosenBy: null,
  version: 1,
};

describe('plans and usage contracts (FEAT-067 §3)', () => {
  it('metrics match the plan_usage_alerts check in 0066', () => {
    const m =
      /plan_usage_alerts_metric_ck" CHECK \("plan_usage_alerts"\."metric" in \(([^)]*)\)/.exec(
        migration,
      );
    expect(m?.[1]?.split(', ').map((x) => x.replaceAll("'", ''))).toEqual([...PLAN_METRICS]);
  });

  it('PlanView round-trips with null channel limit and conversations as fair use', () => {
    const v = {
      plan: 'growth',
      state: 'trial',
      trialEndsAt: at,
      limits: { channels: null, pages: 500, files: 200 },
      features: { proactiveGreetings: true, webhooks: false, prioritySupport: false },
      usage: {
        conversations: { used: 12, limit: 3000 },
        pages: { used: 60, limit: 500 },
        files: { used: 3, limit: 200 },
        channels: { used: 1, limit: null },
      },
      periodStart: '2026-11-30T16:00:00.000Z',
      pending,
      paused: {
        sources: [{ id, kind: 'website', name: 'kakibakery.test', pages: 40, pausedAt: at }],
        channels: [{ id, kind: 'telegram', pausedAt: at }],
      },
      contact: null,
      canChoose: true,
    };
    expect(PlanView.parse(v)).toEqual(v);
    expect(() => PlanView.parse({ ...v, plan: 'trial' })).toThrow();
  });

  it('error shapes: plan_limit (409) and over_limit (422)', () => {
    const e = { error: 'plan_limit', metric: 'files', limit: 50, used: 50, plan: 'starter' };
    expect(PlanLimitError.parse(e)).toEqual(e);
    expect(() => PlanLimitError.parse({ ...e, metric: 'conversations' })).toThrow();
    const o = { error: 'over_limit', metric: 'pages', limit: 100, keep: 130 };
    expect(OverLimitError.parse(o)).toEqual(o);
  });

  it('selection, resume and preview bodies are strict', () => {
    expect(
      DowngradeSelectionBody.parse({ keepSourceIds: [id], keepChannelIds: [], version: 2 }),
    ).toEqual({ keepSourceIds: [id], keepChannelIds: [], version: 2 });
    expect(() =>
      DowngradeSelectionBody.parse({ keepSourceIds: [], keepChannelIds: [], version: 1, x: 1 }),
    ).toThrow();
    expect(() => ResumeBody.parse({ kind: 'fact', id })).toThrow();
    const p = {
      to: 'starter',
      limits: { channels: 1, pages: 100, files: 50 },
      sources: [
        { id, kind: 'file', name: 'menu.pdf', pages: 0, factsCount: 4, createdAt: at, keep: false },
      ],
      channels: [{ id, kind: 'email', state: 'live', keep: true }],
      keep: { pages: 0, files: 0, channels: 1 },
      fits: true,
    };
    expect(DowngradePreview.parse(p)).toEqual(p);
  });

  it('Me.tenant.plan defaults to null for earlier payloads; ops carry the pending downgrade', () => {
    const me = Me.parse({
      user: { id, email: 'o@example.test', displayName: null },
      role: 'owner',
      tenant: { id, name: 'Kaki', status: 'active' },
      canApprove: true,
      canReassign: true,
    });
    expect(me.tenant?.plan).toBeNull();
    const withPlan = Me.parse({
      user: { id, email: 'o@example.test', displayName: null },
      role: 'owner',
      tenant: {
        id,
        name: 'Kaki',
        status: 'active',
        plan: {
          tier: 'growth',
          state: 'assigned',
          trialEndsAt: null,
          pending: { to: 'starter', effectiveAt: at },
        },
      },
      canApprove: true,
      canReassign: true,
    });
    expect(withPlan.tenant?.plan?.pending?.to).toBe('starter');
    expect(OpsTenantDetail.shape.pendingDowngrade.parse(pending)).toEqual(pending);
    expect(OpsAuditDetail.parse({ from: 'growth', to: 'starter', pending: true }).pending).toBe(
      true,
    );
    const pv = {
      plan: 'starter',
      fits: false,
      over: { files: { used: 60, limit: 50 } },
      effectiveAt: at,
    };
    expect(OpsPlanPreview.parse(pv)).toEqual(pv);
  });
});
