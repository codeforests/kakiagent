import {
  EXPORT_REQUESTS_PER_DAY,
  type ExportCounts,
  type ExportFailure,
  type ExportOverview,
  type ExportStatus,
  type ExportStep,
  type TenantExport,
} from '@kaki/contracts';
import { useQuery } from '@tanstack/react-query';
import { api, ApiError } from './api.ts';

/**
 * Export all data (SCR-APP-051, GOV-12; FEAT-062 ui-design): the step words, size and expiry
 * texts, the clock-aware status, the request rule and the overview query (polls while an
 * export is queued or running).
 */

export const EXPORT_KEY = ['exports'] as const;

const STEP_LABEL: Record<ExportStep, string> = {
  settings: 'Settings',
  kb: 'Knowledge base',
  conversations: 'Conversations',
  contacts: 'Contacts',
  leads: 'Leads',
  consents: 'Consent records',
  tracking: 'Website visits',
  requests: 'Data requests',
  audit: 'Audit log',
  files: 'Files',
  finishing: 'Finishing',
};

export const stepLabel = (step: ExportStep) => STEP_LABEL[step];

/** A ready export whose expiry has passed while the page was open reads as expired. */
export function statusOf(e: Pick<TenantExport, 'status' | 'expiresAt'>, now = new Date()) {
  if (e.status === 'ready' && e.expiresAt && new Date(e.expiresAt).getTime() <= now.getTime())
    return 'expired' as const satisfies ExportStatus;
  return e.status;
}

export const isLive = (e: Pick<TenantExport, 'status'> | null | undefined) =>
  e?.status === 'queued' || e?.status === 'running';

/** The progress bar's text: "Waiting to start", "Conversations", "Conversations: 120 of 400". */
export function progressText(e: Pick<TenantExport, 'status' | 'step' | 'progress'>): string {
  if (e.status === 'queued' || !e.step) return 'Waiting to start';
  const label = stepLabel(e.step);
  if (!e.progress || e.progress.total === 0) return label;
  const n = (v: number) => v.toLocaleString('en-SG');
  return `${label}: ${n(e.progress.done)} of ${n(e.progress.total)}`;
}

/** 0–100 when the current step has a total, else null (indeterminate). */
export function progressPercent(e: Pick<TenantExport, 'progress'>): number | null {
  if (!e.progress || e.progress.total === 0) return null;
  return Math.min(100, Math.round((e.progress.done / e.progress.total) * 100));
}

const UNITS = ['KB', 'MB', 'GB'] as const;

/** "512 B", "4.2 KB", "38 MB", "1.3 GB" (1024-based, one decimal under 10). */
export function sizeText(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  let v = bytes / 1024;
  let unit: (typeof UNITS)[number] = 'KB';
  for (const u of UNITS.slice(1)) {
    if (v < 1024) break;
    v /= 1024;
    unit = u;
  }
  return `${v < 10 ? v.toFixed(1).replace(/\.0$/, '') : Math.round(v)} ${unit}`;
}

/** "in 23 hours", "in 1 hour", "in 45 minutes", "in 1 minute", or "Expired". */
export function expiryText(expiresAt: string, now = new Date()): string {
  const ms = new Date(expiresAt).getTime() - now.getTime();
  if (ms <= 0) return 'Expired';
  const minutes = Math.ceil(ms / 60_000);
  if (minutes < 60) return `in ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`;
  const hours = Math.floor(minutes / 60);
  return `in ${hours} ${hours === 1 ? 'hour' : 'hours'}`;
}

const DATE_TIME = new Intl.DateTimeFormat('en-SG', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
  hour12: true,
  timeZone: 'Asia/Singapore',
});
const DAY_TIME = new Intl.DateTimeFormat('en-SG', {
  day: 'numeric',
  month: 'short',
  hour: 'numeric',
  minute: '2-digit',
  hour12: true,
  timeZone: 'Asia/Singapore',
});
const TIME = new Intl.DateTimeFormat('en-SG', {
  hour: 'numeric',
  minute: '2-digit',
  hour12: true,
  timeZone: 'Asia/Singapore',
});
const DAY = new Intl.DateTimeFormat('en-SG', {
  day: 'numeric',
  month: 'short',
  timeZone: 'Asia/Singapore',
});

/** "30 Nov 2026, 3:05 pm". */
export const dateTimeText = (iso: string) => DATE_TIME.format(new Date(iso));
/** "30 Nov, 3:05 pm" (the expired line). */
export const dayTimeText = (iso: string) => DAY_TIME.format(new Date(iso));

/** The too-many hint: "You can request up to 3 exports a day. Next one from 3:05 pm, 1 Dec." */
export function tooManyText(nextRequestAt: string | null): string {
  const base = `You can request up to ${EXPORT_REQUESTS_PER_DAY} exports a day.`;
  if (!nextRequestAt) return base;
  const at = new Date(nextRequestAt);
  return `${base} Next one from ${TIME.format(at)}, ${DAY.format(at)}.`;
}

/** "Export all data"/"Export again"/"Try again" are enabled only when this holds. */
export const canRequest = (o: Pick<ExportOverview, 'latest' | 'requestsLeft'>) =>
  !isLive(o.latest) && o.requestsLeft > 0;

const COUNT_WORDS: [keyof ExportCounts, string, string][] = [
  ['conversations', 'conversation', 'conversations'],
  ['messages', 'message', 'messages'],
  ['contacts', 'contact', 'contacts'],
  ['leads', 'lead', 'leads'],
  ['files', 'file', 'files'],
];

/** "12 conversations · 340 messages · 1 lead" (zeros left out); empty when all are zero. */
export function countsText(counts: ExportCounts): string {
  return COUNT_WORDS.filter(([k]) => counts[k] > 0)
    .map(([k, one, many]) => `${counts[k].toLocaleString('en-SG')} ${counts[k] === 1 ? one : many}`)
    .join(' · ');
}

export const FAILURE_TEXT: Record<ExportFailure, string> = {
  internal:
    'Something went wrong while building it. Try again; if it keeps failing, contact support.',
  timed_out: 'It took too long. Try again; if it keeps failing, contact support.',
  too_large: "Your data is too big for one download. Contact support and we'll prepare it for you.",
};

/** What the live region says: the step while running, then the finish. Counts never. */
export function announcement(e: Pick<TenantExport, 'status' | 'step'> | null): string {
  if (!e) return '';
  if (e.status === 'queued') return 'Waiting to start';
  if (e.status === 'running') return e.step ? `Exporting: ${stepLabel(e.step)}` : '';
  if (e.status === 'ready') return 'Your export is ready.';
  if (e.status === 'failed') return "The export didn't finish.";
  return '';
}

/** A request or download error the card handles by reloading rather than a message. */
export const reloadsOn = (err: unknown) =>
  err instanceof ApiError &&
  ['export_running', 'too_many_exports', 'not_ready', 'expired', 'not_found'].includes(err.code);

export function useExportOverview(enabled: boolean) {
  return useQuery({
    queryKey: EXPORT_KEY,
    queryFn: api.exportOverview,
    enabled,
    retry: (n, err) => !(err instanceof ApiError) && n < 1,
    refetchInterval: (q) => (isLive(q.state.data?.latest) ? 5000 : false),
  });
}
