import { describe, expect, it, vi } from 'vitest';
import { ApiError } from './api.ts';
import { refetchMeIfSuspended } from './suspended.ts';

describe('refetchMeIfSuspended', () => {
  it('refetches me on 403 tenant_suspended', () => {
    const invalidateQueries = vi.fn().mockResolvedValue(undefined);
    const err = new ApiError(403, 'tenant_suspended', 'This workspace is suspended.');
    expect(refetchMeIfSuspended({ invalidateQueries }, err)).toBe(true);
    expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ['me'] });
  });
  it('leaves every other error alone', () => {
    const invalidateQueries = vi.fn();
    expect(refetchMeIfSuspended({ invalidateQueries }, new ApiError(403, 'forbidden', ''))).toBe(
      false,
    );
    expect(
      refetchMeIfSuspended({ invalidateQueries }, new ApiError(409, 'tenant_suspended', '')),
    ).toBe(false);
    expect(refetchMeIfSuspended({ invalidateQueries }, new Error('network'))).toBe(false);
    expect(invalidateQueries).not.toHaveBeenCalled();
  });
});
