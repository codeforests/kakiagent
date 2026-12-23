import { describe, expect, it } from 'vitest';
import { windowsOf } from './metrics.js';

describe('windowsOf (FEAT-065 D7)', () => {
  it('gives the last 7 days and the 7 days before, ending at now', () => {
    const now = new Date('2031-03-12T04:00:00.000Z');
    const w = windowsOf(now);
    expect(w.now).toEqual(now);
    expect(w.current.toISOString()).toBe('2031-03-05T04:00:00.000Z');
    expect(w.previous.toISOString()).toBe('2031-02-26T04:00:00.000Z');
  });

  it('is a rolling window, not calendar weeks', () => {
    const w = windowsOf(new Date('2031-03-10T00:00:01.000Z'));
    expect(w.current.toISOString()).toBe('2031-03-03T00:00:01.000Z');
  });
});
