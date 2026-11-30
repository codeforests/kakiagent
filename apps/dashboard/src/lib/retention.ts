import {
  RETENTION_DEFAULT_MONTHS,
  RETENTION_MONTHS,
  RETENTION_PREVIEW_CAP,
  type RetentionMonths,
  type RetentionPreview,
  type RetentionSettings,
} from '@kaki/contracts';
import { useQuery } from '@tanstack/react-query';
import { api, ApiError } from './api.ts';

/**
 * Retention settings (SCR-APP-047 "How long we keep data"; FEAT-059 ui-design): the period
 * words, the last and next clean-up texts, the shortening check and the queries.
 */

export const RETENTION_KEY = ['retention'] as const;

/** "6 months", "1 year", "18 months", "2 years"; the same words as the hosted notice. */
export function periodText(months: number): string {
  if (months % 12 === 0) return months === 12 ? '1 year' : `${months / 12} years`;
  return `${months} months`;
}

/** An option's label: the default period says so. */
export const periodLabel = (months: number) =>
  months === RETENTION_DEFAULT_MONTHS ? `${periodText(months)} (default)` : periodText(months);

export const PERIOD_OPTIONS = RETENTION_MONTHS.map((m) => ({ value: m, label: periodLabel(m) }));

export interface RetentionDraft {
  conversationMonths: RetentionMonths;
  leadMonths: RetentionMonths;
}

/** Any period shorter than the saved one: the save needs the confirm and a fresh sign-in. */
export const isShorter = (saved: RetentionDraft, draft: RetentionDraft) =>
  draft.conversationMonths < saved.conversationMonths || draft.leadMonths < saved.leadMonths;

export const sameRetention = (a: RetentionDraft, b: RetentionDraft) =>
  a.conversationMonths === b.conversationMonths && a.leadMonths === b.leadMonths;

const plural = (n: number, one: string, many: string) =>
  `${n.toLocaleString('en-SG')} ${n === 1 ? one : many}`;

const DAY = new Intl.DateTimeFormat('en-SG', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  timeZone: 'Asia/Singapore',
});
const DAY_MONTH = new Intl.DateTimeFormat('en-SG', {
  day: 'numeric',
  month: 'short',
  timeZone: 'Asia/Singapore',
});

/** "Last clean-up": what the last run deleted, nothing, or never run. */
export function lastRunText(lastRun: RetentionSettings['lastRun']): string {
  if (!lastRun) return 'Not run yet';
  const day = DAY.format(new Date(`${lastRun.on}T12:00:00+08:00`));
  const { conversations, leads, contacts } = lastRun.counts;
  if (conversations + leads + contacts === 0) return `${day}: nothing was old enough to delete`;
  return `${day}: ${plural(conversations, 'conversation', 'conversations')}, ${plural(
    leads,
    'lead',
    'leads',
  )}, ${plural(contacts, 'contact', 'contacts')} deleted`;
}

/** "Next clean-up": in progress while a run is unfinished, tonight, or a date. */
export function nextRunText(
  settings: Pick<RetentionSettings, 'lastRun' | 'nextRunAt'>,
  now: Date = new Date(),
): string {
  const next = new Date(settings.nextRunAt);
  if (settings.lastRun?.complete === false || next.getTime() <= now.getTime()) return 'In progress';
  if (next.getTime() - now.getTime() <= 24 * 3600_000) return 'Tonight at 3:00 am';
  return `${DAY_MONTH.format(next)} at 3:00 am`;
}

const countText = (n: number, capped: boolean, one: string, many: string) =>
  capped && n >= RETENTION_PREVIEW_CAP
    ? `more than ${RETENTION_PREVIEW_CAP.toLocaleString('en-SG')} ${many}`
    : plural(n, one, many);

/** The confirm dialog's body for a shortening save; `null` when the preview failed. */
export function confirmText(preview: RetentionPreview | null): string {
  if (!preview)
    return "We couldn't count what would be deleted. Data older than the new periods will be deleted tonight.";
  if (preview.conversations === 0 && preview.leads === 0)
    return 'Nothing is old enough to delete yet. Older data will be deleted as it ages.';
  return `At tonight's clean-up we'll delete ${countText(
    preview.conversations,
    preview.capped,
    'conversation',
    'conversations',
  )} and ${countText(
    preview.leads,
    preview.capped,
    'lead',
    'leads',
  )} older than the new periods, and contacts left with no conversations or leads. Deleted data can't be recovered.`;
}

/** The card's save failure: `reload` for a stale version, otherwise `retry`. */
export const saveFailureOf = (err: unknown): 'reload' | 'retry' =>
  err instanceof ApiError && err.code === 'state_changed' ? 'reload' : 'retry';

export function useRetention() {
  return useQuery({
    queryKey: RETENTION_KEY,
    queryFn: api.retentionSettings,
    retry: (n, err) => !(err instanceof ApiError) && n < 1,
  });
}

export function useRetentionPreview(draft: RetentionDraft, enabled: boolean) {
  return useQuery({
    queryKey: [...RETENTION_KEY, 'preview', draft.conversationMonths, draft.leadMonths],
    queryFn: () => api.retentionPreview(draft.conversationMonths, draft.leadMonths),
    enabled,
    retry: false,
    staleTime: 0,
    gcTime: 0,
  });
}
