import {
  DELETION_GRACE_DAYS,
  TRANSFER_DAYS,
  type Me,
  type OwnershipTransfer,
  type OwnershipView,
  type TenantDeletion,
} from '@kaki/contracts';
import { Button, ConfirmDialog, EmptyState, ErrorState, FormDialog, MetaGrid } from '@kaki/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router';
import { api, ApiError } from '../lib/api.ts';
import { useNow } from '../lib/approvals.ts';
import { useExportOverview } from '../lib/export.ts';
import { describedBy, useToast } from '../lib/form.ts';
import {
  adminLabel,
  dateText,
  deleteConsequences,
  deleteErrorText,
  exportStateText,
  isPending,
  lastAnswerText,
  namesMatch,
  NAME_MISMATCH,
  OWNERSHIP_KEY,
  personName,
  timeText,
  transferErrorText,
  useOwnership,
} from '../lib/ownership.ts';
import { ReauthCancelled, useReauthGuard } from '../lib/reauth.ts';

const DAY_MS = 86_400_000;

/** Moves focus to the dialog's title (a step change inside one dialog, ui-design). */
function focusDialogTitle(inside: HTMLElement | null) {
  const title = inside
    ?.closest('[role="dialog"]')
    ?.querySelector<HTMLElement>('.kaki-dialog__title');
  if (!title) return;
  title.tabIndex = -1;
  title.focus();
}

function Breadcrumb() {
  return (
    <nav aria-label="Breadcrumb">
      <ol className="email-breadcrumb">
        <li>
          <Link to="/settings">Settings</Link>
        </li>
        <li aria-current="page">Ownership and deletion</li>
      </ol>
    </nav>
  );
}

/**
 * `/settings/ownership`: SCR-APP-053 Ownership and deletion (AUTH-06, AUTH-07, UC-07; FEAT-010
 * ui-design), Owner only. Transfer ownership to an active Admin (re-auth), cancel a pending
 * request, and schedule the business for deletion (export step, typed name, re-auth).
 */
export function OwnershipPage() {
  const me = useQuery({ queryKey: ['me'], queryFn: api.me });
  const owner = me.data ? me.data.role === 'owner' : undefined;
  const view = useOwnership(owner === true);
  const [toast, setToast] = useToast();
  const title = useRef<HTMLHeadingElement>(null);
  const forbidden =
    owner === false || (view.error instanceof ApiError && view.error.status === 403);
  const focusTitle = () => requestAnimationFrame(() => title.current?.focus());

  const header = (
    <>
      <Breadcrumb />
      <div className="page-header">
        <div className="page-header__text">
          <h1 className="page-title" ref={title} tabIndex={-1}>
            Ownership and deletion
          </h1>
        </div>
      </div>
    </>
  );

  if (forbidden)
    return (
      <div className="ownership-page">
        {header}
        <EmptyState title="You don't have access to this page">
          Only the Owner can transfer ownership or delete the business.
        </EmptyState>
      </div>
    );

  return (
    <div className="ownership-page">
      {header}
      {toast && (
        <div className="toast" role="status">
          {toast}
        </div>
      )}
      {view.isPending ? (
        <>
          {['Transfer ownership', 'Delete business'].map((t) => (
            <section className="card stack" key={t} aria-busy="true">
              <h2 className="section-title">{t}</h2>
              <div className="stack">
                <div className="skeleton-line export-skeleton__line" />
                <div className="skeleton-field export-skeleton__button" />
              </div>
            </section>
          ))}
        </>
      ) : view.isError ? (
        <section className="card stack">
          <ErrorState
            title="We couldn't load ownership and deletion."
            action={
              <Button variant="secondary" onClick={() => void view.refetch()}>
                Try again
              </Button>
            }
          />
        </section>
      ) : (
        <>
          <TransferCard data={view.data} onToast={setToast} onDone={focusTitle} />
          <DeleteCard business={me.data?.tenant?.name ?? ''} />
        </>
      )}
    </div>
  );
}

function TransferCard({
  data,
  onToast,
  onDone,
}: {
  data: OwnershipView;
  onToast: (m: string) => void;
  onDone: () => void;
}) {
  const now = useNow(30_000);
  const [open, setOpen] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const t = data.transfer;
  const pending = t && isPending(t, now) ? t : null;
  const last = t && !pending ? lastAnswerText(t, now) : null;

  return (
    <section className="card stack" aria-labelledby="transfer-title" data-testid="transfer-card">
      <h2 className="section-title" id="transfer-title">
        Transfer ownership
      </h2>
      {pending ? (
        <>
          <div className="alert alert--info">
            <p>
              <strong>Waiting for {personName(pending.to)} to accept.</strong> Sent{' '}
              {timeText(pending.createdAt)}. The request ends on {dateText(pending.expiresAt)} if
              they don&apos;t answer.
            </p>
          </div>
          <MetaGrid
            items={[
              {
                label: 'To',
                value: pending.to.name
                  ? `${pending.to.name}, ${pending.to.email}`
                  : pending.to.email,
              },
              { label: 'Sent', value: timeText(pending.createdAt) },
              { label: 'Ends', value: timeText(pending.expiresAt) },
            ]}
          />
          <div>
            <Button variant="danger-ghost" onClick={() => setCancelling(true)}>
              Cancel request…
            </Button>
          </div>
          <CancelDialog
            transfer={pending}
            open={cancelling}
            onOpenChange={setCancelling}
            onToast={onToast}
            onDone={onDone}
          />
        </>
      ) : (
        <>
          {last && (
            <div className="alert alert--info">
              <p>{last}</p>
            </div>
          )}
          <p>
            The Owner is the only person who can delete the business, manage billing and grant
            support access. You become an Admin when the new Owner accepts.
          </p>
          {data.admins.length ? (
            <div>
              <TransferButton
                admins={data.admins}
                open={open}
                onOpenChange={setOpen}
                onToast={onToast}
                onDone={onDone}
              />
            </div>
          ) : (
            <div className="stack">
              <div>
                <Button variant="secondary" disabled aria-describedby="transfer-no-admin">
                  Transfer ownership…
                </Button>
              </div>
              <p id="transfer-no-admin">
                Make someone an Admin first. <Link to="/settings/team">Go to Team</Link>
              </p>
            </div>
          )}
        </>
      )}
    </section>
  );
}

function TransferButton({
  admins,
  open,
  onOpenChange,
  onToast,
  onDone,
}: {
  admins: OwnershipView['admins'];
  open: boolean;
  onOpenChange: (o: boolean) => void;
  onToast: (m: string) => void;
  onDone: () => void;
}) {
  const qc = useQueryClient();
  const { guard } = useReauthGuard();
  const trigger = useRef<HTMLButtonElement>(null);
  const sent = useRef(false);
  const [userId, setUserId] = useState<string | null>(null);
  const [submitted, setSubmitted] = useState(false);
  const chosen = admins.find((a) => a.userId === userId) ?? null;
  const name = chosen ? personName(chosen) : 'The new Owner';
  const missing = submitted && !chosen ? 'Choose an Admin.' : undefined;

  const send = useMutation({
    mutationFn: (id: string) => guard(() => api.requestTransfer(id)),
    onSuccess: (t: OwnershipTransfer) => {
      sent.current = true;
      void qc.invalidateQueries({ queryKey: OWNERSHIP_KEY });
      onOpenChange(false);
      onToast(`Request sent to ${personName(t.to)}.`);
    },
    onError: (err) => {
      if (err instanceof ApiError && (err.code === 'transfer_pending' || err.code === 'not_admin'))
        void qc.invalidateQueries({ queryKey: OWNERSHIP_KEY });
    },
  });
  const failed = send.isError && !(send.error instanceof ReauthCancelled);
  const busy = send.isPending;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setSubmitted(true);
    if (!chosen) {
      document.getElementById('transfer-to')?.focus();
      return;
    }
    send.mutate(chosen.userId);
  };

  return (
    <>
      <Button
        ref={trigger}
        variant="secondary"
        onClick={() => {
          setUserId(null);
          setSubmitted(false);
          send.reset();
          sent.current = false;
          onOpenChange(true);
        }}
      >
        Transfer ownership…
      </Button>
      <FormDialog
        open={open}
        onOpenChange={onOpenChange}
        title="Transfer ownership"
        busy={busy}
        onCloseAutoFocus={(e) => {
          e.preventDefault();
          if (sent.current) onDone();
          else trigger.current?.focus();
        }}
      >
        <form className="fact-form" onSubmit={submit} noValidate>
          <fieldset
            className="radio-group"
            aria-invalid={missing ? true : undefined}
            aria-describedby={missing ? 'transfer-to-error' : undefined}
          >
            <legend className="field__label">New Owner</legend>
            {admins.map((a, i) => (
              <label className="radio" key={a.userId}>
                <input
                  type="radio"
                  name="transfer-to"
                  id={i === 0 ? 'transfer-to' : undefined}
                  checked={userId === a.userId}
                  onChange={() => setUserId(a.userId)}
                  disabled={busy}
                />
                <span>{adminLabel(a)}</span>
              </label>
            ))}
            {missing && (
              <p className="field__error" id="transfer-to-error">
                <span aria-hidden="true">!</span> {missing}
              </p>
            )}
          </fieldset>
          <p>
            {name} has {TRANSFER_DAYS} days to accept. Until then nothing changes. When they accept,
            you become an Admin.
          </p>
          {failed && (
            <div className="alert alert--danger" role="alert">
              <p>{transferErrorText(send.error, chosen ? personName(chosen) : 'They')}</p>
            </div>
          )}
          <div className="kaki-dialog__actions">
            <Button
              type="button"
              variant="secondary"
              onClick={() => onOpenChange(false)}
              disabled={busy}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={busy} aria-busy={busy || undefined}>
              {busy ? 'Sending…' : 'Send request'}
            </Button>
          </div>
        </form>
      </FormDialog>
    </>
  );
}

function CancelDialog({
  transfer,
  open,
  onOpenChange,
  onToast,
  onDone,
}: {
  transfer: OwnershipTransfer;
  open: boolean;
  onOpenChange: (o: boolean) => void;
  onToast: (m: string) => void;
  onDone: () => void;
}) {
  const qc = useQueryClient();
  const cancel = useMutation({
    mutationFn: () => api.cancelTransfer(transfer.id),
    onSuccess: () => {
      onOpenChange(false);
      onToast('Transfer request cancelled.');
      void qc.invalidateQueries({ queryKey: OWNERSHIP_KEY });
      onDone();
    },
    onError: (err) => {
      // Already answered or expired: the page shows how it ended.
      if (err instanceof ApiError && (err.status === 409 || err.status === 404)) {
        onOpenChange(false);
        void qc.invalidateQueries({ queryKey: OWNERSHIP_KEY });
        onDone();
      }
    },
  });
  const failed =
    cancel.isError &&
    !(cancel.error instanceof ApiError && [404, 409].includes(cancel.error.status));
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={(o) => {
        if (!o) cancel.reset();
        onOpenChange(o);
      }}
      title="Cancel the transfer request?"
      confirmLabel="Cancel request"
      confirmVariant="danger"
      cancelLabel="Keep request"
      busy={cancel.isPending}
      busyLabel="Cancelling…"
      onConfirm={() => cancel.mutate()}
      alert={
        failed && (
          <div className="alert alert--danger" role="alert">
            <p>We couldn&apos;t cancel the request. Check your connection and try again.</p>
          </div>
        )
      }
    >
      <p>{personName(transfer.to)} won&apos;t be able to accept it.</p>
    </ConfirmDialog>
  );
}

function DeleteCard({ business }: { business: string }) {
  const [open, setOpen] = useState(false);
  return (
    <section className="card stack" aria-labelledby="delete-title" data-testid="delete-card">
      <h2 className="section-title ownership-danger-title" id="delete-title">
        Delete business
      </h2>
      <p>
        Deleting turns off your AI assistant and disconnects every channel straight away. You have{' '}
        {DELETION_GRACE_DAYS} days to change your mind; after that, all conversations, contacts,
        knowledge and files are permanently deleted.
      </p>
      <div>
        <DeleteDialog business={business} open={open} onOpenChange={setOpen} />
      </div>
    </section>
  );
}

function DeleteDialog({
  business,
  open,
  onOpenChange,
}: {
  business: string;
  open: boolean;
  onOpenChange: (o: boolean) => void;
}) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { guard } = useReauthGuard();
  const now = useNow(30_000);
  const exports = useExportOverview(open);
  const trigger = useRef<HTMLButtonElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const [step, setStep] = useState<1 | 2>(1);
  const [typed, setTyped] = useState('');
  const [blurred, setBlurred] = useState(false);
  const deleteAfter = new Date(now.getTime() + DELETION_GRACE_DAYS * DAY_MS).toISOString();
  const matches = namesMatch(typed, business);

  const schedule = useMutation({
    mutationFn: () => guard(() => api.scheduleDeletion(typed.trim())),
    onSuccess: (d: TenantDeletion) => {
      onOpenChange(false);
      qc.setQueryData<Me>(['me'], (old) =>
        old?.tenant
          ? {
              ...old,
              tenant: {
                ...old.tenant,
                status: 'deleting',
                deletion: { requestedAt: d.requestedAt, deleteAfter: d.deleteAfter },
              },
            }
          : old,
      );
      void navigate('/settings/ownership', {
        replace: true,
        state: { toast: `${business} will be deleted on ${dateText(d.deleteAfter)}.` },
      });
      void qc.invalidateQueries({ queryKey: ['me'] });
    },
  });
  const failure =
    schedule.isError && !(schedule.error instanceof ReauthCancelled)
      ? deleteErrorText(schedule.error)
      : null;
  const fieldError =
    failure?.field ?? (blurred && typed.trim() && !matches ? NAME_MISMATCH : undefined);
  const busy = schedule.isPending;

  // Step 2 replaces the content: focus its heading (step 1 opens with Radix's first focus).
  useEffect(() => {
    if (step === 2) focusDialogTitle(body.current);
  }, [step]);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!matches) {
      setBlurred(true);
      return;
    }
    schedule.mutate();
  };

  return (
    <>
      <Button
        ref={trigger}
        variant="danger-ghost"
        onClick={() => {
          setStep(1);
          setTyped('');
          setBlurred(false);
          schedule.reset();
          onOpenChange(true);
        }}
      >
        Delete business…
      </Button>
      <FormDialog
        open={open}
        onOpenChange={onOpenChange}
        title={step === 1 ? 'Before you delete' : `Delete ${business}?`}
        busy={busy}
        onCloseAutoFocus={(e) => {
          e.preventDefault();
          trigger.current?.focus();
        }}
      >
        <div ref={body} className="stack">
          {step === 1 ? (
            <>
              <p>Download a copy of your data first.</p>
              <p className="ownership-export-state" data-testid="delete-export-state">
                {exports.isPending ? 'Checking your exports…' : exportStateText(exports.data, now)}
              </p>
              <div>
                <Button asChild variant="ghost">
                  <Link to="/settings/export" onClick={() => onOpenChange(false)}>
                    Go to Export all data
                  </Link>
                </Button>
              </div>
              <div className="kaki-dialog__actions">
                <Button type="button" variant="secondary" onClick={() => onOpenChange(false)}>
                  Cancel
                </Button>
                <Button type="button" onClick={() => setStep(2)}>
                  Continue
                </Button>
              </div>
            </>
          ) : (
            <form className="fact-form" onSubmit={submit} noValidate>
              <ul className="ownership-consequences">
                {deleteConsequences(deleteAfter).map((c) => (
                  <li key={c}>{c}</li>
                ))}
              </ul>
              <div className="field">
                <label className="field__label" htmlFor="delete-confirm-name">
                  Type <strong>{business}</strong> to confirm
                </label>
                <input
                  id="delete-confirm-name"
                  className="input"
                  autoComplete="off"
                  spellCheck={false}
                  value={typed}
                  onChange={(e) => {
                    setTyped(e.target.value);
                    if (schedule.isError) schedule.reset();
                  }}
                  onBlur={() => setBlurred(true)}
                  aria-invalid={fieldError ? true : undefined}
                  aria-describedby={describedBy('delete-confirm-name', fieldError, true)}
                  readOnly={busy}
                />
                <p className="field__help" id="delete-confirm-name-help">
                  The delete button turns on when the name matches.
                </p>
                {fieldError && (
                  <p className="field__error" id="delete-confirm-name-error">
                    <span aria-hidden="true">!</span> {fieldError}
                  </p>
                )}
              </div>
              {failure?.alert && (
                <div className="alert alert--danger" role="alert">
                  <p>{failure.alert}</p>
                </div>
              )}
              <div className="kaki-dialog__actions">
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() => onOpenChange(false)}
                  disabled={busy}
                >
                  Cancel
                </Button>
                <Button
                  type="submit"
                  variant="danger"
                  disabled={!matches || busy}
                  aria-busy={busy || undefined}
                >
                  {busy ? 'Deleting…' : 'Delete business'}
                </Button>
              </div>
            </form>
          )}
        </div>
      </FormDialog>
    </>
  );
}
