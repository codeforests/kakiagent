import { describe, expect, it } from 'vitest';
import { nextRunAt, sgDay, wouldShorten } from './schedule.js';

// 2026-12-01 in Singapore: 02:00 SGT = 2026-11-30T18:00Z, 03:00 SGT = 19:00Z.
const sgt = (day: string, hhmm: string) => new Date(`${day}T${hhmm}:00+08:00`);

describe('retention schedule (FEAT-059 §5.1)', () => {
  it('sgDay is the Singapore date', () => {
    expect(sgDay(new Date('2026-11-30T17:00:00Z'))).toBe('2026-12-01');
    expect(sgDay(new Date('2026-11-30T15:59:59Z'))).toBe('2026-11-30');
  });
  it('before 03:00 SGT the next run is 03:00 today', () => {
    expect(nextRunAt(sgt('2026-12-01', '02:00'), null).toISOString()).toBe(
      '2026-11-30T19:00:00.000Z',
    );
    expect(
      nextRunAt(sgt('2026-12-01', '02:59'), { on: '2026-11-30', complete: true }).toISOString(),
    ).toBe('2026-11-30T19:00:00.000Z');
  });
  it('after 03:00 SGT it is now until today’s run is complete, then 03:00 tomorrow', () => {
    const now = sgt('2026-12-01', '03:30');
    expect(nextRunAt(now, null)).toEqual(now);
    expect(nextRunAt(now, { on: '2026-11-30', complete: true })).toEqual(now);
    expect(nextRunAt(now, { on: '2026-12-01', complete: false })).toEqual(now);
    expect(nextRunAt(now, { on: '2026-12-01', complete: true }).toISOString()).toBe(
      '2026-12-01T19:00:00.000Z',
    );
    expect(
      nextRunAt(sgt('2026-12-01', '23:59'), { on: '2026-12-01', complete: true }).toISOString(),
    ).toBe('2026-12-01T19:00:00.000Z');
  });
  it('wouldShorten is true when either period gets shorter', () => {
    const cur = { conversationMonths: 24, leadMonths: 24 } as const;
    expect(wouldShorten(cur, { conversationMonths: 24, leadMonths: 24 })).toBe(false);
    expect(wouldShorten(cur, { conversationMonths: 36, leadMonths: 120 })).toBe(false);
    expect(wouldShorten(cur, { conversationMonths: 18, leadMonths: 36 })).toBe(true);
    expect(wouldShorten(cur, { conversationMonths: 36, leadMonths: 12 })).toBe(true);
  });
});
