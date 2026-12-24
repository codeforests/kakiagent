import { describe, expect, it } from 'vitest';
import { formatSignals, isSuspect, parseSignals, SIGNALS_MAX_MS } from './signals.js';

describe('widget signals (FEAT-071 AC-4)', () => {
  it('parses each field', () => {
    expect(parseSignals('v1;w0;i1;t2400')).toEqual({
      webdriver: false,
      interacted: true,
      elapsedMs: 2400,
    });
    expect(parseSignals('v1;w1;i0;t0')).toEqual({
      webdriver: true,
      interacted: false,
      elapsedMs: 0,
    });
  });

  it('rejects malformed or missing values', () => {
    for (const raw of [
      undefined,
      null,
      '',
      'v2;w0;i1;t2400',
      'v1;w2;i1;t2400',
      'v1;w0;i1',
      'v1;w0;i1;t-5',
      'v1;w0;i1;t2400;x',
      `v1;w0;i1;t${SIGNALS_MAX_MS + 1}`,
      'v1;w0;i1;t1234567',
    ]) {
      expect(parseSignals(raw)).toBeNull();
    }
  });

  it('round-trips and caps the elapsed time', () => {
    const s = { webdriver: false, interacted: true, elapsedMs: 3000 };
    expect(parseSignals(formatSignals(s))).toEqual(s);
    expect(formatSignals({ ...s, elapsedMs: 10_000_000 })).toBe(`v1;w0;i1;t${SIGNALS_MAX_MS}`);
  });

  it('flags missing, webdriver-without-input and too-fast sends only', () => {
    expect(isSuspect(null)).toBe(true);
    expect(isSuspect(parseSignals('v1;w1;i0;t5000'))).toBe(true);
    expect(isSuspect(parseSignals('v1;w0;i1;t799'))).toBe(true);
    expect(isSuspect(parseSignals('v1;w0;i1;t2400'))).toBe(false);
    expect(isSuspect(parseSignals('v1;w1;i1;t2400'))).toBe(false);
    expect(isSuspect(parseSignals('v1;w0;i0;t2400'))).toBe(false);
  });
});
