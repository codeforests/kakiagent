import type { OpsLegalVersion, SnapshotDiff } from '@kaki/contracts';
import { describe, expect, it } from 'vitest';
import { OpsApiError } from './api.ts';
import {
  acceptanceText,
  businessesShown,
  dateHint,
  dayText,
  diffLines,
  earliestFor,
  listText,
  materialText,
  needsNotice,
  noticeText,
  noticesText,
  paragraphs,
  publishErrorText,
  publishErrors,
  publishedText,
  recipientsLine,
  registryText,
  unsentNotices,
  withdrawErrorText,
} from './legal.ts';

const diff = (d: Partial<SnapshotDiff> = {}): SnapshotDiff => ({
  added: [],
  removed: [],
  changed: [],
  transfersChanged: false,
  needsNotice: false,
  ...d,
});
const earliest = { notice: '2027-01-23', immediate: '2026-12-24' };

describe('legal texts', () => {
  it('formats days, counts and lists', () => {
    expect(dayText('2027-01-25')).toBe('25 Jan 2027');
    expect(acceptanceText({ accepted: 12, total: 14 })).toBe('12 of 14 businesses');
    expect(acceptanceText({ accepted: 0, total: 1 })).toBe('0 of 1 business');
    expect(noticesText({ sent: 14, failed: 1, pending: 0 })).toBe('14 sent · 1 failed');
    expect(noticesText({ sent: 3, failed: 0, pending: 2 })).toBe('3 sent · 2 sending');
    expect(listText(['A'])).toBe('A');
    expect(listText(['A', 'B', 'C'])).toBe('A, B and C');
  });

  it('names the publisher, System for seed rows', () => {
    expect(publishedText({ publishedAt: '2026-10-20T02:00:00Z', publishedBy: null })).toBe(
      '20 Oct 2026 by System',
    );
    expect(
      publishedText({
        publishedAt: '2026-12-24T17:00:00Z',
        publishedBy: { id: '00000000-0000-4000-8000-000000000000', name: 'Mei' },
      }),
    ).toBe('25 Dec 2026 by Mei');
    expect(materialText({ document: 'subprocessors', material: false })).toBe('—');
    expect(materialText({ document: 'tos', material: true })).toBe('Yes');
  });

  it('describes registry changes with location called out', () => {
    const d = diff({
      added: ['Acme Mail'],
      removed: ['Old Co'],
      changed: [{ name: 'Cohere', fields: ['location', 'dataAtRest'] }],
      needsNotice: true,
    });
    expect(diffLines(d).map((l) => l.text)).toEqual([
      'Added: Acme Mail',
      'Removed: Old Co',
      'Changed: Cohere (location and data stored). Location changed',
    ]);
    expect(diffLines(d)[2]?.location).toBe(true);
    expect(registryText(d)).toBe(
      'The code registry has unpublished changes: adds Acme Mail; removes Old Co; changes Cohere (location and data stored).',
    );
    expect(diffLines(diff({ transfersChanged: true }))[0]?.text).toBe(
      'Changed: cross-border transfers',
    );
  });

  it('applies the 30-day rule (D3)', () => {
    expect(needsNotice('tos', true, diff())).toBe(true);
    expect(needsNotice('tos', false, diff({ needsNotice: true }))).toBe(false);
    expect(needsNotice('subprocessors', false, diff({ needsNotice: true }))).toBe(true);
    expect(earliestFor(true, earliest)).toBe('2027-01-23');
    expect(earliestFor(false, earliest)).toBe('2026-12-24');
    expect(dateHint(true, earliest)).toBe(
      "Needs 30 days' notice: the earliest date is 23 Jan 2027.",
    );
    expect(dateHint(false, earliest)).toContain('today (24 Dec 2026)');
  });

  it('says who is emailed', () => {
    expect(recipientsLine('tos', true, '')).toBe(
      'Emails the Owner of every business now, and the Owner must accept it.',
    );
    expect(recipientsLine('subprocessors', true, '')).toBe(
      'Emails the Owner and Admins of every business now.',
    );
    expect(recipientsLine('aup', false, '2027-01-02')).toBe(
      'No email: takes effect on 2 Jan 2027 without re-acceptance.',
    );
  });

  it('checks the publish form on submit', () => {
    const ok = {
      version: '2027-01-25',
      summary: 'x',
      material: true,
      effectiveOn: '2027-01-25',
      body: '',
    };
    expect(publishErrors(ok, '2027-01-23')).toEqual({});
    expect(
      publishErrors({ ...ok, version: '', summary: ' ', effectiveOn: '' }, '2027-01-23'),
    ).toEqual({
      version: 'Enter a version label.',
      summary: "Say what's changing.",
      effectiveOn: 'Choose when it takes effect.',
    });
    expect(publishErrors({ ...ok, version: '-bad label' }, '2027-01-23').version).toMatch(
      /letters/,
    );
    expect(publishErrors({ ...ok, effectiveOn: '2027-01-01' }, '2027-01-23').effectiveOn).toBe(
      'The earliest date is 23 Jan 2027.',
    );
  });

  it('maps server refusals to fields or the dialog', () => {
    const err = (code: string, extra: Record<string, unknown> = {}) =>
      new OpsApiError(400, code, code, extra);
    expect(publishErrorText(err('effective_too_soon', { earliest: '2027-01-23' }))).toEqual({
      field: 'effectiveOn',
      text: "This change needs 30 days' notice. The earliest date is 23 Jan 2027.",
    });
    expect(publishErrorText(err('unsupported_characters', { char: '✓' }))).toEqual({
      field: 'body',
      text: "The DPA text has a character the PDF can't print: ✓.",
    });
    expect(publishErrorText(err('version_exists'))?.field).toBe('version');
    expect(publishErrorText(err('version_scheduled'))).toEqual({
      field: null,
      text: 'Another version is already scheduled.',
    });
    expect(publishErrorText(err('no_support_email'))?.text).toMatch(/support email/);
    expect(publishErrorText(err('no_changes'))?.text).toBe(
      "The sub-processor list hasn't changed.",
    );
    expect(publishErrorText(err('other'))).toBeNull();
    expect(publishErrorText(new Error('x'))).toBeNull();
    expect(withdrawErrorText('not_scheduled')).toMatch(/no longer scheduled/);
  });

  it('shows notice states and filters businesses', () => {
    const t = (n: number) => ({ id: `00000000-0000-4000-8000-00000000000${n}`, name: `B${n}` });
    const sent = { sentAt: '2026-12-24T06:05:00Z', failedAt: null, attempts: 1, recipients: 2 };
    const failed = {
      sentAt: null,
      failedAt: '2026-12-25T06:05:00Z',
      attempts: 9,
      recipients: null,
    };
    const pending = { sentAt: null, failedAt: null, attempts: 0, recipients: null };
    expect(noticeText(null).text).toBe('—');
    expect(noticeText(sent).text).toBe('Sent 24 Dec 2026, 2:05 pm');
    expect(noticeText(failed)).toEqual({ text: 'Failed after 24 hours', failed: true });
    expect(noticeText(pending).text).toBe('Sending, attempt 1');
    const v = {
      acceptance: { accepted: 1, total: 2 },
      businesses: [
        { tenant: t(1), acceptedAt: '2026-12-24T06:05:00Z', notice: sent },
        { tenant: t(2), acceptedAt: null, notice: pending },
      ],
    } as unknown as OpsLegalVersion;
    expect(businessesShown(v, 'pending').map((b) => b.tenant.name)).toEqual(['B2']);
    expect(businessesShown(v, 'all')).toHaveLength(2);
    expect(unsentNotices(v)).toBe(true);
    expect(unsentNotices({ businesses: [v.businesses[0]!] })).toBe(false);
  });

  it('splits plain text into paragraphs on blank lines', () => {
    expect(paragraphs('One\nline\n\n  Two  \n\n\n')).toEqual(['One\nline', 'Two']);
  });
});
