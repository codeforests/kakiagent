import type { OpsSecondFactorBody } from '@kaki/contracts';
import { OpsApiError } from './api.ts';
import { clockTime } from './format.ts';

/** Authenticator and recovery code helpers (SCR-OPS-001 challenge, enrol, step-up). */

export type CodeKind = 'totp' | 'recovery';

/** What the operator typed, without spaces and hyphens ("123 456" → "123456"). */
export const normaliseCode = (code: string) => code.replace(/[\s-]/g, '');

export const isTotpCode = (code: string) => /^\d{6}$/.test(normaliseCode(code));

/** The manual key in groups of four, for typing into the app. */
export const formatKey = (secret: string) =>
  secret.replace(/\s/g, '').replace(/(.{4})(?=.)/g, '$1 ');

/** The request body for a code of either kind. */
export function secondFactor(kind: CodeKind, code: string): OpsSecondFactorBody {
  return kind === 'totp' ? { code: normaliseCode(code) } : { recoveryCode: code.trim() };
}

/** The format error shown before sending, or null when the code can be sent. */
export function codeFormatError(kind: CodeKind, code: string) {
  if (kind === 'totp')
    return isTotpCode(code) ? null : 'Enter the 6 digits from your authenticator app.';
  return code.trim().length >= 8 ? null : 'Enter one of your recovery codes.';
}

/** "That code didn't work. {n} tries left." for a 400 `code_invalid`, else null. */
export function wrongCodeText(err: unknown, base = "That code didn't work.") {
  if (!(err instanceof OpsApiError) || err.code !== 'code_invalid') return null;
  const n = err.attemptsLeft;
  return n === null ? base : `${base} ${n} ${n === 1 ? 'try' : 'tries'} left.`;
}

/** "Too many wrong codes. Try again after 2:05 pm." for a 423 `locked`, else null. */
export function lockedText(err: unknown) {
  if (!(err instanceof OpsApiError) || err.code !== 'locked') return null;
  return err.until
    ? `Too many wrong codes. Try again after ${clockTime(err.until)}.`
    : 'Too many wrong codes. Try again in 15 minutes.';
}

/** The text of the recovery codes file. */
export function recoveryCodesFile(codes: string[], email: string) {
  return [
    `KakiAgent operator recovery codes for ${email}`,
    '',
    'Each code works once if you lose your authenticator app.',
    '',
    ...codes,
    '',
  ].join('\n');
}

/** Saves the codes as a text file (the operator app is not sandboxed). */
export function downloadRecoveryCodes(codes: string[], email: string) {
  const url = URL.createObjectURL(
    new Blob([recoveryCodesFile(codes, email)], { type: 'text/plain' }),
  );
  const a = document.createElement('a');
  a.href = url;
  a.download = 'kakiagent-operator-recovery-codes.txt';
  a.click();
  URL.revokeObjectURL(url);
}

/** The toast after signing in with a recovery code (warning when two or fewer remain). */
export function recoveryUsedToast(left: number) {
  return left <= 2
    ? {
        text: `Recovery code used. ${left} left. Generate new ones from the account menu.`,
        tone: 'warning' as const,
      }
    : { text: `Recovery code used. ${left} left.`, tone: 'info' as const };
}
