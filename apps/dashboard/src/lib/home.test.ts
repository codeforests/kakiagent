import { describe, expect, it } from 'vitest';
import {
  ageText,
  deltaOf,
  kpiLinks,
  needsYouText,
  rateDelta,
  rateOf,
  reviewRows,
  updatedText,
} from './home.ts';

const now = new Date('2026-12-23T06:00:00Z'); // 14:00 SGT
const CONV = '11111111-1111-4111-8111-111111111111';
const APPR = '22222222-2222-4222-8222-222222222222';

describe('deltaOf (design.md kpi-tile; FEAT-065 AC-10)', () => {
  it('uses a percentage when the previous window had 10 or more', () => {
    expect(deltaOf(112, 100, 'up')).toEqual({
      text: '12% on the 7 days before',
      tone: 'success',
      arrow: 'up',
    });
    expect(deltaOf(80, 100, 'up')).toMatchObject({ tone: 'danger', arrow: 'down' });
  });
  it('uses the absolute difference under 10', () => {
    expect(deltaOf(7, 3, 'up')).toEqual({
      text: '4 on the 7 days before',
      tone: 'success',
      arrow: 'up',
    });
  });
  it('is neutral when equal or within 2 %', () => {
    expect(deltaOf(5, 5, 'up')).toMatchObject({ text: 'Same as the 7 days before', arrow: null });
    expect(deltaOf(102, 100, 'up')).toMatchObject({ tone: 'neutral', arrow: null });
    expect(deltaOf(0, 0, 'down')).toMatchObject({ tone: 'neutral' });
  });
  it('treats more escalations as bad', () => {
    expect(deltaOf(6, 2, 'down')).toMatchObject({ tone: 'danger', arrow: 'up' });
    expect(deltaOf(2, 6, 'down')).toMatchObject({ tone: 'success', arrow: 'down' });
  });
});

describe('rateOf and rateDelta (SRS §1.4; AC-2)', () => {
  const r = { resolved: 43, closed: 50, previousResolved: 33, previousClosed: 40 };
  it('rounds to a whole percent, null with nothing closed', () => {
    expect(rateOf(r)).toBe(86);
    expect(rateOf({ resolved: 0, closed: 0 })).toBeNull();
  });
  it('gives the change in points', () => {
    expect(rateDelta(r)).toEqual({
      text: '3 pts on the 7 days before',
      tone: 'success',
      arrow: 'up',
    });
    expect(rateDelta({ ...r, previousResolved: 34, previousClosed: 40 })?.text).toBe(
      '1 pt on the 7 days before',
    );
    expect(rateDelta({ ...r, previousClosed: 0, previousResolved: 0 })).toBeNull();
    expect(rateDelta({ ...r, previousResolved: 43, previousClosed: 50 })?.arrow).toBeNull();
  });
});

describe('needsYouText (ui-design §Needs you; AC-7)', () => {
  it('describes an escalation with its chips', () => {
    const row = needsYouText(
      {
        kind: 'escalation',
        conversationId: CONV,
        channel: 'telegram',
        contactName: 'Mei Ling',
        urgent: true,
        afterHours: true,
        since: '2026-12-23T05:35:00Z',
        mine: true,
      },
      now,
    );
    expect(row).toMatchObject({
      href: `/inbox/${CONV}`,
      primary: 'Mei Ling is waiting for a person',
      meta: 'Telegram · 25 min',
      metaDanger: false,
    });
    expect(row.chips.map((c) => c.text)).toEqual(['Urgent', 'After hours', 'Assigned to you']);
  });
  it('names an unknown visitor by channel', () => {
    const row = needsYouText(
      {
        kind: 'escalation',
        conversationId: CONV,
        channel: 'widget',
        contactName: null,
        urgent: false,
        afterHours: false,
        since: '2026-12-21T05:00:00Z',
        mine: false,
      },
      now,
    );
    expect(row.primary).toMatch(/is waiting for a person$/);
    expect(row.meta).toBe('Website chat · 2 days');
    expect(row.chips).toEqual([]);
  });
  it('describes an approval due or overdue', () => {
    const base = {
      kind: 'approval' as const,
      approvalId: APPR,
      approvalKind: 'quote' as const,
      contactName: 'Ali',
      urgent: false,
    };
    expect(needsYouText({ ...base, slaDueAt: '2026-12-23T06:40:00Z' }, now)).toMatchObject({
      href: `/approvals/${APPR}`,
      primary: 'Quote for Ali needs approval',
      meta: 'Due in 40 min',
      metaDanger: false,
    });
    const late = needsYouText({ ...base, urgent: true, slaDueAt: '2026-12-23T04:00:00Z' }, now);
    expect(late).toMatchObject({ meta: 'Overdue by 2 h', metaDanger: true });
    expect(late.chips).toEqual([{ text: 'Urgent', tone: 'danger' }]);
  });
});

describe('reviewRows, ageText, updatedText, kpiLinks', () => {
  it('lists only non-zero review counts', () => {
    expect(
      reviewRows({ needsReview: 6, conflicts: 1, overdueFacts: 4, openCorrections: 0 }),
    ).toEqual([
      { href: '/review', text: '6 facts need review' },
      { href: '/review/conflicts', text: '1 conflict to resolve' },
    ]);
    expect(reviewRows(null)).toEqual([]);
  });
  it('formats ages and the update time in SGT', () => {
    expect(ageText('2026-12-23T03:00:00Z', now)).toBe('3 h');
    expect(ageText('2026-12-22T05:00:00Z', now)).toBe('1 day');
    expect(updatedText('2026-12-23T06:05:00Z')).toBe('Updated 14:05');
  });
  it('links tiles to the filtered lists', () => {
    expect(kpiLinks.escalations).toBe('/inbox?view=escalated');
    expect(kpiLinks.aiResolution).toBe('/inbox?view=closed');
  });
});
