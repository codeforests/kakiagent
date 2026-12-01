import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { PLAN_TIERS as CONTRACT_TIERS } from '@kaki/contracts';
import { schema } from '@kaki/db';
import { describe, expect, it } from 'vitest';
import { PLAN_FAIR_USE, PLAN_TIERS, planState, TRIAL_DAYS } from './plans.js';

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
