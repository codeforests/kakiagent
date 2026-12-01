import { describe, expect, it, vi } from 'vitest';
import { ApiError } from './api.ts';
import { closedText, refetchMeIfDeleting } from './deleting.ts';

describe('refetchMeIfDeleting', () => {
  it('refetches me on 403 tenant_deleting', () => {
    const invalidateQueries = vi.fn().mockResolvedValue(undefined);
    const err = new ApiError(403, 'tenant_deleting', 'Scheduled for deletion.');
    expect(refetchMeIfDeleting({ invalidateQueries }, err)).toBe(true);
    expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ['me'] });
  });
  it('leaves every other error alone', () => {
    const invalidateQueries = vi.fn();
    expect(refetchMeIfDeleting({ invalidateQueries }, new ApiError(403, 'forbidden', ''))).toBe(
      false,
    );
    expect(
      refetchMeIfDeleting({ invalidateQueries }, new ApiError(409, 'tenant_deleting', '')),
    ).toBe(false);
    expect(refetchMeIfDeleting({ invalidateQueries }, new Error('network'))).toBe(false);
    expect(invalidateQueries).not.toHaveBeenCalled();
  });
});

describe('closedText', () => {
  it('names the Owner, or says "the Owner"', () => {
    expect(closedText('3 Jan 2027', 'Mei')).toContain('Contact Mei if');
    expect(closedText('3 Jan 2027', null)).toContain('Contact the Owner if');
    expect(closedText('3 Jan 2027', null)).toContain('for deletion on 3 Jan 2027.');
  });
});
