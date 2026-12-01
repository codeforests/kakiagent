import { describe, expect, it } from 'vitest';
import { OpsApiError } from './api.ts';
import {
  codeFormatError,
  formatKey,
  isTotpCode,
  lockedText,
  normaliseCode,
  recoveryUsedToast,
  secondFactor,
  wrongCodeText,
} from './codes.ts';
import { tokenFrom } from './auth-route.ts';

describe('code input', () => {
  it('normalises spaces and hyphens', () => {
    expect(normaliseCode(' 123 456 ')).toBe('123456');
    expect(normaliseCode('123-456')).toBe('123456');
    expect(isTotpCode('123 456')).toBe(true);
    expect(isTotpCode('12345')).toBe(false);
    expect(isTotpCode('12345a')).toBe(false);
  });
  it('builds the body for either kind', () => {
    expect(secondFactor('totp', '123 456')).toEqual({ code: '123456' });
    expect(secondFactor('recovery', ' abcde-fghij ')).toEqual({ recoveryCode: 'abcde-fghij' });
  });
  it('checks the format before sending', () => {
    expect(codeFormatError('totp', '123456')).toBeNull();
    expect(codeFormatError('totp', '123')).toMatch(/6 digits/);
    expect(codeFormatError('recovery', 'abcd')).toMatch(/recovery codes/);
    expect(codeFormatError('recovery', 'abcde-fghij')).toBeNull();
  });
});

describe('formatKey', () => {
  it('groups the base32 key in fours', () => {
    expect(formatKey('JBSWY3DPEHPK3PXPJBSWY3DP')).toBe('JBSW Y3DP EHPK 3PXP JBSW Y3DP');
    expect(formatKey('ABCDEF')).toBe('ABCD EF');
  });
});

describe('code errors', () => {
  it('words a refused code with the tries left', () => {
    const err = new OpsApiError(400, 'code_invalid', '', { attemptsLeft: 3 });
    expect(wrongCodeText(err)).toBe("That code didn't work. 3 tries left.");
    expect(wrongCodeText(new OpsApiError(400, 'code_invalid', '', { attemptsLeft: 1 }))).toBe(
      "That code didn't work. 1 try left.",
    );
    expect(wrongCodeText(new OpsApiError(409, 'wrong_state', ''))).toBeNull();
  });
  it('words a lock with its SGT end time', () => {
    const err = new OpsApiError(423, 'locked', '', { until: '2026-12-01T06:15:00Z' });
    expect(lockedText(err)).toBe('Too many wrong codes. Try again after 2:15 pm.');
    expect(lockedText(new Error('x'))).toBeNull();
  });
  it('warns when two or fewer recovery codes are left', () => {
    expect(recoveryUsedToast(5)).toEqual({ text: 'Recovery code used. 5 left.', tone: 'info' });
    expect(recoveryUsedToast(2).tone).toBe('warning');
    expect(recoveryUsedToast(2).text).toMatch(/account menu/);
  });
});

describe('tokenFrom', () => {
  it('reads the token from the hash, or the query', () => {
    expect(tokenFrom('#token=abc', '')).toBe('abc');
    expect(tokenFrom('', '?token=def')).toBe('def');
    expect(tokenFrom('', '')).toBeNull();
  });
});
