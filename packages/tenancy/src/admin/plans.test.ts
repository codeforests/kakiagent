import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  PLAN_CATALOGUE,
  PLAN_METRICS as CONTRACT_METRICS,
  PLAN_TIERS as CONTRACT_TIERS,
} from '@kaki/contracts';
import { schema } from '@kaki/db';
import { describe, expect, it } from 'vitest';
import {
  DOWNGRADE_NOTICE_DAYS,
  fitsPlan,
  lowerLimit,
  PLAN_FAIR_USE,
  PLAN_FEATURES,
  PLAN_LIMITS,
  PLAN_METRICS,
  PLAN_TIERS,
  planLimit,
  planState,
  TRIAL_DAYS,
  USAGE_ALERT_LEVELS,
} from './plans.js';

const created = new Date('2026-11-01T04:00:00Z');
const day = (n: number) => new Date(created.getTime() + n * 86_400_000);

describe('planState (FEAT-070 §5.2)', () => {
  it('is a trial for 14 days, then trial_ended, until a plan is assigned', () => {
    const t = { plan: 'growth' as const, planAssignedAt: null, createdAt: created };
    expect(TRIAL_DAYS).toBe(14);
    expect(planState(t, day(13))).toEqual({ state: 'trial', trialEndsAt: day(14) });
    expect(planState(t, new Date(day(14).getTime() - 1)).state).toBe('trial');
    expect(planState(t, day(14)).state).toBe('trial_ended');
    expect(planState(t, day(15))).toEqual({ state: 'trial_ended', trialEndsAt: day(14) });
  });

  it('is assigned once an operator assigns a plan, whatever the date', () => {
    const t = { plan: 'starter' as const, planAssignedAt: day(3), createdAt: created };
    expect(planState(t, day(5))).toEqual({ state: 'assigned', trialEndsAt: null });
    expect(planState(t, day(30)).state).toBe('assigned');
  });
});

describe('plan tiers and fair use', () => {
  it('match the contracts, the schema and the migration', () => {
    expect([...PLAN_TIERS]).toEqual([...CONTRACT_TIERS]);
    expect([...PLAN_TIERS]).toEqual([...schema.PLAN_TIERS]);
    const sqlText = readFileSync(
      fileURLToPath(new URL('../../../db/drizzle/0063_operator_console.sql', import.meta.url)),
      'utf8',
    );
    const m = /CREATE FUNCTION ops_fair_use[\s\S]*?SELECT CASE plan (.*?) END/.exec(sqlText);
    expect(m).not.toBeNull();
    const fromSql = Object.fromEntries(
      [...m![1]!.matchAll(/WHEN '(\w+)' THEN (\d+)/g)].map((x) => [x[1], Number(x[2])]),
    );
    expect(fromSql).toEqual(PLAN_FAIR_USE);
  });
});

describe('plan limits and features (FEAT-067 §3, SRS D2)', () => {
  it("match the contracts' PLAN_CATALOGUE the dashboard's comparison reads", () => {
    for (const tier of PLAN_TIERS)
      expect(PLAN_CATALOGUE[tier]).toEqual({
        ...PLAN_LIMITS[tier],
        fairUse: PLAN_FAIR_USE[tier],
        ...PLAN_FEATURES[tier],
      });
  });
  it('hold the D2 numbers and features', () => {
    expect(PLAN_LIMITS).toEqual({
      starter: { channels: 1, pages: 100, files: 50 },
      growth: { channels: null, pages: 500, files: 200 },
      pro: { channels: null, pages: 2000, files: 1000 },
    });
    expect(PLAN_FEATURES.starter).toEqual({
      proactiveGreetings: false,
      webhooks: false,
      prioritySupport: false,
    });
    expect(PLAN_FEATURES.growth.proactiveGreetings).toBe(true);
    expect(PLAN_FEATURES.growth.webhooks).toBe(false);
    expect(PLAN_FEATURES.pro).toEqual({
      proactiveGreetings: true,
      webhooks: true,
      prioritySupport: true,
    });
    expect(DOWNGRADE_NOTICE_DAYS).toBe(7);
    expect([...USAGE_ALERT_LEVELS]).toEqual([80, 100]);
    expect([...PLAN_METRICS]).toEqual([...CONTRACT_METRICS]);
    expect([...PLAN_METRICS]).toEqual([...schema.PLAN_METRICS]);
  });

  it('match plan_limit() in migration 0066', () => {
    const sqlText = readFileSync(
      fileURLToPath(new URL('../../../db/drizzle/0066_plans_limits.sql', import.meta.url)),
      'utf8',
    );
    const body = /CREATE FUNCTION plan_limit[\s\S]*?END \$\$/.exec(sqlText)?.[0];
    expect(body).toBeDefined();
    for (const metric of PLAN_METRICS) {
      const line = new RegExp(`WHEN '${metric}' THEN CASE p_plan (.*?) END`).exec(body!)?.[1];
      expect(line, metric).toBeDefined();
      const named = Object.fromEntries(
        [...line!.matchAll(/WHEN '(\w+)' THEN (\d+)/g)].map((x) => [x[1], Number(x[2])]),
      );
      const otherwise = /ELSE NULL/.test(line!) ? null : undefined;
      for (const plan of PLAN_TIERS) {
        expect(named[plan] ?? otherwise ?? null, `${plan}.${metric}`).toBe(planLimit(plan, metric));
      }
    }
  });

  it('lowerLimit treats null as unlimited; fitsPlan checks every limited metric', () => {
    expect(lowerLimit(null, 50)).toBe(50);
    expect(lowerLimit(200, 50)).toBe(50);
    expect(lowerLimit(null, null)).toBeNull();
    expect(fitsPlan('starter', { pages: 100, files: 50, channels: 1 })).toBe(true);
    expect(fitsPlan('starter', { pages: 100, files: 51, channels: 1 })).toBe(false);
    expect(fitsPlan('growth', { pages: 10, files: 10, channels: 5 })).toBe(true);
  });
});
