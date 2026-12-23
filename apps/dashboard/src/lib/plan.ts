import {
  PLAN_CATALOGUE,
  PlanLimitError,
  type DowngradePreview,
  type LimitedMetric,
  type PlanLimits,
  type PlanTier,
  type PlanView,
} from '@kaki/contracts';
import { useQuery } from '@tanstack/react-query';
import { api, ApiError } from './api.ts';
import { dateText } from './ownership.ts';

/**
 * Plan and usage (SCR-APP-046, banner 2, the upgrade prompt and "Paused" chips; DSH-04, DSH-07,
 * DSH-08; FEAT-067 ui-design): queries and the pure texts. Dates "30 Dec 2026" (SGT), numbers
 * with thousands separators.
 */

export const PLAN_KEY = ['plan'] as const;
export const DOWNGRADE_KEY = ['plan-downgrade'] as const;

const noRetryOnApi = (n: number, err: unknown) => !(err instanceof ApiError) && n < 1;

/** `GET /plan` (Owner and Admin; Agents get 403, so callers pass `enabled` for managers). */
export function usePlan(enabled = true) {
  return useQuery({ queryKey: PLAN_KEY, queryFn: api.plan, enabled, retry: noRetryOnApi });
}

export function useDowngrade(enabled: boolean) {
  return useQuery({
    queryKey: DOWNGRADE_KEY,
    queryFn: api.downgradePreview,
    enabled,
    retry: noRetryOnApi,
  });
}

export { dateText };

const COUNT = new Intl.NumberFormat('en-SG');
/** "1,000". */
export const count = (n: number) => COUNT.format(n);

export const TIER_NAME: Record<PlanTier, string> = {
  starter: 'Starter',
  growth: 'Growth',
  pro: 'Pro',
};
export const PLAN_TIER_ORDER: readonly PlanTier[] = ['starter', 'growth', 'pro'];

export const CHANNEL_NAME: Record<string, string> = {
  widget: 'Website chat',
  email: 'Email',
  telegram: 'Telegram',
  messenger: 'Messenger',
  instagram: 'Instagram',
  whatsapp: 'WhatsApp',
};
export const channelName = (kind: string) => CHANNEL_NAME[kind] ?? kind;

export const SOURCE_KIND_NAME: Record<string, string> = {
  website: 'Website',
  file: 'File',
  spreadsheet: 'Spreadsheet',
  chat: 'Chat export',
};
export const sourceKindName = (kind: string) => SOURCE_KIND_NAME[kind] ?? kind;

/** Files, spreadsheets and chat exports count toward the file limit; websites toward pages. */
export const isFileKind = (kind: string) =>
  kind === 'file' || kind === 'spreadsheet' || kind === 'chat';

const METRIC_NAME: Record<LimitedMetric, string> = {
  pages: 'pages',
  files: 'files',
  channels: 'other channels',
};

/** The `plan_limit` body of a 409, or null. */
export function planLimitOf(err: unknown): PlanLimitError | null {
  if (!(err instanceof ApiError) || err.code !== 'plan_limit') return null;
  const parsed = PlanLimitError.safeParse({ ...err.details, error: 'plan_limit' });
  return parsed.success ? parsed.data : null;
}

/** The upgrade prompt's text (ui-design `PlanLimitPrompt`). */
export function limitPromptText(l: Omit<PlanLimitError, 'error'>): string {
  const plan = TIER_NAME[l.plan];
  if (l.metric === 'files')
    return `Your ${plan} plan includes ${count(l.limit)} files, and you've used them all.`;
  if (l.metric === 'pages') {
    const left = l.limit - l.used;
    if (left > 0)
      return `Only ${count(left)} pages left on your ${plan} plan; this website will be read up to ${count(left)} pages.`;
    return `Your ${plan} plan includes ${count(l.limit)} website pages, and you've used them all.`;
  }
  return `Your ${plan} plan includes ${count(l.limit)} channel besides your website chat. Take another channel offline first, or ask us to change your plan.`;
}

/** A limited metric's state from `GET /plan`, for prompting before the action; null = room. */
export function limitReached(
  view: PlanView | undefined,
  metric: LimitedMetric,
): Omit<PlanLimitError, 'error'> | null {
  if (!view) return null;
  const { used, limit } = view.usage[metric];
  if (limit === null || used < limit) return null;
  return { metric, used, limit, plan: view.plan };
}

/** Pages short of a website's ceiling: the "only n left" prompt (room > 0 but small). */
export function pagesShort(
  view: PlanView | undefined,
  pageCeiling: number | null | undefined,
): Omit<PlanLimitError, 'error'> | null {
  if (!view || pageCeiling == null) return null;
  const { used, limit } = view.usage.pages;
  if (limit === null || used >= limit || limit - used >= pageCeiling) return null;
  return { metric: 'pages', used, limit, plan: view.plan };
}

export type KeepTotals = Record<LimitedMetric, number>;

/** The chooser's live totals for a selection (pages from websites, files from file kinds). */
export function keepTotals(
  preview: Pick<DowngradePreview, 'sources' | 'channels'>,
  sources: ReadonlySet<string>,
  channels: ReadonlySet<string>,
): KeepTotals {
  let pages = 0;
  let files = 0;
  for (const s of preview.sources) {
    if (!sources.has(s.id)) continue;
    if (isFileKind(s.kind)) files++;
    else pages += s.pages;
  }
  const kept = preview.channels.filter((c) => channels.has(c.id) && c.state === 'live').length;
  return { pages, files, channels: kept };
}

export type OverKeep = { metric: LimitedMetric; n: number; limit: number };

/** The first metric a selection passes, or null when it fits. */
export function overOf(t: KeepTotals, limits: PlanLimits): OverKeep | null {
  for (const metric of ['pages', 'files', 'channels'] as const) {
    const limit = limits[metric];
    if (limit !== null && t[metric] > limit) return { metric, n: t[metric], limit };
  }
  return null;
}

const ofLimit = (n: number, l: number | null) =>
  l === null ? count(n) : `${count(n)} of ${count(l)}`;

/** "Keeping 80 of 100 pages · 12 of 50 files · 1 of 1 other channels". */
export const totalsText = (t: KeepTotals, limits: PlanLimits) =>
  `Keeping ${ofLimit(t.pages, limits.pages)} pages · ${ofLimit(t.files, limits.files)} files · ${ofLimit(t.channels, limits.channels)} other channels`;

/** "Too many kept: pages 120 of 100." */
export const overText = (o: OverKeep) =>
  `Too many kept: ${METRIC_NAME[o.metric]} ${count(o.n)} of ${count(o.limit)}.`;

/** The `over_limit` 422 body as an `OverKeep`, or null. */
export function overLimitOf(err: unknown): OverKeep | null {
  if (!(err instanceof ApiError) || err.code !== 'over_limit') return null;
  const { metric, limit, keep } = err.details as Record<string, unknown>;
  if (metric !== 'pages' && metric !== 'files' && metric !== 'channels') return null;
  return { metric, n: Number(keep), limit: Number(limit) };
}

const DAY_MS = 86_400_000;

type MePlan = {
  tier: PlanTier;
  state: 'trial' | 'trial_ended' | 'assigned';
  trialEndsAt: string | null;
  pending: { to: PlanTier; effectiveAt: string } | null;
};

export type PlanBanner = {
  kind: 'pending' | 'ending' | 'ended';
  tone: 'warning' | 'info';
  text: string;
  action: string;
  dismissible: boolean;
};

/** Banner 2 (Owner and Admin): pending downgrade, else trial ending (≤ 3 days), else ended. */
export function planBanner(
  plan: MePlan | null | undefined,
  owner: boolean,
  now: Date,
): PlanBanner | null {
  if (!plan) return null;
  if (plan.pending)
    return {
      kind: 'pending',
      tone: 'warning',
      text: `Your plan changes to ${TIER_NAME[plan.pending.to]} on ${dateText(plan.pending.effectiveAt)}.${owner ? ' Choose what stays on.' : ''}`,
      action: owner ? 'Choose' : 'See plan',
      dismissible: false,
    };
  if (plan.state === 'trial' && plan.trialEndsAt) {
    const left = new Date(plan.trialEndsAt).getTime() - now.getTime();
    if (left > 0 && left <= 3 * DAY_MS)
      return {
        kind: 'ending',
        tone: 'info',
        text: `Your trial ends on ${dateText(plan.trialEndsAt)}. You'll stay on Growth until we set your plan.`,
        action: 'See plan',
        dismissible: true,
      };
    return null;
  }
  if (plan.state === 'trial_ended')
    return {
      kind: 'ended',
      tone: 'info',
      text: "Your trial has ended. You're on Growth until we set your plan.",
      action: 'See plan',
      dismissible: true,
    };
  return null;
}

/** Paused source and channel IDs with their dates, for the "Paused" chips. */
export function pausedMaps(view: PlanView | undefined) {
  return {
    sources: new Map(view?.paused.sources.map((s) => [s.id, s.pausedAt]) ?? []),
    channels: new Map(view?.paused.channels.map((c) => [c.id, c.pausedAt]) ?? []),
  };
}

/** Comparison rows (card 3): label and each plan's cell; booleans render ✓ / —. */
export const COMPARE_ROWS: readonly {
  label: string;
  cell: (t: PlanTier) => string | boolean;
}[] = [
  {
    label: 'Other channels',
    cell: (t) => {
      const c = PLAN_CATALOGUE[t].channels;
      return c === null ? 'All' : count(c);
    },
  },
  { label: 'Website pages', cell: (t) => count(PLAN_CATALOGUE[t].pages) },
  { label: 'Files', cell: (t) => count(PLAN_CATALOGUE[t].files) },
  { label: 'Conversations (fair use)', cell: (t) => `${count(PLAN_CATALOGUE[t].fairUse)} a month` },
  { label: 'Proactive greetings', cell: (t) => PLAN_CATALOGUE[t].proactiveGreetings },
  { label: 'Outbound webhooks', cell: (t) => PLAN_CATALOGUE[t].webhooks },
  { label: 'Priority support', cell: (t) => PLAN_CATALOGUE[t].prioritySupport },
];

/** The SGT month's start, "1 Dec", for the conversations caption. */
export function periodText(iso: string): string {
  return dateText(iso).replace(/ \d{4}$/, '');
}

/** Error texts for the plan page's actions. */
export function planErrorText(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.code === 'state_changed')
      return 'The plan change was updated by someone else. Check the choice again.';
    if (err.code === 'no_pending_downgrade') return 'There is no plan change waiting any more.';
    if (err.code === 'plan_limit')
      return 'Your plan has no room. Pause or delete something, or ask us to change your plan.';
    if (err.code === 'not_paused') return "It isn't paused any more.";
  }
  return "That didn't work. Check your connection and try again.";
}
