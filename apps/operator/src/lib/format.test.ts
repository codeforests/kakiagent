import { describe, expect, it } from 'vitest';
import {
  deletionText,
  channelsText,
  dateTimeSeconds,
  fairUseLevel,
  planLabel,
  relativeTime,
  spendText,
} from './format.ts';

const now = new Date('2026-12-01T04:00:00Z'); // 12:00 SGT

describe('planLabel', () => {
  it('shows assigned plans plainly', () => {
    expect(planLabel({ plan: 'pro', planState: 'assigned', trialEndsAt: null }, now)).toEqual({
      text: 'Pro',
      tone: 'neutral',
      caption: null,
    });
  });
  it('counts trial days left, rounding up', () => {
    const trial = (iso: string) =>
      planLabel({ plan: 'growth', planState: 'trial', trialEndsAt: iso }, now);
    expect(trial('2026-12-04T04:00:00Z')).toEqual({
      text: 'Growth trial',
      tone: 'info',
      caption: '3 days left',
    });
    expect(trial('2026-12-01T10:00:00Z').caption).toBe('1 day left');
  });
  it('marks an ended trial', () => {
    expect(
      planLabel(
        { plan: 'growth', planState: 'trial_ended', trialEndsAt: '2026-11-20T00:00:00Z' },
        now,
      ),
    ).toEqual({ text: 'Trial ended', tone: 'warning', caption: 'on Growth' });
  });
});

describe('fairUseLevel', () => {
  it('warns from 80 % and is over only above 100 %', () => {
    expect(fairUseLevel(799, 1000)).toBe('ok');
    expect(fairUseLevel(800, 1000)).toBe('warning');
    expect(fairUseLevel(1000, 1000)).toBe('warning');
    expect(fairUseLevel(1001, 1000)).toBe('over');
    expect(fairUseLevel(0, 3000)).toBe('ok');
  });
});

describe('spendText', () => {
  it('shows US dollars with two decimals and separators', () => {
    expect(spendText(4.123)).toBe('US$4.12');
    expect(spendText(0)).toBe('US$0.00');
    expect(spendText(1234.5)).toBe('US$1,234.50');
  });
});

describe('relativeTime', () => {
  it('uses minutes and hours within a day', () => {
    expect(relativeTime('2026-12-01T03:59:40Z', now)).toBe('Just now');
    expect(relativeTime('2026-12-01T03:48:00Z', now)).toBe('12 min ago');
    expect(relativeTime('2026-12-01T02:00:00Z', now)).toBe('2 h ago');
  });
  it('uses the SGT date after a day, with the year when it differs', () => {
    // 2026-11-02T17:00Z is 3 Nov 01:00 in Singapore.
    expect(relativeTime('2026-11-02T17:00:00Z', now)).toBe('3 Nov');
    // 31 Dec 17:00 UTC is already 1 Jan 2026 in Singapore: same year, no year shown.
    expect(relativeTime('2025-12-31T17:00:00Z', now)).toBe('1 Jan');
    expect(relativeTime('2025-06-01T00:00:00Z', now)).toBe('1 Jun 2025');
  });
});

describe('other texts', () => {
  it('words channel counts', () => {
    expect(channelsText({ live: 3, offline: 0, degraded: 1 })).toBe('3 live · 1 problem');
    expect(channelsText({ live: 0, offline: 0, degraded: 0 })).toBe('None connected');
  });
  it('shows audit times in SGT with seconds', () => {
    expect(dateTimeSeconds('2026-12-03T06:05:12Z')).toBe('3 Dec 2026, 14:05:12');
  });
});

describe('deletionText', () => {
  it('gives both dates in SGT', () => {
    expect(
      deletionText({ requestedAt: '2026-12-02T16:30:00Z', deleteAfter: '2027-01-01T16:30:00Z' }),
    ).toBe(
      'The Owner asked on 3 Dec 2026; data is permanently deleted on 2 Jan 2027. Only the Owner can restore it.',
    );
  });
});
