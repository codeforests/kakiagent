import { ApiError } from './api.ts';
import type { RetentionDraft } from './retention.ts';
import { describe, expect, it } from 'vitest';
import {
  confirmText,
  isShorter,
  lastRunText,
  nextRunText,
  PERIOD_OPTIONS,
  periodLabel,
  periodText,
  sameRetention,
  saveFailureOf,
} from './retention.ts';

const counts = { conversations: 0, messages: 0, attachments: 0, leads: 0, contacts: 0 };

describe('periodLabel', () => {
  it('names every period, the default marked', () => {
    expect(PERIOD_OPTIONS.map((o) => o.label)).toEqual([
      '6 months',
      '1 year',
      '18 months',
      '2 years (default)',
      '3 years',
      '5 years',
      '7 years',
      '10 years',
    ]);
    expect(periodLabel(24)).toBe('2 years (default)');
    expect(periodText(24)).toBe('2 years');
    expect(periodText(120)).toBe('10 years');
  });
});

describe('lastRunText', () => {
  it('says never when there is no run', () => {
    expect(lastRunText(null)).toBe('Not run yet');
  });
  it('says nothing was deleted', () => {
    const run = { on: '2026-11-29', at: '2026-11-28T19:00:05Z', counts, complete: true };
    expect(lastRunText(run)).toBe('29 Nov 2026: nothing was old enough to delete');
  });
  it('gives the counts with singular and plural words', () => {
    const run = {
      on: '2026-11-29',
      at: '2026-11-28T19:00:05Z',
      counts: { ...counts, conversations: 1204, leads: 1, contacts: 3, messages: 9000 },
      complete: true,
    };
    expect(lastRunText(run)).toBe('29 Nov 2026: 1,204 conversations, 1 lead, 3 contacts deleted');
  });
});

describe('nextRunText', () => {
  const now = new Date('2026-11-30T10:00:00+08:00');
  it('says tonight for the next 03:00', () => {
    expect(nextRunText({ lastRun: null, nextRunAt: '2026-11-30T19:00:00Z' }, now)).toBe(
      'Tonight at 3:00 am',
    );
  });
  it('says in progress while a run is unfinished', () => {
    const lastRun = { on: '2026-11-30', at: '2026-11-29T19:00:00Z', counts, complete: false };
    expect(nextRunText({ lastRun, nextRunAt: now.toISOString() }, now)).toBe('In progress');
    expect(nextRunText({ lastRun: null, nextRunAt: '2026-11-30T01:00:00Z' }, now)).toBe(
      'In progress',
    );
  });
  it('gives a date further away', () => {
    expect(nextRunText({ lastRun: null, nextRunAt: '2026-12-02T19:00:00Z' }, now)).toBe(
      '3 Dec at 3:00 am',
    );
  });
});

describe('isShorter', () => {
  const saved: RetentionDraft = { conversationMonths: 24, leadMonths: 24 };
  it('is true when either period gets shorter', () => {
    expect(isShorter(saved, { conversationMonths: 12, leadMonths: 24 })).toBe(true);
    expect(isShorter(saved, { conversationMonths: 36, leadMonths: 18 })).toBe(true);
  });
  it('is false for longer or equal periods', () => {
    expect(isShorter(saved, { conversationMonths: 36, leadMonths: 24 })).toBe(false);
    expect(isShorter(saved, saved)).toBe(false);
    expect(sameRetention(saved, { ...saved })).toBe(true);
  });
});

describe('confirmText', () => {
  it('gives the counts', () => {
    expect(confirmText({ conversations: 12, leads: 1, capped: false })).toContain(
      "we'll delete 12 conversations and 1 lead older than the new periods",
    );
  });
  it('says more than the cap', () => {
    expect(confirmText({ conversations: 10_000, leads: 4, capped: true })).toContain(
      'more than 10,000 conversations and 4 leads',
    );
  });
  it('says nothing is old enough', () => {
    expect(confirmText({ conversations: 0, leads: 0, capped: false })).toMatch(/^Nothing is old/);
  });
  it('says the count failed', () => {
    expect(confirmText(null)).toMatch(/^We couldn't count/);
  });
});

describe('saveFailureOf', () => {
  it('asks for a reload on a stale version', () => {
    expect(saveFailureOf(new ApiError(409, 'state_changed', 'x'))).toBe('reload');
    expect(saveFailureOf(new Error('offline'))).toBe('retry');
  });
});
