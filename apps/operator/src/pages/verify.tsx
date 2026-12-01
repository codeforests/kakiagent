import { Button } from '@kaki/ui';
import { useMutation } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { api, errorCode } from '../lib/api.ts';
import { tokenFrom } from '../lib/auth-route.ts';
import { AuthCard } from '../parts/auth-card.tsx';

/**
 * SCR-OPS-001 verifying: the token leaves the address bar (`history.replaceState`) before
 * the POST, then the session goes to the challenge or to authenticator setup.
 */
export function VerifyPage() {
  const navigate = useNavigate();
  const [token] = useState(() => tokenFrom(window.location.hash, window.location.search));
  const started = useRef(false);
  const verify = useMutation({
    mutationFn: (t: string) => api.verify(t),
    onSuccess: (r) =>
      void navigate(r.state === 'enrol' ? '/two-step/setup' : '/two-step', { replace: true }),
  });
  const { mutate } = verify;

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    window.history.replaceState(window.history.state, '', window.location.pathname);
    if (token) mutate(token);
  }, [token, mutate]);

  const invalid = !token || (verify.isError && errorCode(verify.error) === 'link_invalid');
  if (invalid)
    return (
      <AuthCard>
        <h1 className="page-title">This link doesn&apos;t work</h1>
        <p className="auth__body">
          It may have expired or been used already. Links work once, for 15 minutes.
        </p>
        <Button asChild>
          <Link to="/sign-in">Get a new link</Link>
        </Button>
      </AuthCard>
    );
  if (verify.isError)
    return (
      <AuthCard>
        <h1 className="page-title">Signing you in</h1>
        <div className="alert alert--danger" role="alert">
          <p>Something went wrong. Try again.</p>
        </div>
        <Button asChild>
          <Link to="/sign-in">Get a new link</Link>
        </Button>
      </AuthCard>
    );
  return (
    <AuthCard busy>
      <h1 className="page-title">Signing you in…</h1>
      <div className="skeleton-line" aria-hidden="true" />
    </AuthCard>
  );
}
