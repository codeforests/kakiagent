import type { AnalyticsQuery, AnalyticsView } from '@kaki/contracts';
import { useQuery } from '@tanstack/react-query';
import { api } from './api.ts';
import { save } from './download.ts';

/**
 * Insights (SCR-APP-034; DSH-02, APR-05; FEAT-066 ui-design): the query and the pure display
 * rules. Dates are Singapore calendar days as plain `YYYY-MM-DD` strings; the server applies SGT
 * (design §5.6). Date maths stays in these small string helpers (no `Temporal`: Safari 16, NFR-14).
 */

export type Range = AnalyticsQuery;
export type Preset = '7d' | '30d' | '90d' | '12m';
export type Approvals = NonNullable<AnalyticsView['approvals']>;
export type EditChange = Approvals['editChanges'][number]['change'];

export const PRESETS: readonly { key: Preset; label: string; days: number }[] = [
  { key: '7d', label: '7 days', days: 7 },
  { key: '30d', label: '30 days', days: 30 },
  { key: '90d', label: '90 days', days: 90 },
  { key: '12m', label: '12 months', days: 365 },
];

/** The server's limit (design §3): 1–366 inclusive days. */
export const MAX_DAYS = 366;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86_400_000;

/** Today in Singapore as `YYYY-MM-DD`. */
export function sgtToday(now: Date = new Date()): string {
  // en-CA formats as YYYY-MM-DD.
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Singapore',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}

/** A real calendar date in `YYYY-MM-DD` form (rejects 2026-02-30). */
export function isPlainDate(s: string | null | undefined): s is string {
  if (!s || !DATE.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

export function addDays(date: string, n: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
}

/** Inclusive day count. */
export function daysIn(range: Range): number {
  return (
    Math.round(
      (Date.parse(`${range.to}T00:00:00Z`) - Date.parse(`${range.from}T00:00:00Z`)) / DAY_MS,
    ) + 1
  );
}

/** A preset ending today (SGT). */
export function presetRange(preset: Preset, today: string): Range {
  const days = PRESETS.find((p) => p.key === preset)!.days;
  return { from: addDays(today, -(days - 1)), to: today };
}

/** The preset a range equals, else 'custom' (ui-design: a custom range equal to a preset selects it). */
export function presetOf(range: Range, today: string): Preset | 'custom' {
  if (range.to !== today) return 'custom';
  return PRESETS.find((p) => p.days === daysIn(range))?.key ?? 'custom';
}

/** Why a custom range can't be used, or null. */
export function rangeError(range: { from: string; to: string }, today: string): string | null {
  if (!isPlainDate(range.from) || !isPlainDate(range.to)) return 'Enter a start and an end date.';
  if (range.to > today) return 'The end date can’t be after today.';
  if (range.from > range.to) return 'The start date must be on or before the end date.';
  if (daysIn(range) > MAX_DAYS) return `Choose a range of ${MAX_DAYS} days or fewer.`;
  return null;
}

/** `?from&to` → the range, or the last 30 days when missing or invalid (`valid: false`: replace the URL). */
export function rangeFromSearch(
  params: URLSearchParams,
  today: string,
): { range: Range; valid: boolean } {
  const from = params.get('from');
  const to = params.get('to');
  if (from !== null && to !== null && rangeError({ from, to }, today) === null)
    return { range: { from, to }, valid: true };
  return { range: presetRange('30d', today), valid: false };
}

export function searchOf(range: Range): string {
  return `?from=${range.from}&to=${range.to}`;
}

const PLAIN = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  timeZone: 'UTC',
});
const PLAIN_SHORT = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  timeZone: 'UTC',
});
const SGT_SHORT = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  timeZone: 'Asia/Singapore',
});
const plainDate = (s: string) => new Date(`${s}T00:00:00Z`);

/** "1 Dec 2026". */
export const dateText = (s: string) => PLAIN.format(plainDate(s));

/** "1 Dec 2026 – 30 Dec 2026 · Singapore time". */
export const rangeCaption = (range: Range) =>
  `${dateText(range.from)} – ${dateText(range.to)} · Singapore time`;

/** A bucket's x label: "1 Dec" or "Week of 2 Dec". */
export function bucketLabel(date: string, bucket: 'day' | 'week'): string {
  const d = PLAIN_SHORT.format(plainDate(date));
  return bucket === 'week' ? `Week of ${d}` : d;
}

/** A decision time in SGT: "3 Dec". */
export const decidedText = (iso: string) => SGT_SHORT.format(new Date(iso));

/** "42 s", "3 min", "1 h 20 min"; "—" when null. */
export function durationText(seconds: number | null): string {
  if (seconds === null) return '—';
  if (seconds < 60) return `${seconds} s`;
  const min = Math.round(seconds / 60);
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  return m ? `${h} h ${m} min` : `${h} h`;
}

/** "25%"; "—" when there's nothing to divide by (AC-5). */
export function percentText(n: number, d: number): string {
  if (d === 0) return '—';
  return `${Math.round((n / d) * 100)}%`;
}

/** (approved + edited) ÷ decided (design §3: the UI's rate). */
export function approvalRate(a: Approvals): { text: string; approved: number; decided: number } {
  const approved = a.approved + a.editedApproved;
  const decided = approved + a.rejected;
  return { text: percentText(approved, decided), approved, decided };
}

const EDIT_CHANGE_TEXT: Record<EditChange, string> = {
  price: 'Price changed',
  quantity: 'Quantity changed',
  items: 'Items added or removed',
  discount: 'Discount changed',
  note: 'Note changed',
};
export const editChangeText = (c: EditChange) => EDIT_CHANGE_TEXT[c];

/** "30 days" or "13 weeks" (the Conversations tile caption). */
export function periodText(view: AnalyticsView): string {
  if (view.range.bucket === 'week') {
    const n = view.trend.buckets.length;
    return `${n} ${n === 1 ? 'week' : 'weeks'}`;
  }
  return `${view.range.days} ${view.range.days === 1 ? 'day' : 'days'}`;
}

/** The busiest bucket of one series (the first on a tie), or null when all are zero. */
export function busiest(counts: readonly number[]): { index: number; n: number } | null {
  let index = -1;
  let n = 0;
  counts.forEach((c, i) => {
    if (c > n) {
      n = c;
      index = i;
    }
  });
  return index < 0 ? null : { index, n };
}

/** A chart's text summary (its `aria-label`). */
export function seriesLabel(
  channel: string,
  total: number,
  counts: readonly number[],
  buckets: readonly string[],
  bucket: 'day' | 'week',
): string {
  const top = busiest(counts);
  if (!top) return `${channel}: no conversations`;
  return `${channel}: ${total} ${total === 1 ? 'conversation' : 'conversations'}, busiest ${bucketLabel(buckets[top.index]!, bucket)} with ${top.n}`;
}

/** True when there is nothing at all to show (the page's no-data state). */
export function isEmpty(view: AnalyticsView): boolean {
  return view.trend.total === 0 && (view.approvals === null || view.approvals.created === 0);
}

export const insightsKey = (range: Range) => ['insights', range.from, range.to] as const;

/** `GET /analytics` for one range; no polling (design §5.6). */
export function useInsights(range: Range) {
  return useQuery({
    queryKey: insightsKey(range),
    queryFn: () => api.analytics(range),
    refetchOnWindowFocus: false,
  });
}

/** Fetches the CSV with the session cookie and saves it under the server's name. */
export async function downloadInsightsCsv(range: Range): Promise<void> {
  const { name, blob } = await api.analyticsCsv(range);
  save(blob, name ?? `insights-${range.from}-to-${range.to}.csv`);
}
