import type { SupportGrant } from '@kaki/contracts';
import { describe, expect, it } from 'vitest';
import {
  areasText,
  bannerText,
  endedText,
  grantBody,
  grantErrors,
  isLive,
  noteCount,
  remainingText,
  sessionText,
  timeText,
  usedByText,
} from './support-access.ts';

const grant = (over: Partial<SupportGrant> = {}): SupportGrant => ({
  id: '00000000-0000-4000-8000-000000000001',
  areas: ['conversations'],
  hours: 4,
  note: null,
  grantedAt: '2026-12-03T06:00:00.000Z',
  expiresAt: '2026-12-03T10:00:00.000Z',
  grantedBy: { id: '00000000-0000-4000-8000-000000000002', name: 'Mei Ling' },
  state: 'active',
  revokedAt: null,
  revokedBy: null,
  sessions: [],
  ...over,
});

describe('support access texts (FEAT-063 ui-design)', () => {
  it('names the areas in a fixed order', () => {
    expect(areasText(['conversations'])).toBe('conversations');
    expect(areasText(['knowledge'])).toBe('knowledge');
    expect(areasText(['knowledge', 'conversations'])).toBe('conversations and knowledge');
  });

  it('formats times in SGT', () => {
    expect(timeText('2026-12-03T08:30:00.000Z')).toBe('4:30 pm, 3 Dec');
  });

  it('counts down the time left', () => {
    const now = new Date('2026-12-03T06:00:00.000Z');
    expect(remainingText('2026-12-03T09:20:00.000Z', now)).toBe('in 3 h 20 min');
    expect(remainingText('2026-12-03T07:00:00.000Z', now)).toBe('in 1 h');
    expect(remainingText('2026-12-03T06:20:30.000Z', now)).toBe('in 20 min');
    expect(remainingText('2026-12-03T06:00:30.000Z', now)).toBe('in less than a minute');
    expect(remainingText('2026-12-03T05:00:00.000Z', now)).toBe('now');
  });

  it('treats a grant past its end as no longer live', () => {
    expect(isLive(grant(), new Date('2026-12-03T09:59:00.000Z'))).toBe(true);
    expect(isLive(grant(), new Date('2026-12-03T10:00:00.000Z'))).toBe(false);
    expect(isLive(grant({ state: 'revoked' }), new Date('2026-12-03T07:00:00.000Z'))).toBe(false);
  });

  it('says who used the grant', () => {
    expect(usedByText(grant())).toBe('Not used yet');
    const open = {
      operatorName: 'Sam Tan',
      startedAt: '2026-12-03T07:00:00.000Z',
      lastSeenAt: '2026-12-03T07:05:00.000Z',
      endedAt: null,
      endReason: null,
    };
    expect(usedByText(grant({ sessions: [open] }))).toBe('Sam Tan, since 3:00 pm, 3 Dec');
    const ended = { ...open, endedAt: '2026-12-03T07:40:00.000Z', endReason: 'operator' as const };
    expect(usedByText(grant({ sessions: [ended] }))).toBe('Sam Tan, 3:00 pm, 3 Dec – 3:40 pm');
    expect(sessionText(open)).toBe('Sam Tan, 3:00 pm, 3 Dec – now');
  });

  it('words how a past grant ended', () => {
    expect(endedText(grant({ state: 'expired' }))).toBe('Expired');
    expect(endedText(grant({ state: 'revoked', revokedBy: { id: 'x', name: 'Mei Ling' } }))).toBe(
      'Revoked by Mei Ling',
    );
  });

  it('needs at least one area and orders the body', () => {
    expect(grantErrors({ areas: [], note: '' }).areas).toBe('Choose at least one.');
    expect(grantErrors({ areas: ['knowledge'], note: '' }).areas).toBeUndefined();
    expect(grantBody({ areas: ['knowledge', 'conversations'], hours: 1, note: '  ' })).toEqual({
      hours: 1,
      areas: ['conversations', 'knowledge'],
    });
    expect(grantBody({ areas: ['knowledge'], hours: 24, note: ' Help ' }).note).toBe('Help');
    expect(noteCount('abc')).toBe('3/500');
  });

  it('builds the banner sentence for every member', () => {
    expect(bannerText(null)).toBeNull();
    const access = {
      areas: ['knowledge' as const],
      expiresAt: '2026-12-03T10:00:00.000Z',
      inUse: false,
    };
    expect(bannerText(access)).toBe(
      'KakiAgent support can see your knowledge (read-only) until 6:00 pm, 3 Dec.',
    );
    expect(bannerText({ ...access, inUse: true })).toMatch(/Viewing now\.$/);
  });
});
