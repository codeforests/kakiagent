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

/**
 * Limits per plan (DSH-04, SRS D2; FEAT-067 §3, D1, D3), mirrored by SQL `plan_limit()` in
 * migration 0066 (the test reads it). `channels` = live channels other than the widget, null =
 * all; `pages` = included pages of website sources; `files` = file, spreadsheet and chat-export
 * sources. Seats are unlimited. Conversations have the fair-use level only (`PLAN_FAIR_USE`).
 */
export const PLAN_LIMITS: Record<
  PlanTier,
  { channels: number | null; pages: number; files: number }
> = {
  starter: { channels: 1, pages: 100, files: 50 },
  growth: { channels: null, pages: 500, files: 200 },
  pro: { channels: null, pages: 2000, files: 1000 },
};

/** Plan features (SRS D2; D10): enforced by FEAT-030 and FEAT-053 through `planFeature`. */
export const PLAN_FEATURES: Record<
  PlanTier,
  { proactiveGreetings: boolean; webhooks: boolean; prioritySupport: boolean }
> = {
  starter: { proactiveGreetings: false, webhooks: false, prioritySupport: false },
  growth: { proactiveGreetings: true, webhooks: false, prioritySupport: false },
  pro: { proactiveGreetings: true, webhooks: true, prioritySupport: true },
};

export const PLAN_METRICS = ['conversations', 'pages', 'files', 'channels'] as const;
export type PlanMetric = (typeof PLAN_METRICS)[number];
export type LimitedMetric = Exclude<PlanMetric, 'conversations'>;
export type PlanFeature = keyof (typeof PLAN_FEATURES)[PlanTier];

/** Days a downgrade over the new limits waits for the Owner's choice (D4). */
export const DOWNGRADE_NOTICE_DAYS = 7;
/** Usage levels (percent) that alert the Owner once each (D8). */
export const USAGE_ALERT_LEVELS = [80, 100] as const;

/** A metric's limit on a plan; for conversations the fair-use level. Null = unlimited. */
export function planLimit(plan: PlanTier, metric: PlanMetric): number | null {
  return metric === 'conversations' ? PLAN_FAIR_USE[plan] : PLAN_LIMITS[plan][metric];
}

/** The lower of two limits, null meaning unlimited. */
export const lowerLimit = (a: number | null, b: number | null): number | null =>
  a === null ? b : b === null ? a : Math.min(a, b);

/** Whether every limited metric of `usage` fits `plan`. */
export function fitsPlan(plan: PlanTier, usage: Record<LimitedMetric, number>): boolean {
  return (['pages', 'files', 'channels'] as const).every((m) => {
    const l = PLAN_LIMITS[plan][m];
    return l === null || usage[m] <= l;
  });
}
