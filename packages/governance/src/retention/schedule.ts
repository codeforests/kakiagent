import type { RetentionMonths } from '@kaki/contracts';

/** Singapore has no daylight saving: UTC+8 all year. */
const SGT_MS = 8 * 3_600_000;
/** The run window opens at 03:00 Singapore time (§1, D7). */
export const RETENTION_RUN_HOUR_SGT = 3;

/** `YYYY-MM-DD` of `at` in Singapore. */
export function sgDay(at: Date): string {
  return new Date(at.getTime() + SGT_MS).toISOString().slice(0, 10);
}

/** 03:00 Singapore time on a Singapore day, as an instant. */
function runStart(day: string): Date {
  return new Date(Date.parse(`${day}T00:00:00Z`) - SGT_MS + RETENTION_RUN_HOUR_SGT * 3_600_000);
}

/**
 * When the next run starts (§3): `now` while today's window is open and today's run is not
 * complete, else the next 03:00 Singapore time.
 */
export function nextRunAt(now: Date, lastRun: { on: string; complete: boolean } | null): Date {
  const today = sgDay(now);
  const start = runStart(today);
  if (now >= start) {
    const doneToday = lastRun !== null && lastRun.on === today && lastRun.complete;
    if (!doneToday) return now;
    return new Date(start.getTime() + 24 * 3_600_000);
  }
  return start;
}

/** Whether saving `next` shortens either period in force (D6: re-auth first). */
export function wouldShorten(
  current: { conversationMonths: RetentionMonths; leadMonths: RetentionMonths },
  next: { conversationMonths: RetentionMonths; leadMonths: RetentionMonths },
): boolean {
  return (
    next.conversationMonths < current.conversationMonths || next.leadMonths < current.leadMonths
  );
}
