import { useState } from 'react';
import { OpsApiError } from '../lib/api.ts';
import {
  codeFormatError,
  lockedText,
  secondFactor,
  wrongCodeText,
  type CodeKind,
} from '../lib/codes.ts';

/**
 * The step-up state of one dialog: whether the code field shows, what was typed, and the
 * error to show for a refused or locked code.
 */
export function useStepUpField(needed: boolean) {
  const [show, setShow] = useState(needed);
  const [kind, setKind] = useState<CodeKind>('totp');
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [locked, setLocked] = useState<string | null>(null);
  return {
    show,
    kind,
    code,
    error,
    locked,
    reset: (stillNeeded: boolean) => {
      setShow(stillNeeded);
      setKind('totp');
      setCode('');
      setError(null);
      setLocked(null);
    },
    require: () => setShow(true),
    /** The body to send, or null when no code is needed; sets a format error when invalid. */
    body: (): ReturnType<typeof secondFactor> | null | 'invalid' => {
      if (!show) return null;
      const formatError = codeFormatError(kind, code);
      if (formatError) {
        setError(formatError);
        return 'invalid';
      }
      setError(null);
      return secondFactor(kind, code);
    },
    /** Shows a code error; true when the error was about the code. */
    handleError: (err: unknown) => {
      const lockText = lockedText(err);
      if (lockText) {
        setLocked(lockText);
        return true;
      }
      const wrong = wrongCodeText(err);
      if (wrong) {
        setError(wrong);
        setCode('');
        return true;
      }
      if (err instanceof OpsApiError && err.code === 'step_up_required') {
        setShow(true);
        return true;
      }
      return false;
    },
    setKind,
    setCode,
  };
}

export type StepUpField = ReturnType<typeof useStepUpField>;
