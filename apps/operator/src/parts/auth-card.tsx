import type { ReactNode } from 'react';

/**
 * The centred sign-in card (SCR-OPS-001): the wordmark and the "Operator console" label
 * above the heading, so it can't be mistaken for the dashboard sign-in.
 */
export function AuthCard({ children, busy = false }: { children: ReactNode; busy?: boolean }) {
  return (
    <main id="main" className="auth" aria-busy={busy || undefined}>
      <div className="auth__card">
        <div className="auth__head">
          <p className="auth__brand">KakiAgent</p>
          <span className="ops__label">Operator console</span>
        </div>
        {children}
      </div>
    </main>
  );
}
