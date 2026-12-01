import { Button } from '@kaki/ui';
import { useMutation } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { useLocation } from 'react-router';
import { api, errorCode } from '../lib/api.ts';
import { Field } from '../lib/field.tsx';
import { AuthCard } from '../parts/auth-card.tsx';

/** SCR-OPS-001 sign-in: email a single-use link (non-enumerating, FEAT-070 §3). */
export function SignInPage() {
  const location = useLocation();
  const ended = Boolean((location.state as { ended?: boolean } | null)?.ended);
  const [email, setEmail] = useState('');
  const [sentTo, setSentTo] = useState<string | null>(null);
  const link = useMutation({
    mutationFn: (to: string) => api.requestLink(to),
    onSuccess: (_, to) => setSentTo(to),
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const to = email.trim();
    if (to) link.mutate(to);
  };

  if (sentTo)
    return (
      <AuthCard>
        <h1 className="page-title">Check your email</h1>
        <p className="auth__body">
          If {sentTo} is an operator account, a sign-in link is on its way. It works once, for 15
          minutes.
        </p>
        <Button
          variant="secondary"
          onClick={() => {
            setSentTo(null);
            link.reset();
          }}
        >
          Use a different email
        </Button>
      </AuthCard>
    );

  const code = link.isError ? errorCode(link.error) : null;
  return (
    <AuthCard>
      <h1 className="page-title">Operator sign-in</h1>
      {ended && !link.isError && (
        <div className="alert alert--info" role="status">
          <p>Your session ended. Sign in again.</p>
        </div>
      )}
      <form className="auth__form" onSubmit={submit} noValidate={false}>
        <Field
          id="ops-email"
          label="Work email"
          help="For KakiAgent staff only. Businesses sign in at the dashboard."
        >
          <input
            id="ops-email"
            className="input"
            type="email"
            autoComplete="username"
            required
            maxLength={254}
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            aria-describedby="ops-email-help"
          />
        </Field>
        {link.isError &&
          (code === 'rate_limited' ? (
            <div className="alert alert--warning" role="alert">
              <p>Too many sign-in links. Wait 15 minutes and try again.</p>
            </div>
          ) : (
            <div className="alert alert--danger" role="alert">
              <p>Something went wrong. Try again.</p>
            </div>
          ))}
        <Button
          type="submit"
          className="auth__wide"
          disabled={link.isPending}
          aria-busy={link.isPending || undefined}
        >
          {link.isPending ? 'Sending…' : 'Email me a sign-in link'}
        </Button>
      </form>
    </AuthCard>
  );
}
