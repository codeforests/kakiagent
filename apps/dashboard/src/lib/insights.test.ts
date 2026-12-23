import type { AnalyticsView } from '@kaki/contracts';
import { describe, expect, it } from 'vitest';
import {
  addDays,
  approvalRate,
  bucketLabel,
  busiest,
  dateText,
  daysIn,
  decidedText,
  durationText,
  editChangeText,
  isEmpty,
  isPlainDate,
  percentText,
  periodText,
  presetOf,
  presetRange,
  rangeCaption,
  rangeError,
  rangeFromSearch,
  searchOf,
  seriesLabel,
  sgtToday,
  type Approvals,
} from './insights.ts';

const TODAY = '2026-12-30';

describe('dates', () => {
  it('takes today in Singapore, not UTC', () => {
    // 16:30 UTC on 30 Dec is 00:30 on 31 Dec in Singapore.
    expect(sgtToday(new Date('2026-12-30T16:30:00Z'))).toBe('2026-12-31');
    expect(sgtToday(new Date('2026-12-30T15:59:59Z'))).toBe('2026-12-30');
  });
  it('accepts only real dates', () => {
    expect(isPlainDate('2026-02-28')).toBe(true);
    expect(isPlainDate('2026-02-30')).toBe(false);
    expect(isPlainDate('2026-2-3')).toBe(false);
    expect(isPlainDate(null)).toBe(false);
  });
  it('adds days across months and years', () => {
    expect(addDays('2026-12-30', 2)).toBe('2027-01-01');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
    expect(daysIn({ from: '2026-12-01', to: '2026-12-30' })).toBe(30);
  });
});

describe('presetRange and presetOf', () => {
  it('ends every preset today', () => {
    expect(presetRange('7d', TODAY)).toEqual({ from: '2026-12-24', to: TODAY });
    expect(presetRange('30d', TODAY)).toEqual({ from: '2026-12-01', to: TODAY });
    expect(presetRange('90d', TODAY)).toEqual({ from: '2026-10-02', to: TODAY });
    expect(daysIn(presetRange('12m', TODAY))).toBe(365);
  });
  it('selects the preset a custom range equals, else custom', () => {
    expect(presetOf({ from: '2026-12-24', to: TODAY }, TODAY)).toBe('7d');
    expect(presetOf({ from: '2026-12-01', to: TODAY }, TODAY)).toBe('30d');
    expect(presetOf({ from: '2026-12-23', to: '2026-12-29' }, TODAY)).toBe('custom');
    expect(presetOf({ from: '2026-12-10', to: TODAY }, TODAY)).toBe('custom');
  });
});

describe('rangeError and rangeFromSearch', () => {
  it('names each invalid case', () => {
    expect(rangeError({ from: '', to: TODAY }, TODAY)).toMatch(/start and an end/);
    expect(rangeError({ from: '2026-12-01', to: '2026-12-31' }, TODAY)).toMatch(/after today/);
    expect(rangeError({ from: '2026-12-10', to: '2026-12-01' }, TODAY)).toMatch(/on or before/);
    expect(rangeError({ from: '2025-12-29', to: TODAY }, TODAY)).toMatch(/366 days or fewer/);
    expect(rangeError({ from: '2025-12-30', to: TODAY }, TODAY)).toBeNull(); // 366 days
    expect(rangeError({ from: TODAY, to: TODAY }, TODAY)).toBeNull();
  });
  it('defaults to the last 30 days when missing or invalid', () => {
    const last30 = { range: { from: '2026-12-01', to: TODAY }, valid: false };
    expect(rangeFromSearch(new URLSearchParams(''), TODAY)).toEqual(last30);
    expect(rangeFromSearch(new URLSearchParams('from=2026-13-01&to=2026-12-02'), TODAY)).toEqual(
      last30,
    );
    expect(rangeFromSearch(new URLSearchParams('from=2026-12-09&to=2026-12-01'), TODAY)).toEqual(
      last30,
    );
    expect(rangeFromSearch(new URLSearchParams('from=2026-11-01&to=2026-11-30'), TODAY)).toEqual({
      range: { from: '2026-11-01', to: '2026-11-30' },
      valid: true,
    });
  });
  it('writes the range as search params', () => {
    expect(searchOf({ from: '2026-11-01', to: '2026-11-30' })).toBe(
      '?from=2026-11-01&to=2026-11-30',
    );
  });
});

describe('texts', () => {
  it('formats dates and buckets', () => {
    expect(dateText('2026-12-01')).toBe('1 Dec 2026');
    expect(rangeCaption({ from: '2026-12-01', to: '2026-12-30' })).toBe(
      '1 Dec 2026 – 30 Dec 2026 · Singapore time',
    );
    expect(bucketLabel('2026-12-01', 'day')).toBe('1 Dec');
    expect(bucketLabel('2026-11-30', 'week')).toBe('Week of 30 Nov');
    // 20:00 UTC on 2 Dec is 3 Dec in Singapore.
    expect(decidedText('2026-12-02T20:00:00Z')).toBe('3 Dec');
  });
  it('formats durations', () => {
    expect(durationText(null)).toBe('—');
    expect(durationText(42)).toBe('42 s');
    expect(durationText(180)).toBe('3 min');
    expect(durationText(4800)).toBe('1 h 20 min');
    expect(durationText(7200)).toBe('2 h');
  });
  it('formats percentages, with a dash when nothing to divide by', () => {
    expect(percentText(1, 4)).toBe('25%');
    expect(percentText(2, 3)).toBe('67%');
    expect(percentText(0, 0)).toBe('—');
  });
  it('names every edit change', () => {
    expect(editChangeText('price')).toBe('Price changed');
    expect(editChangeText('items')).toBe('Items added or removed');
    expect(editChangeText('note')).toBe('Note changed');
  });
});

const approvals = (over: Partial<Approvals> = {}): Approvals => ({
  created: 0,
  pending: 0,
  approved: 0,
  editedApproved: 0,
  rejected: 0,
  expired: 0,
  undeliverable: 0,
  meanDecideSeconds: null,
  medianDecideSeconds: null,
  editChanges: [],
  latestReasons: [],
  ...over,
});

describe('approvalRate', () => {
  it('counts edited approvals as approved and ignores expired and pending', () => {
    const r = approvalRate(approvals({ approved: 2, editedApproved: 1, rejected: 1, expired: 5 }));
    expect(r).toEqual({ text: '75%', approved: 3, decided: 4 });
  });
  it('shows a dash with no decisions', () => {
    expect(approvalRate(approvals({ pending: 3 })).text).toBe('—');
  });
});

function view(over: Partial<AnalyticsView> = {}): AnalyticsView {
  return {
    scope: 'business',
    generatedAt: '2026-12-30T04:00:00.000Z',
    range: { from: '2026-12-28', to: TODAY, days: 3, bucket: 'day' },
    trend: {
      buckets: ['2026-12-28', '2026-12-29', TODAY],
      channels: [
        { channel: 'widget', total: 4, counts: [1, 3, 0] },
        { channel: 'email', total: 0, counts: [0, 0, 0] },
        { channel: 'telegram', total: 0, counts: [0, 0, 0] },
      ],
      total: 4,
    },
    topQuestions: null,
    unanswered: null,
    conversion: null,
    responseTimes: {
      ai: null,
      staff: { count: 0, medianSeconds: null, p90Seconds: null, unanswered: 0 },
    },
    feedback: null,
    approvals: null,
    ...over,
  };
}

describe('trend helpers', () => {
  it('finds the busiest bucket, first on a tie, none when all zero', () => {
    expect(busiest([1, 3, 3])).toEqual({ index: 1, n: 3 });
    expect(busiest([0, 0])).toBeNull();
  });
  it('summarises a series for its aria-label', () => {
    const v = view();
    expect(seriesLabel('Website chat', 4, [1, 3, 0], v.trend.buckets, 'day')).toBe(
      'Website chat: 4 conversations, busiest 29 Dec with 3',
    );
    expect(seriesLabel('Email', 0, [0, 0, 0], v.trend.buckets, 'day')).toBe(
      'Email: no conversations',
    );
  });
  it('names the period in days or weeks', () => {
    expect(periodText(view())).toBe('3 days');
    expect(
      periodText(
        view({
          range: { from: '2026-10-01', to: TODAY, days: 91 + 2, bucket: 'week' },
          trend: { buckets: Array(14).fill(TODAY) as string[], channels: [], total: 0 },
        }),
      ),
    ).toBe('14 weeks');
  });
  it('is empty only with no conversations and no approval requests', () => {
    expect(isEmpty(view())).toBe(false);
    const none = view({ trend: { buckets: [], channels: [], total: 0 } });
    expect(isEmpty(none)).toBe(true);
    expect(isEmpty({ ...none, approvals: approvals() })).toBe(true);
    expect(isEmpty({ ...none, approvals: approvals({ created: 1, pending: 1 }) })).toBe(false);
  });
});
