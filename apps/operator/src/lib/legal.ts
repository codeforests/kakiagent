import type {
  LegalDocument,
  LegalVersionStatus,
  OpsLegalOverview,
  OpsLegalVersion,
  OpsLegalVersionSummary,
  SnapshotDiff,
} from '@kaki/contracts';
import { OpsApiError } from './api.ts';
import { count, dateTime, dayDate } from './format.ts';

/** Texts and rules for SCR-OPS-009 Legal documents (FEAT-073 ui-design). SGT throughout. */

export const LEGAL_KEY = ['ops-legal'] as const;

export const VERSION_STATUS_TEXT: Record<LegalVersionStatus, string> = {
  current: 'In effect',
  scheduled: 'Scheduled',
  superseded: 'Superseded',
  withdrawn: 'Withdrawn',
};

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** `25 Jan 2027` for a YYYY-MM-DD Singapore day. */
export function dayText(day: string) {
  const [y, m, d] = day.split('-').map(Number);
  return `${d} ${MONTHS[(m ?? 1) - 1]} ${y}`;
}

/** The Singapore day a moment falls on, as `25 Jan 2027`. */
export const effectiveText = (iso: string) => dayDate(iso);

/** "12 of 14 businesses". */
export const acceptanceText = (a: { accepted: number; total: number }) =>
  `${count(a.accepted)} of ${count(a.total)} ${a.total === 1 ? 'business' : 'businesses'}`;

/** "14 sent · 1 failed · 2 sending" (parts with a zero count are left out, except sent). */
export function noticesText(n: { sent: number; failed: number; pending: number }) {
  const parts = [`${count(n.sent)} sent`];
  if (n.failed) parts.push(`${count(n.failed)} failed`);
  if (n.pending) parts.push(`${count(n.pending)} sending`);
  return parts.join(' · ');
}

/** "Published 20 Oct 2026 by Mei" / "… by System" (seed rows have no operator). */
export const publishedText = (v: Pick<OpsLegalVersionSummary, 'publishedAt' | 'publishedBy'>) =>
  `${effectiveText(v.publishedAt)} by ${v.publishedBy?.name ?? 'System'}`;

export const materialText = (v: Pick<OpsLegalVersionSummary, 'document' | 'material'>) =>
  v.document === 'subprocessors' ? '—' : v.material ? 'Yes' : 'No';

export const hasChanges = (d: SnapshotDiff) =>
  d.added.length > 0 || d.removed.length > 0 || d.changed.length > 0 || d.transfersChanged;

const FIELD_TEXT: Record<SnapshotDiff['changed'][number]['fields'][number], string> = {
  service: 'service',
  purpose: 'purpose',
  location: 'location',
  dataAtRest: 'data stored',
};

/** A list in words: "A", "A and B", "A, B and C". */
export function listText(items: string[]) {
  if (items.length <= 1) return items.join('');
  return `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;
}

export interface DiffLine {
  kind: 'added' | 'removed' | 'changed';
  text: string;
  /** A location change, called out in the dialog (D3). */
  location: boolean;
}

/** One line per change, for the dialog's "Changes from the published list" and the version page. */
export function diffLines(d: SnapshotDiff): DiffLine[] {
  return [
    ...d.added.map((name) => ({ kind: 'added' as const, text: `Added: ${name}`, location: false })),
    ...d.removed.map((name) => ({
      kind: 'removed' as const,
      text: `Removed: ${name}`,
      location: false,
    })),
    ...d.changed.map((c) => ({
      kind: 'changed' as const,
      text: `Changed: ${c.name} (${listText(c.fields.map((f) => FIELD_TEXT[f]))})${
        c.fields.includes('location') ? '. Location changed' : ''
      }`,
      location: c.fields.includes('location'),
    })),
    ...(d.transfersChanged
      ? [{ kind: 'changed' as const, text: 'Changed: cross-border transfers', location: false }]
      : []),
  ];
}

/** The Sub-processors card's alert: "The code registry has unpublished changes: adds …". */
export function registryText(d: SnapshotDiff) {
  const parts: string[] = [];
  if (d.added.length) parts.push(`adds ${listText(d.added)}`);
  if (d.removed.length) parts.push(`removes ${listText(d.removed)}`);
  for (const c of d.changed)
    parts.push(`changes ${c.name} (${listText(c.fields.map((f) => FIELD_TEXT[f]))})`);
  if (d.transfersChanged) parts.push('changes the cross-border transfers');
  return `The code registry has unpublished changes: ${parts.join('; ')}.`;
}

/** D3: whether this version emails every business and needs 30 days. */
export const needsNotice = (document: LegalDocument, material: boolean, diff: SnapshotDiff) =>
  document === 'subprocessors' ? diff.needsNotice : material;

/** The `min` of the date input. */
export const earliestFor = (notice: boolean, earliest: OpsLegalOverview['earliest']) =>
  notice ? earliest.notice : earliest.immediate;

/** The date field's hint: the rule and the earliest date in words. */
export function dateHint(notice: boolean, earliest: OpsLegalOverview['earliest']) {
  return notice
    ? `Needs 30 days' notice: the earliest date is ${dayText(earliest.notice)}.`
    : `Can take effect today (${dayText(earliest.immediate)}) or any later date.`;
}

/** The line above the dialog's buttons: who is emailed, or that nobody is. */
export function recipientsLine(document: LegalDocument, notice: boolean, effectiveOn: string) {
  if (!notice)
    return effectiveOn
      ? `No email: takes effect on ${dayText(effectiveOn)} without re-acceptance.`
      : 'No email: takes effect without re-acceptance.';
  return document === 'subprocessors'
    ? 'Emails the Owner and Admins of every business now.'
    : 'Emails the Owner of every business now, and the Owner must accept it.';
}

export interface PublishDraft {
  version: string;
  summary: string;
  material: boolean;
  effectiveOn: string;
  body: string;
}
export type PublishErrors = Partial<Record<'version' | 'summary' | 'effectiveOn' | 'body', string>>;

const LABEL = /^[0-9A-Za-z][0-9A-Za-z.-]{0,31}$/;

/** Client checks on submit (the server re-checks everything). */
export function publishErrors(draft: PublishDraft, min: string): PublishErrors {
  const e: PublishErrors = {};
  const label = draft.version.trim();
  if (!label) e.version = 'Enter a version label.';
  else if (!LABEL.test(label)) e.version = 'Use letters, digits, dots and dashes (up to 32).';
  if (!draft.summary.trim()) e.summary = "Say what's changing.";
  else if (draft.summary.trim().length > 2000) e.summary = 'Keep this to 2,000 characters.';
  if (!draft.effectiveOn) e.effectiveOn = 'Choose when it takes effect.';
  else if (draft.effectiveOn < min) e.effectiveOn = `The earliest date is ${dayText(min)}.`;
  if (draft.body.length > 200_000) e.body = 'Keep the text to 200,000 characters.';
  return e;
}

/** A server refusal as a field (`field`) or dialog-level message. */
export function publishErrorText(
  err: unknown,
): { field: keyof PublishErrors | null; text: string } | null {
  if (!(err instanceof OpsApiError)) return null;
  const extra = err.extra;
  switch (err.code) {
    case 'version_exists':
      return { field: 'version', text: 'This version label is already used.' };
    case 'version_scheduled':
      return { field: null, text: 'Another version is already scheduled.' };
    case 'effective_too_soon':
      return {
        field: 'effectiveOn',
        text:
          typeof extra.earliest === 'string'
            ? `This change needs 30 days' notice. The earliest date is ${dayText(extra.earliest)}.`
            : "This change needs 30 days' notice.",
      };
    case 'effective_in_past':
      return { field: 'effectiveOn', text: 'Choose today or a later date.' };
    case 'no_changes':
      return { field: null, text: "The sub-processor list hasn't changed." };
    case 'unsupported_characters':
      return {
        field: 'body',
        text: `The DPA text has a character the PDF can't print${
          typeof extra.char === 'string' ? `: ${extra.char}` : ''
        }.`,
      };
    case 'no_support_email':
      return { field: null, text: 'Set the platform support email before publishing notices.' };
    default:
      return null;
  }
}

export const withdrawErrorText = (code: string | null) =>
  code === 'not_scheduled' ? 'This version is no longer scheduled. Reload the page.' : null;

type Business = OpsLegalVersion['businesses'][number];

/** The Notice column: sent, sending, failed, or none. */
export function noticeText(n: Business['notice']): { text: string; failed: boolean } {
  if (!n) return { text: '—', failed: false };
  if (n.sentAt) return { text: `Sent ${dateTime(n.sentAt)}`, failed: false };
  if (n.failedAt) return { text: 'Failed after 24 hours', failed: true };
  return { text: `Sending, attempt ${Math.max(1, n.attempts)}`, failed: false };
}

export const unsentNotices = (v: Pick<OpsLegalVersion, 'businesses'>) =>
  v.businesses.some((b) => b.notice && !b.notice.sentAt && !b.notice.failedAt);

export const peopleText = (n: number | null) =>
  n === null ? '—' : `${count(n)} ${n === 1 ? 'person' : 'people'}`;

/** The businesses shown for the filter; material terms default to "Not yet accepted". */
export const businessesShown = (v: OpsLegalVersion, filter: 'pending' | 'all') =>
  filter === 'all' || !v.acceptance ? v.businesses : v.businesses.filter((b) => !b.acceptedAt);

/** Paragraphs of a plain-text body, split on blank lines (D7). */
export const paragraphs = (body: string) =>
  body
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean);
