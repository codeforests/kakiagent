import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { Button, ConfirmDialog, FormDialog, SkipLink } from '@kaki/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { Navigate, NavLink, Outlet, useNavigate } from 'react-router';
import { api, ME_KEY } from './lib/api.ts';
import { ALERTS_KEY } from './lib/alerts.ts';
import { INCIDENTS_KEY } from './lib/incidents.ts';
import { runWithStepUp } from './lib/step-up.ts';
import { RecoveryCodesView } from './parts/recovery-codes.tsx';
import { StepUpCodeField } from './parts/step-up-field.tsx';
import { useStepUpField } from './parts/use-step-up.ts';

// 24-px outline icons for the sidebar (design.md §2.4). Decorative: the label names the area.
// Only built areas show (FEAT-070 D15).
const NAV = [
  ['Tenants', '/tenants', 'M4 3h16v18H4zM9 7h1M14 7h1M9 11h1M14 11h1M9 15h1M14 15h1'],
  ['Alerts', '/alerts', 'M6 16V11a6 6 0 1 1 12 0v5l2 2H4zM10 21h4'],
  ['Incidents', '/incidents', 'M12 3l8 3v6c0 4.5-3.4 8.3-8 9-4.6-.7-8-4.5-8-9V6z'],
  ['Legal documents', '/legal', 'M6 3h9l4 4v14H6zM14 3v5h5M9 12h7M9 16h7'],
  [
    'Operator audit',
    '/audit',
    'M10 6h11M10 12h11M10 18h11M3 6l1.5 1.5L7 5M3 12l1.5 1.5L7 11M3 18l1.5 1.5L7 17',
  ],
] as const;

/**
 * Operator console shell (SCR-OPS-*, design.md §4.9 OPS): dark sidebar, the permanent
 * "Operator console" label, and the account menu. A session still owing its code goes
 * back to the challenge or to authenticator setup.
 */
export function OperatorShell() {
  const me = useQuery({ queryKey: ME_KEY, queryFn: api.me });
  // SCR-OPS-006: the open count beside "Alerts", refetched every minute.
  const openAlerts = useQuery({
    queryKey: [...ALERTS_KEY, 'count'],
    queryFn: () => api.alerts({ state: 'open' }),
    select: (d) => d.openCount,
    refetchInterval: 60_000,
    enabled: me.data?.state === 'ok',
  });
  // SCR-OPS-007: the open incident count beside "Incidents", refetched every minute.
  const openIncidents = useQuery({
    queryKey: [...INCIDENTS_KEY, 'list', 'count'],
    queryFn: () => api.incidents({ status: 'open' }),
    select: (d) => d.openCount,
    refetchInterval: 60_000,
    enabled: me.data?.state === 'ok',
  });
  const navCount = (to: string) =>
    to === '/alerts' ? openAlerts.data : to === '/incidents' ? openIncidents.data : undefined;
  if (me.data?.state === 'challenge') return <Navigate to="/two-step" replace />;
  if (me.data?.state === 'enrol') return <Navigate to="/two-step/setup" replace />;
  return (
    <div className="ops">
      <SkipLink />
      <nav className="ops__sidebar" aria-label="Operator">
        <div className="ops__brand">KakiAgent</div>
        <ul>
          {NAV.map(([label, to, path]) => (
            <li key={to}>
              <NavLink to={to} className="ops__nav-item">
                <svg
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.75"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d={path} />
                </svg>
                {label}
                {!!navCount(to) && (
                  <span className="ops__nav-count">
                    {navCount(to)}
                    <span className="sr-only"> open</span>
                  </span>
                )}
              </NavLink>
            </li>
          ))}
        </ul>
      </nav>
      <header className="ops__topbar">
        <span className="ops__label">Operator console</span>
        {me.data && (
          <AccountMenu
            name={me.data.operator.name}
            email={me.data.operator.email}
            stepUpFresh={me.data.stepUpFresh}
          />
        )}
      </header>
      <Outlet />
    </div>
  );
}

function useSignOut(everywhere: boolean) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  return useMutation({
    mutationFn: () => api.signOut(everywhere),
    onSettled: () => {
      queryClient.clear();
      void navigate('/sign-in', { replace: true, state: null });
    },
  });
}

/** The top bar's account menu: recovery codes, sign out, sign out everywhere. */
function AccountMenu({
  name,
  email,
  stepUpFresh,
}: {
  name: string;
  email: string;
  stepUpFresh: boolean;
}) {
  const signOut = useSignOut(false);
  const signOutEverywhere = useSignOut(true);
  const [confirmAll, setConfirmAll] = useState(false);
  const [codesOpen, setCodesOpen] = useState(false);
  return (
    <>
      {/* Non-modal: a modal menu aria-hides the page while its links stay focusable. */}
      <DropdownMenu.Root modal={false}>
        <DropdownMenu.Trigger className="ops__account" aria-haspopup="menu">
          {name}
          <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.75"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="m6 9 6 6 6-6" />
          </svg>
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content className="menu" align="end" sideOffset={8}>
            <DropdownMenu.Label className="menu__label">{email}</DropdownMenu.Label>
            <DropdownMenu.Item className="menu__item" onSelect={() => setCodesOpen(true)}>
              Recovery codes…
            </DropdownMenu.Item>
            <DropdownMenu.Separator className="menu__divider" />
            <DropdownMenu.Item className="menu__item" onSelect={() => signOut.mutate()}>
              Sign out
            </DropdownMenu.Item>
            <DropdownMenu.Item
              className="menu__item menu__item--danger"
              onSelect={() => setConfirmAll(true)}
            >
              Sign out everywhere
            </DropdownMenu.Item>
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
      <ConfirmDialog
        open={confirmAll}
        onOpenChange={setConfirmAll}
        title="Sign out of every device?"
        confirmLabel="Sign out everywhere"
        confirmVariant="danger"
        busy={signOutEverywhere.isPending}
        busyLabel="Signing out…"
        onConfirm={() => signOutEverywhere.mutate()}
      >
        <p>You&apos;ll need your email link and authenticator code again.</p>
      </ConfirmDialog>
      {codesOpen && (
        <RegenerateCodesDialog
          email={email}
          stepUpFresh={stepUpFresh}
          onClose={() => setCodesOpen(false)}
        />
      )}
    </>
  );
}

/** "Recovery codes…": step-up, then ten new codes (the old ones stop working). */
function RegenerateCodesDialog({
  email,
  stepUpFresh,
  onClose,
}: {
  email: string;
  stepUpFresh: boolean;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const field = useStepUpField(!stepUpFresh);
  const [codes, setCodes] = useState<string[] | null>(null);
  const regenerate = useMutation({
    mutationFn: (code: ReturnType<typeof field.body>) =>
      runWithStepUp({
        code: code === 'invalid' ? null : code,
        stepUp: api.stepUp,
        action: api.regenerateRecoveryCodes,
      }),
    onSuccess: (r) => {
      void queryClient.invalidateQueries({ queryKey: ME_KEY });
      if (r.ok) setCodes(r.value.recoveryCodes);
      else field.require();
    },
    onError: (err) => {
      field.handleError(err);
    },
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const body = field.body();
    if (body === 'invalid') return;
    regenerate.mutate(body);
  };
  const otherError =
    regenerate.isError && !field.error && !field.locked ? (
      <div className="alert alert--danger" role="alert">
        <p>Something went wrong. Try again.</p>
      </div>
    ) : null;
  return (
    <FormDialog
      open
      onOpenChange={(open) => (open ? undefined : onClose())}
      title={codes ? 'New recovery codes' : 'Get new recovery codes?'}
      busy={regenerate.isPending}
    >
      {codes ? (
        <div className="dialog-stack">
          <RecoveryCodesView
            codes={codes}
            email={email}
            continueLabel="Done"
            onContinue={onClose}
            headingLevel={2}
          />
        </div>
      ) : (
        <form className="dialog-stack" onSubmit={submit} noValidate>
          <p className="kaki-dialog__body">
            Your current recovery codes stop working and you get ten new ones.
          </p>
          <StepUpCodeField field={field} id="regen-code" disabled={regenerate.isPending} />
          {otherError}
          <div className="kaki-dialog__actions">
            <Button
              type="button"
              variant="secondary"
              onClick={onClose}
              disabled={regenerate.isPending}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              disabled={regenerate.isPending}
              aria-busy={regenerate.isPending || undefined}
            >
              {regenerate.isPending ? 'Generating…' : 'Get new codes'}
            </Button>
          </div>
        </form>
      )}
    </FormDialog>
  );
}
