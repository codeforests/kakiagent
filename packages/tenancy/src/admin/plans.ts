/**
 * Plans (DSH-04, SRS D2/D6/D10; FEAT-070 §5.2, D7), without Zod so the API, the console and
 * FEAT-067's limits share one source. A tenant is on a trial until an operator assigns a plan:
 * 14 days of Growth, then Growth until assigned.
 */
export const PLAN_TIERS = ['starter', 'growth', 'pro'] as const;
export type PlanTier = (typeof PLAN_TIERS)[number];

/** Conversations a month per plan (SRS D6); mirrored by `ops_fair_use()` in migration 0063. */
export const PLAN_FAIR_USE: Record<PlanTier, number> = {
  starter: 1000,
  growth: 3000,
  pro: 10000,
};

export const TRIAL_DAYS = 14;
const DAY_MS = 86_400_000;

export type PlanState = 'trial' | 'trial_ended' | 'assigned';

export function planState(
  t: { plan: PlanTier; planAssignedAt: Date | null; createdAt: Date },
  now: Date,
): { state: PlanState; trialEndsAt: Date | null } {
  if (t.planAssignedAt) return { state: 'assigned', trialEndsAt: null };
  const trialEndsAt = new Date(t.createdAt.getTime() + TRIAL_DAYS * DAY_MS);
  return { state: now < trialEndsAt ? 'trial' : 'trial_ended', trialEndsAt };
}
