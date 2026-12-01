import type { Me } from '@kaki/contracts';
import { Button, ConfirmDialog, MetaGrid, SkipLink } from '@kaki/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { api, ApiError } from '../lib/api.ts';
import { useNow } from '../lib/approvals.ts';
import { closedText } from '../lib/deleting.ts';
import { useExportOverview } from '../lib/export.ts';
import { useToast } from '../lib/form.ts';
import {
  dateText,
  DELETION_KEY,
  deleteOnText,
  personName,
  reconnectText,
  timeText,
} from '../lib/ownership.ts';
import { ReauthCancelled, useReauthGuard } from '../lib/reauth.ts';
import { useSignOut } from '../lib/sign-out.ts';
import { useSwitchWorkspace, useWorkspaces } from '../lib/workspaces.ts';
import { ExportPanel } from '../pages/export.tsx';
import { AccountMenu } from './account-menu.tsx';
import { ReauthProvider } from './reauth-dialog.tsx';
import { TenantSwitcher } from './tenant-switcher.tsx';

type Deleting = { name: string; deletion: NonNullable<NonNullable<Me['tenant']>['deletion']> };

function useDeletion() {
  return useQuery({
    queryKey: DELETION_KEY,
    queryFn: api.tenantDeletion,
    retry: (n, err) => !(err instanceof ApiError) && n < 1,
  });
}

/**
 * The Owner's shell while the business is scheduled for deletion (SCR-APP-053 scheduled state,
 * FEAT-010 ui-design, D5): a focused shell (top bar only), banner 6 with Restore, the schedule,
 * Restore (re-auth) and the export card. Every other page is closed by the API.
 */
export function DeletingOwnerShell({ me }: { me: Me }) {
  const tenant = me.tenant!;
  const deletion = tenant.deletion;
  return (
    <ReauthProvider>
      <div className="shell shell--focused">
        <SkipLink />
        <header className="topbar">
          <TenantSwitcher name={tenant.name} onLost={() => undefined} />
          <AccountMenu email={me.user.email} name={me.user.displayName} workspace />
        </header>
        <main id="main" className="content" tabIndex={-1}>
          {deletion ? (
            <Scheduled current={{ name: tenant.name, deletion }} />
          ) : (
            <div className="card" aria-busy="true" aria-label="Loading">
              <div className="skeleton-field" />
            </div>
          )}
        </main>
      </div>
    </ReauthProvider>
  );
}

function Scheduled({ current }: { current: Deleting }) {
  const { name } = current;
  const now = useNow(60_000);
  const view = useDeletion();
  const exports = useExportOverview(true);
  const [toast, setToast] = useToast();
  const [restoring, setRestoring] = useState(false);
  const opener = useRef<HTMLButtonElement | null>(null);
  const deletion = view.data ?? null;
  const deleteAfter = deletion?.deleteAfter ?? current.deletion.deleteAfter;
  const requestedAt = deletion?.requestedAt ?? current.deletion.requestedAt;
  const restorable = deletion ? deletion.restorable : true;

  const open = (el: HTMLButtonElement) => {
    opener.current = el;
    setRestoring(true);
  };

  return (
    <>
      <div className="banners">
        <div
          className="banner banner--danger"
          role="region"
          aria-label="Scheduled for deletion"
          data-testid="deletion-banner"
        >
          <p className="banner__text">
            {name} will be deleted on {dateText(deleteAfter)}. AI and channels are off.
          </p>
          {restorable && (
            <Button
              variant="secondary"
              className="banner__action"
              onClick={(e) => open(e.currentTarget)}
            >
              Restore business
            </Button>
          )}
        </div>
      </div>
      <div className="ownership-page">
        <div className="page-header">
          <div className="page-header__text">
            <h1 className="page-title">Scheduled for deletion</h1>
          </div>
        </div>
        {toast && (
          <div className="toast" role="status">
            {toast}
          </div>
        )}
        <section className="card stack" aria-labelledby="deletion-title">
          <h2 className="section-title" id="deletion-title">
            {name}
          </h2>
          <MetaGrid
            items={[
              {
                label: 'Deletion requested',
                value: deletion?.requestedBy
                  ? `${timeText(requestedAt)} by ${personName(deletion.requestedBy)}`
                  : timeText(requestedAt),
              },
              {
                label: 'Permanently deleted on',
                value: deleteOnText(deleteAfter, now),
                testId: 'deletion-date',
              },
            ]}
          />
          {restorable ? (
            <>
              <p>
                Until then you can restore everything: conversations, contacts, knowledge, settings
                and your team. Channels stay off until you turn them on again.
              </p>
              <div>
                <Button onClick={(e) => open(e.currentTarget)}>Restore business…</Button>
              </div>
            </>
          ) : (
            <p>Deletion is in progress.</p>
          )}
        </section>
        <ExportPanel overview={exports} onToast={setToast} />
      </div>
      <RestoreDialog
        name={name}
        open={restoring}
        onOpenChange={setRestoring}
        onCloseAutoFocus={(e) => {
          e.preventDefault();
          opener.current?.focus();
        }}
      />
    </>
  );
}

function RestoreDialog({
  name,
  open,
  onOpenChange,
  onCloseAutoFocus,
}: {
  name: string;
  open: boolean;
  onOpenChange: (o: boolean) => void;
  onCloseAutoFocus: (e: Event) => void;
}) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { guard } = useReauthGuard();
  const restore = useMutation({
    mutationFn: () => guard(() => api.restoreDeletion()),
    onSuccess: (r) => {
      onOpenChange(false);
      qc.setQueryData<Me>(['me'], (old) =>
        old?.tenant ? { ...old, tenant: { ...old.tenant, status: 'active', deletion: null } } : old,
      );
      void qc.invalidateQueries({ queryKey: DELETION_KEY });
      void navigate('/settings/channels', {
        state: {
          toast: `${name} is restored.`,
          reconnect: reconnectText(r.channelsToReconnect),
        },
      });
      void qc.invalidateQueries({ queryKey: ['me'] });
    },
    onError: (err) => {
      if (err instanceof ApiError && err.code === 'purge_started')
        void qc.invalidateQueries({ queryKey: DELETION_KEY });
    },
  });
  const tooLate = restore.error instanceof ApiError && restore.error.code === 'purge_started';
  const failed = restore.isError && !(restore.error instanceof ReauthCancelled);
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={(o) => {
        if (!o) restore.reset();
        onOpenChange(o);
      }}
      title={`Restore ${name}?`}
      confirmLabel="Restore business"
      busy={restore.isPending}
      busyLabel="Restoring…"
      confirmDisabled={tooLate}
      onConfirm={() => restore.mutate()}
      onCloseAutoFocus={onCloseAutoFocus}
      alert={
        failed && (
          <div className="alert alert--danger" role="alert">
            <p>
              {tooLate
                ? "It's too late to restore: deletion has started."
                : "We couldn't restore the business. Check your connection and try again."}
            </p>
          </div>
        )
      }
    >
      <p>
        Your team gets access again and everything comes back. The AI stays off on each channel
        until you turn it on or reconnect it.
      </p>
    </ConfirmDialog>
  );
}

/**
 * SCR-APP-059 "Scheduled for deletion" for every member except the Owner (FEAT-010 ui-design,
 * D5): the suspended page's layout, with Switch business and Sign out.
 */
export function TenantDeletingClosed({ me }: { me: Me }) {
  const signOut = useSignOut();
  const workspaces = useWorkspaces();
  const switchTo = useSwitchWorkspace();
  const view = useDeletion();
  const tenant = me.tenant!;
  const others = workspaces.data?.workspaces.filter((w) => !w.current) ?? [];
  const deleteAfter = view.data?.deleteAfter ?? tenant.deletion?.deleteAfter;
  return (
    <main id="main" className="auth">
      <div className="auth__card">
        <h1 className="page-title">{tenant.name} is scheduled for deletion</h1>
        <p className="auth__body" data-testid="deletion-closed">
          {closedText(
            deleteAfter ? dateText(deleteAfter) : 'a date the Owner chose',
            view.data?.requestedBy?.name,
          )}
        </p>
        {others.length > 0 && (
          <section className="suspended-workspaces" aria-labelledby="other-workspaces">
            <h2 className="section-title" id="other-workspaces">
              Switch business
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
