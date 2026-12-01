import { Button } from '@kaki/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Navigate, useNavigate } from 'react-router';
import { api, ME_KEY, OpsApiError } from '../lib/api.ts';
import { codeFormatError, formatKey, lockedText, wrongCodeText } from '../lib/codes.ts';
import { AuthCard } from '../parts/auth-card.tsx';
import { CodeField } from '../parts/code-field.tsx';
import { CopyButton } from '../parts/copy-button.tsx';
import { QrCode } from '../parts/qr-code.tsx';
import { RecoveryCodesView } from '../parts/recovery-codes.tsx';
import { useLockClock } from '../parts/use-lock.ts';

const WRONG = "That code didn't work. Check the time on your phone and try again.";

/** SCR-OPS-001 enrol: scan or type the key, confirm a code, then save the recovery codes. */
export function TwoStepSetupPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const me = useQuery({ queryKey: ME_KEY, queryFn: api.me });
  const enrol = useMutation({ mutationFn: api.enrolStart });
  const started = useRef(false);
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [codes, setCodes] = useState<string[] | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const lock = useLockClock();
  const { mutate: start } = enrol;
  const enrolling = me.data?.state === 'enrol';

  useEffect(() => {
    if (!enrolling || started.current) return;
    started.current = true;
    start();
  }, [enrolling, start]);

  const confirm = useMutation({
    mutationFn: () => api.enrolConfirm(code),
    onSuccess: (r) => setCodes(r.recoveryCodes),
    onError: (err) => {
      if (err instanceof OpsApiError && err.code === 'locked') {
        lock.lockUntil(err.until);
        setError(null);
        return;
      }
      setError(wrongCodeText(err) ? WRONG : null);
    },
  });

  useEffect(() => {
    if (error) inputRef.current?.focus();
  }, [error, confirm.submittedAt]);

  if (codes)
    return (
      <AuthCard>
        <RecoveryCodesView
          codes={codes}
          email={me.data?.operator.email ?? ''}
          continueLabel="Continue to tenants"
          onContinue={() => {
            queryClient.removeQueries({ queryKey: ME_KEY });
            void navigate('/tenants', { replace: true });
          }}
        />
      </AuthCard>
    );
  if (me.data?.state === 'challenge') return <Navigate to="/two-step" replace />;
  if (me.data?.state === 'ok') return <Navigate to="/tenants" replace />;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const formatError = codeFormatError('totp', code);
    if (formatError) {
      setError(formatError);
      inputRef.current?.focus();
      return;
    }
    setError(null);
    confirm.mutate();
  };

  const failed = (enrol.isError || (confirm.isError && !error)) && !lock.locked;
  return (
    <AuthCard busy={me.isPending || enrol.isPending}>
      <h1 className="page-title">Set up your authenticator</h1>
      <p className="auth__body">
        Operators must use an authenticator app. Scan this code, then enter the 6-digit code it
        shows.
      </p>
      {enrol.data ? (
        <>
          <div className="qr-plate">
            <QrCode uri={enrol.data.otpauthUri} />
          </div>
          <p className="auth__caption">Can&apos;t scan? Enter this key:</p>
          <div className="setup-key-row">
            <p className="setup-key">{formatKey(enrol.data.secret)}</p>
            <CopyButton text={enrol.data.secret} />
          </div>
        </>
      ) : (
        !enrol.isError && <div className="skeleton-qr" aria-hidden="true" />
      )}
      <form className="auth__form" onSubmit={submit} noValidate>
        {lock.locked && (
          <div className="alert alert--danger" role="alert">
            <p>{lockedText(confirm.error) ?? 'Too many wrong codes. Try again later.'}</p>
          </div>
        )}
        <CodeField
          id="ops-enrol-code"
          kind="totp"
          allowRecovery={false}
          value={code}
          onChange={setCode}
          error={error}
          disabled={!enrol.data || lock.locked || confirm.isPending}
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
          disabled={!enrol.data || lock.locked || confirm.isPending}
          aria-busy={confirm.isPending || undefined}
        >
          {confirm.isPending ? 'Checking…' : 'Confirm'}
        </Button>
      </form>
    </AuthCard>
  );
}
