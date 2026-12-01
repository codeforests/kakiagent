import { describe, expect, it } from 'vitest';
import { OpsApiError, queryString, toApiError } from './api.ts';
import { authRedirect } from './auth-route.ts';

describe('toApiError', () => {
  it('keeps the code and the code-check details', () => {
    const err = toApiError(400, { error: 'code_invalid', message: 'no', attemptsLeft: 3 }, '/x');
    expect(err).toBeInstanceOf(OpsApiError);
    expect([err.status, err.code, err.attemptsLeft, err.until]).toEqual([
      400,
      'code_invalid',
      3,
      null,
    ]);
    const locked = toApiError(
      423,
      { error: 'locked', message: 'l', until: '2026-12-01T06:15:00Z' },
      '/x',
    );
    expect(locked.until).toBe('2026-12-01T06:15:00Z');
  });
  it('falls back when the body is not JSON', () => {
    expect(toApiError(401, {}, '/x').code).toBe('unauthenticated');
    expect(toApiError(502, null, '/x').code).toBe('error');
  });
});

describe('authRedirect', () => {
  const e = (status: number, code: string) => new OpsApiError(status, code, '');
  it('maps 401 to sign-in, marking an expired session', () => {
    expect(authRedirect(e(401, 'unauthenticated'))).toEqual({ path: '/sign-in', ended: false });
    expect(authRedirect(e(401, 'expired'))).toEqual({ path: '/sign-in', ended: true });
  });
  it('maps two_step_required to the challenge and leaves other errors alone', () => {
    expect(authRedirect(e(403, 'two_step_required'))).toEqual({ path: '/two-step', ended: false });
    expect(authRedirect(e(403, 'step_up_required'))).toBeNull();
    expect(authRedirect(e(409, 'same_plan'))).toBeNull();
    expect(authRedirect(new Error('network'))).toBeNull();
  });
});

describe('queryString', () => {
  it('leaves out empty and false values', () => {
    expect(queryString({ q: 'bak', plan: '', overFairUse: false, page: 2 })).toBe('?q=bak&page=2');
    expect(queryString({ q: undefined })).toBe('');
  });
});
