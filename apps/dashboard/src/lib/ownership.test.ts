import type { OwnershipTransfer } from '@kaki/contracts';
import { describe, expect, it } from 'vitest';
import { ApiError } from './api.ts';
import {
  adminLabel,
  dateText,
  deleteConsequences,
  deleteErrorText,
  deleteOnText,
  exportStateText,
  incomingErrorText,
  isPending,
  lastAnswerText,
  namesMatch,
  NAME_MISMATCH,
  personName,
  reconnectText,
  transferErrorText,
} from './ownership.ts';

const NOW = new Date('2026-12-03T02:00:00Z'); // 10:00 am SGT, 3 Dec 2026

function transfer(over: Partial<OwnershipTransfer> = {}): OwnershipTransfer {
  return {
    id: '00000000-0000-4000-8000-000000000001',
    to: { userId: '00000000-0000-4000-8000-000000000002', name: 'Wei Ling', email: 'wl@x.test' },
    from: { userId: '00000000-0000-4000-8000-000000000003', name: 'Mei' },
    state: 'pending',
    createdAt: '2026-12-01T02:00:00Z',
    expiresAt: '2026-12-08T02:00:00Z',
    answeredAt: null,
    ...over,
  };
}

describe('names and dates', () => {
  it('matches the business name trimmed and case-insensitively', () => {
    expect(namesMatch('  kaki bakery ', 'Kaki Bakery')).toBe(true);
    expect(namesMatch('Kaki', 'Kaki Bakery')).toBe(false);
    expect(namesMatch('', '')).toBe(false);
  });
  it('writes dates in SGT', () => {
    expect(dateText('2027-01-02T17:00:00Z')).toBe('3 Jan 2027');
  });
  it('labels Admins and people', () => {
    expect(adminLabel({ name: 'Wei Ling', email: 'wl@x.test' })).toBe('Wei Ling — wl@x.test');
    expect(adminLabel({ name: null, email: 'wl@x.test' })).toBe('wl@x.test');
    expect(personName({ name: null, email: 'wl@x.test' })).toBe('wl@x.test');
    expect(personName(null)).toBe('a former member');
  });
});

describe('days left', () => {
  it('counts SGT calendar days', () => {
    expect(deleteOnText('2027-01-02T02:00:00Z', NOW)).toBe('2 Jan 2027 — in 30 days');
    expect(deleteOnText('2026-12-04T01:00:00Z', NOW)).toBe('4 Dec 2026 — tomorrow');
    // 11:59 pm SGT the same day is still today.
    expect(deleteOnText('2026-12-03T15:59:00Z', NOW)).toBe('3 Dec 2026 — today');
    expect(deleteOnText('2026-12-02T15:59:00Z', NOW)).toBe('2 Dec 2026 — today');
  });
  it('lists the consequences with the purge date', () => {
    const list = deleteConsequences('2027-01-02T02:00:00Z');
    expect(list).toHaveLength(4);
    expect(list[3]).toBe("On 2 Jan 2027, everything is permanently deleted. This can't be undone.");
  });
});

describe('transfer state', () => {
  it('is pending until it expires', () => {
    expect(isPending(transfer(), NOW)).toBe(true);
    expect(isPending(transfer({ expiresAt: '2026-12-03T01:59:00Z' }), NOW)).toBe(false);
    expect(isPending(transfer({ state: 'declined' }), NOW)).toBe(false);
  });
  it('says how the last request ended', () => {
    const answeredAt = '2026-12-02T03:00:00Z';
    expect(lastAnswerText(transfer({ state: 'declined', answeredAt }), NOW)).toBe(
      'Wei Ling declined on 2 Dec 2026.',
    );
    expect(lastAnswerText(transfer({ state: 'cancelled', answeredAt }), NOW)).toBe(
      'Cancelled on 2 Dec 2026.',
    );
    expect(
      lastAnswerText(transfer({ state: 'expired', expiresAt: '2026-12-02T02:00:00Z' }), NOW),
    ).toBe('The request to Wei Ling ended without an answer on 2 Dec 2026.');
    expect(
      lastAnswerText(transfer({ state: 'pending', expiresAt: '2026-12-02T02:00:00Z' }), NOW),
    ).toBe('The request to Wei Ling ended without an answer on 2 Dec 2026.');
    expect(lastAnswerText(transfer({ state: 'accepted', answeredAt }), NOW)).toBeNull();
    expect(lastAnswerText(transfer(), NOW)).toBeNull();
  });
});

describe('error texts', () => {
  it('maps transfer errors', () => {
    expect(transferErrorText(new ApiError(409, 'transfer_pending', ''), 'Wei')).toBe(
      'A request is already waiting.',
    );
    expect(transferErrorText(new ApiError(400, 'not_admin', ''), 'Wei')).toBe(
      'Wei is no longer an Admin.',
    );
    expect(transferErrorText(new Error('x'), 'Wei')).toMatch(/couldn't send/);
  });
  it('maps delete errors to the field or an alert', () => {
    expect(deleteErrorText(new ApiError(400, 'name_mismatch', ''))).toEqual({
      field: NAME_MISMATCH,
    });
    expect(deleteErrorText(new ApiError(409, 'already_scheduled', '')).alert).toMatch(/already/);
    expect(deleteErrorText(new Error('x')).alert).toMatch(/couldn't schedule/);
  });
  it('maps accept and decline refusals', () => {
    expect(incomingErrorText(new ApiError(409, 'transfer_expired', ''), 'Kaki')).toBe(
      'This request has expired.',
    );
    expect(incomingErrorText(new ApiError(409, 'not_pending', ''), 'Kaki')).toBe(
      'The request was cancelled.',
    );
    expect(incomingErrorText(new ApiError(409, 'not_admin', ''), 'Kaki')).toBe(
      "You're no longer an Admin of Kaki.",
    );
    expect(incomingErrorText(new ApiError(500, 'error', ''), 'Kaki')).toBeNull();
    expect(incomingErrorText(new Error('x'), 'Kaki')).toBeNull();
  });
});

describe('export and channels', () => {
  const row = { id: '00000000-0000-4000-8000-000000000009' };
  it('says where the newest export is', () => {
    expect(exportStateText(undefined, NOW)).toBe('No export yet');
    expect(
      exportStateText({ latest: { ...row, status: 'running', expiresAt: null } } as never, NOW),
    ).toBe('Export in progress');
    expect(
      exportStateText(
        { latest: { ...row, status: 'ready', expiresAt: '2026-12-04T06:30:00Z' } } as never,
        NOW,
      ),
    ).toBe('Export ready until 2:30 pm, 4 Dec');
    expect(
      exportStateText(
        { latest: { ...row, status: 'ready', expiresAt: '2026-12-02T06:30:00Z' } } as never,
        NOW,
      ),
    ).toBe('No export yet');
  });
  it('names the channels to reconnect', () => {
    expect(reconnectText(['telegram', 'email'])).toBe('Reconnect your channels: Telegram, Email.');
    expect(reconnectText([])).toBe('Turn your channels back on.');
  });
});
