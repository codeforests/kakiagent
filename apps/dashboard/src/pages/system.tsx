import { Button, EmptyState } from '@kaki/ui';
import { Link } from 'react-router';
import { useSignOut } from '../lib/sign-out.ts';
import { useSwitchWorkspace, useWorkspaces } from '../lib/workspaces.ts';

/** SCR-APP-059 system pages: not found, no permission, offline, tenant suspended, session expired. */

export function NotFound() {
  return (
    <EmptyState
      title="We can't find that page"
      action={
        <Button asChild>
          <Link to="/">Go to Home</Link>
        </Button>
      }
    >
      The link may be old, or the page may have moved.
    </EmptyState>
  );
}

export function NoPermission() {
  return (
    <EmptyState title="You don't have access to this page">
      Ask your account owner if you need it.
    </EmptyState>
  );
}

export function Offline() {
  return (
    <EmptyState title="You're offline">
      We'll reconnect as soon as your connection is back.
    </EmptyState>
  );
}

/**
 * The active workspace is suspended by KakiAgent (FEAT-070 ui-design SCR-APP-059): no reason
 * is shown to members (D8). Sign out, or switch to another workspace the user belongs to.
 */
export function TenantSuspended({ name }: { name: string }) {
  const signOut = useSignOut();
  const workspaces = useWorkspaces();
  const switchTo = useSwitchWorkspace();
  const others = workspaces.data?.workspaces.filter((w) => !w.current) ?? [];
  return (
    <main id="main" className="auth">
      <div className="auth__card">
        <h1 className="page-title">This account is suspended</h1>
        <p className="auth__body">
          {name}&apos;s KakiAgent account is suspended, so the assistant isn&apos;t replying and the
          dashboard is closed. Nothing has been deleted. Contact KakiAgent support to restore
          access.
        </p>
        {others.length > 0 && (
          <section className="suspended-workspaces" aria-labelledby="other-workspaces">
            <h2 className="section-title" id="other-workspaces">
              Your other workspaces
            </h2>
            <ul>
              {others.map((w) => (
                <li key={w.id}>
                  <span>{w.name}</span>
                  <Button
                    variant="secondary"
                    disabled={switchTo.isPending}
                    onClick={() => switchTo.mutate(w.id)}
                  >
                    Switch<span className="sr-only"> to {w.name}</span>
                  </Button>
                </li>
              ))}
            </ul>
          </section>
        )}
        <Button variant="secondary" disabled={signOut.isPending} onClick={() => signOut.mutate()}>
          Sign out
        </Button>
      </div>
    </main>
  );
}

export function SessionExpired() {
  return (
    <main id="main" className="auth">
      <EmptyState
        title="Your session has ended"
        action={
          <Button asChild>
            <Link to="/sign-in">Sign in again</Link>
          </Button>
        }
      >
        For your security, please sign in again.
      </EmptyState>
    </main>
  );
}
