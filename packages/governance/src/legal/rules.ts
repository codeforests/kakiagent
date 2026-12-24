import type { LegalDocument, SnapshotDiff } from '@kaki/contracts';
import { LEGAL_NOTICE_DAYS } from '@kaki/contracts';

/**
 * Date rules for legal versions (AUTH-08, GOV-07; FEAT-073 §5.1, D3). Effective dates are
 * Singapore days: today takes effect at once (`now`), a later day at 00:00 SGT. Pure.
 */

const SGT_MS = 8 * 3600_000;
const DAY_MS = 24 * 3600_000;

/** The Singapore day of `at`, YYYY-MM-DD (UTC+8, no daylight saving). */
export function sgtDay(at: Date): string {
  return new Date(at.getTime() + SGT_MS).toISOString().slice(0, 10);
}

export function addDays(day: string, n: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
}

/** The earliest effective day: publish day + 30 when the version needs notice, else today. */
export function earliestEffective(now: Date, needsNotice: boolean): string {
  const today = sgtDay(now);
  return needsNotice ? addDays(today, LEGAL_NOTICE_DAYS) : today;
}

/** When a version chosen for `day` takes effect: `now` for today, else 00:00 SGT that day. */
export function effectiveAtOf(day: string, now: Date): Date {
  return day === sgtDay(now) ? now : new Date(`${day}T00:00:00+08:00`);
}

/** D3: material terms, or a sub-processor change that adds one or moves processing. */
export function needsNotice(
  document: LegalDocument,
  material: boolean,
  diff: SnapshotDiff | null,
): boolean {
  return document === 'subprocessors' ? (diff?.needsNotice ?? false) : material;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** `15 Feb 2027` for a YYYY-MM-DD day. */
export function dayText(day: string): string {
  const [y, m, d] = day.split('-').map(Number);
  return `${d} ${MONTHS[m! - 1]} ${y}`;
}
