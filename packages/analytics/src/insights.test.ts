/** `rangeOf` (FEAT-066 AC-1): inclusive SGT days, limits and buckets. */
import { describe, expect, it } from 'vitest';
import { InvalidRange, rangeOf, sgtToday } from './insights.js';

/** Wednesday 2031-03-12, 12:00 in Singapore. */
const NOW = new Date('2031-03-12T04:00:00.000Z');

describe('rangeOf', () => {
  it('covers inclusive SGT days: start at from 00:00 SGT, end at to + 1 day 00:00 SGT', () => {
    const r = rangeOf({ from: '2031-03-01', to: '2031-03-10' }, NOW);
    expect(r.days).toBe(10);
    expect(r.bucket).toBe('day');
    expect(r.start.toISOString()).toBe('2031-02-28T16:00:00.000Z');
    expect(r.end.toISOString()).toBe('2031-03-10T16:00:00.000Z');
    expect(r.buckets).toHaveLength(10);
    expect(r.buckets[0]).toBe('2031-03-01');
    expect(r.buckets.at(-1)).toBe('2031-03-10');
  });

  it('ends at now when to is today, and today is the SGT date', () => {
    expect(sgtToday(new Date('2031-03-11T16:30:00Z'))).toBe('2031-03-12');
    const r = rangeOf({ from: '2031-03-12', to: '2031-03-12' }, NOW);
    expect(r.days).toBe(1);
    expect(r.end.toISOString()).toBe(NOW.toISOString());
  });

  it('buckets by Monday weeks beyond 92 days, the first on or before from', () => {
    expect(rangeOf({ from: '2030-12-11', to: '2031-03-12' }, NOW).bucket).toBe('day'); // 92 days
    const r = rangeOf({ from: '2030-12-10', to: '2031-03-12' }, NOW); // 93 days, from a Tuesday
    expect(r.days).toBe(93);
    expect(r.bucket).toBe('week');
    expect(r.buckets[0]).toBe('2030-12-09');
    expect(r.buckets.at(-1)).toBe('2031-03-10');
    for (const b of r.buckets) expect(new Date(`${b}T00:00:00Z`).getUTCDay()).toBe(1);
  });

  it('accepts 366 days and rejects 367, from after to, to after today and non-dates', () => {
    expect(rangeOf({ from: '2030-03-12', to: '2031-03-12' }, NOW).days).toBe(366);
    const bad = [
      { from: '2030-03-11', to: '2031-03-12' },
      { from: '2031-03-10', to: '2031-03-09' },
      { from: '2031-03-12', to: '2031-03-13' },
      { from: '2031-02-30', to: '2031-03-01' },
      { from: '2031-3-1', to: '2031-03-01' },
    ];
    for (const q of bad) expect(() => rangeOf(q, NOW)).toThrow(InvalidRange);
  });
});
