import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Button } from '@kaki/ui';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Navigate, useNavigate } from 'react-router';
import { api, ME_KEY, OpsApiError } from '../lib/api.ts';
import {
  codeFormatError,
  lockedText,
  recoveryUsedToast,
  secondFactor,
  wrongCodeText,
  type CodeKind,
} from '../lib/codes.ts';
import { AuthCard } from '../parts/auth-card.tsx';
import { CodeField } from '../parts/code-field.tsx';
import { useLockClock } from '../parts/use-lock.ts';

/** SCR-OPS-001 challenge: the authenticator code (or a recovery code) after the link. */
export function TwoStepPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const me = useQuery({ queryKey: ME_KEY, queryFn: api.me });
  const [kind, setKind] = useState<CodeKind>('totp');
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const lock = useLockClock();

  const challenge = useMutation({
    mutationFn: () => api.challenge(secondFactor(kind, code)),
    onSuccess: (r) => {
      queryClient.removeQueries({ queryKey: ME_KEY });
      void navigate('/tenants', {
        replace: true,
        state: kind === 'recovery' ? { toast: recoveryUsedToast(r.recoveryCodesLeft) } : null,
      });
    },
    onError: (err) => {
      if (err instanceof OpsApiError && err.code === 'locked') {
        lock.lockUntil(err.until);
        setError(null);
        return;
      }
      setError(wrongCodeText(err) ?? null);
    },
  });

  // A refused code keeps focus in the field (ui-design: focus stays in the field).
  useEffect(() => {
    if (error) inputRef.current?.focus();
  }, [error, challenge.submittedAt]);

  if (me.data?.state === 'enrol') return <Navigate to="/two-step/setup" replace />;
  if (me.data?.state === 'ok') return <Navigate to="/tenants" replace />;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const formatError = codeFormatError(kind, code);
    if (formatError) {
      setError(formatError);
      inputRef.current?.focus();
      return;
    }
    setError(null);
    challenge.mutate();
  };

  const failed = challenge.isError && !error && !lock.locked;
  return (
    <AuthCard busy={me.isPending}>
      <h1 className="page-title">Enter your authenticator code</h1>
      <form className="auth__form" onSubmit={submit} noValidate>
        {lock.locked && (
          <div className="alert alert--danger" role="alert">
            <p>{lockedText(challenge.error) ?? 'Too many wrong codes. Try again later.'}</p>
          </div>
        )}
        <CodeField
          id="ops-code"
          kind={kind}
          onKindChange={(k) => {
            setKind(k);
            setError(null);
          }}
          value={code}
          onChange={setCode}
          error={error}
          disabled={lock.locked || challenge.isPending}
          inputRef={inputRef}
        />
        {failed && (
          <div className="alert alert--danger" role="alert">
            <p>Something went wrong. Try again.</p>
          </div>
        )}
        <Button
          type="submit"
          className="auth__wide"
          disabled={lock.locked || challenge.isPending}
          aria-busy={challenge.isPending || undefined}
        >
          {challenge.isPending ? 'Checking…' : 'Continue'}
        </Button>
      </form>
    </AuthCard>
  );
}
