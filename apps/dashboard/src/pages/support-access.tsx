import {
  SUPPORT_NOTE_MAX,
  type SupportAccessView,
  type SupportArea,
  type SupportGrant,
  type SupportHours,
} from '@kaki/contracts';
import { Button, ConfirmDialog, EmptyState, ErrorState, FormDialog, MetaGrid } from '@kaki/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { api, ApiError } from '../lib/api.ts';
import { useNow } from '../lib/approvals.ts';
import { Field } from '../lib/field.tsx';
import { describedBy, useToast } from '../lib/form.ts';
import { ReauthCancelled, useReauthGuard } from '../lib/reauth.ts';
import {
  AREA_CHOICES,
  areaLabel,
  areasText,
  endedAt,
  endedText,
  grantBody,
  grantedText,
  grantErrors,
  HOUR_CHOICES,
  isCode,
  isLive,
  noteCount,
  openSession,
  remainingText,
  sessionText,
  SUPPORT_KEY,
  timeText,
  usedByText,
  useSupportAccess,
} from '../lib/support-access.ts';
import { ErrorSummary } from './privacy-parts.tsx';

/**
 * `/settings/support-access`: SCR-APP-052 Support access (DSH-06, UC-33; FEAT-063 ui-design),
 * Owner only (D11). The current grant with who is using it, Grant (re-auth) and Revoke, and
 * the past grants with their sessions.
 */
export function SupportAccessPage() {
  const me = useQuery({ queryKey: ['me'], queryFn: api.me });
  const owner = me.data ? me.data.role === 'owner' : undefined;
  const view = useSupportAccess(owner === true);
  const [toast, setToast] = useToast();
  const title = useRef<HTMLHeadingElement>(null);
  const forbidden =
    owner === false || (view.error instanceof ApiError && view.error.status === 403);

  const header = (
    <>
      <nav aria-label="Breadcrumb">
        <ol className="email-breadcrumb">
          <li>
            <Link to="/settings">Settings</Link>
          </li>
          <li aria-current="page">Support access</li>
        </ol>
      </nav>
      <div className="page-header">
        <div className="page-header__text">
          <h1 className="page-title" ref={title} tabIndex={-1}>
            Support access
          </h1>
        </div>
      </div>
      <p className="page-lede">
        KakiAgent support can't see your conversations or knowledge unless you let them. Access is
        read-only, ends on its own, and everything they look at is in your Audit log.
      </p>
    </>
  );

  if (forbidden)
    return (
      <div className="support-page">
        {header}
        <EmptyState title="You don't have access to this page">
          Only the Owner can manage support access.
        </EmptyState>
      </div>
    );

  return (
    <div className="support-page">
      {header}
      {toast && (
        <div className="toast" role="status">
          {toast}
        </div>
      )}
      <section
        className="card stack"
        aria-labelledby="support-current-title"
        aria-busy={view.isPending || undefined}
        data-testid="support-current"
      >
        {view.isPending ? (
          <>
            <h2 className="section-title" id="support-current-title">
              Current access
            </h2>
            <div className="stack" aria-label="Loading support access">
              <div className="skeleton-line export-skeleton__line" />
              <div className="skeleton-field export-skeleton__button" />
            </div>
          </>
        ) : view.isError ? (
          <>
            <h2 className="section-title" id="support-current-title">
              Current access
            </h2>
            <ErrorState
              title="We couldn't load support access."
              action={
                <Button variant="secondary" onClick={() => void view.refetch()}>
                  Try again
                </Button>
              }
            />
          </>
        ) : (
          <Current
            data={view.data}
            onToast={setToast}
            onDone={() => requestAnimationFrame(() => title.current?.focus())}
          />
        )}
      </section>
      {view.isSuccess && <History grants={view.data.history} />}
    </div>
  );
}

function Current({
  data,
  onToast,
  onDone,
}: {
  data: SupportAccessView;
  onToast: (m: string) => void;
  onDone: () => void;
}) {
  const now = useNow(30_000);
  const [granting, setGranting] = useState(false);
  const [revoking, setRevoking] = useState(false);
  const current = data.current && isLive(data.current, now) ? data.current : null;

  if (!current)
    return (
      <>
        <h2 className="section-title" id="support-current-title">
          No one from support has access
        </h2>
        <p>
          If you need help with your account, grant access here and tell support what to look at.
        </p>
        <div>
          <GrantButton
            open={granting}
            onOpenChange={setGranting}
            onToast={onToast}
            onDone={onDone}
          />
        </div>
      </>
    );

  const open = openSession(current);
  return (
    <>
      <h2 className="section-title" id="support-current-title">
        Support has access
      </h2>
      <div className="alert alert--info">
        <p>
          Support can see {areasText(current.areas)} until {timeText(current.expiresAt)}.
        </p>
      </div>
      <MetaGrid
        items={[
          { label: 'Granted', value: grantedText(current) },
          {
            label: 'Ends',
            value: `${timeText(current.expiresAt)} (${remainingText(current.expiresAt, now)})`,
            testId: 'support-ends',
          },
          {
            label: 'What they can see',
            value: (
              <ul className="support-areas">
                {current.areas.map((a) => (
                  <li key={a}>{areaLabel(a)}</li>
                ))}
              </ul>
            ),
          },
          { label: 'Your note', value: current.note ?? '—' },
          {
            label: 'Used by',
            value: (
              <span className="support-used">
                {usedByText(current)}
                {open && <span className="chip chip--info">Viewing now</span>}
              </span>
            ),
            testId: 'support-used-by',
          },
        ]}
      />
      <div>
        <Button variant="danger-ghost" onClick={() => setRevoking(true)}>
          Revoke access…
        </Button>
      </div>
      <RevokeDialog
        grant={current}
        open={revoking}
        onOpenChange={setRevoking}
        onToast={onToast}
        onDone={onDone}
      />
    </>
  );
}

/** "Grant access…" and its dialog; focus goes to the h1 after a grant, back here on cancel. */
function GrantButton({
  open,
  onOpenChange,
  onToast,
  onDone,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  onToast: (m: string) => void;
  onDone: () => void;
}) {
  const qc = useQueryClient();
  const { guard } = useReauthGuard();
  const trigger = useRef<HTMLButtonElement>(null);
  const granted = useRef(false);
  const [areas, setAreas] = useState<SupportArea[]>([]);
  const [hours, setHours] = useState<SupportHours>(1);
  const [note, setNote] = useState('');
  const [submitted, setSubmitted] = useState(0);
  const errors = grantErrors({ areas, note });
  const shown: Partial<typeof errors> = submitted ? errors : {};

  const grant = useMutation({
    mutationFn: () => guard(() => api.grantSupport(grantBody({ areas, hours, note }))),
    onSuccess: (g: SupportGrant) => {
      granted.current = true;
      void qc.invalidateQueries({ queryKey: SUPPORT_KEY });
      void qc.invalidateQueries({ queryKey: ['me'] });
      onOpenChange(false);
      onToast(`Support access granted until ${timeText(g.expiresAt)}.`);
    },
    onError: (err) => {
      if (isCode(err, 'grant_exists')) void qc.invalidateQueries({ queryKey: SUPPORT_KEY });
    },
  });
  const failed = grant.isError && !(grant.error instanceof ReauthCancelled);

  const reset = () => {
    setAreas([]);
    setHours(1);
    setNote('');
    setSubmitted(0);
    grant.reset();
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (errors.areas || errors.note) {
      setSubmitted((n) => n + 1);
      return;
    }
    grant.mutate();
  };

  const busy = grant.isPending;
  return (
    <>
      <Button
        ref={trigger}
        onClick={() => {
          reset();
          granted.current = false;
          onOpenChange(true);
        }}
      >
        Grant access…
      </Button>
      <FormDialog
        open={open}
        onOpenChange={onOpenChange}
        title="Grant support access"
        busy={busy}
        onCloseAutoFocus={(e) => {
          e.preventDefault();
          if (granted.current) onDone();
          else trigger.current?.focus();
        }}
      >
        <form className="fact-form" onSubmit={submit} noValidate>
          <ErrorSummary
            errors={{ areas: shown.areas, note: shown.note }}
            prefix="support"
            focusKey={submitted}
          />
          <fieldset
            className="radio-group"
            aria-invalid={shown.areas ? true : undefined}
            aria-describedby={shown.areas ? 'support-areas-error' : undefined}
          >
            <legend className="field__label">What can support see?</legend>
            {AREA_CHOICES.map((c, i) => (
              <label className="radio checkbox" key={c.area}>
                <input
                  type="checkbox"
                  id={i === 0 ? 'support-areas' : undefined}
                  checked={areas.includes(c.area)}
                  onChange={(e) =>
                    setAreas((list) =>
                      e.target.checked ? [...list, c.area] : list.filter((a) => a !== c.area),
                    )
                  }
                  disabled={busy}
                />
                <span>{c.label}</span>
              </label>
            ))}
            {shown.areas && (
              <p className="field__error" id="support-areas-error">
                <span aria-hidden="true">!</span> {shown.areas}
              </p>
            )}
          </fieldset>
          <fieldset className="radio-group">
            <legend className="field__label">For how long?</legend>
            {HOUR_CHOICES.map((c) => (
              <label className="radio" key={c.hours}>
                <input
                  type="radio"
                  name="support-hours"
                  checked={hours === c.hours}
                  onChange={() => setHours(c.hours)}
                  disabled={busy}
                />
                <span>{c.label}</span>
              </label>
            ))}
          </fieldset>
          <Field
            id="support-note"
            label="What do you need help with? (optional)"
            error={shown.note}
            help={
              <>
                Support sees this. Don't include customers' personal details.{' '}
                <span className="field__counter" aria-live="polite">
                  {noteCount(note)}
                </span>
              </>
            }
          >
            <textarea
              id="support-note"
              className="input input--area"
              rows={3}
              maxLength={SUPPORT_NOTE_MAX}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              aria-invalid={shown.note ? true : undefined}
              aria-describedby={describedBy('support-note', shown.note, true)}
              readOnly={busy}
            />
          </Field>
          <p>Support can only look, not change anything. You can revoke access at any time.</p>
          {failed &&
            (isCode(grant.error, 'grant_exists') ? (
              <div className="alert alert--info" role="alert">
                <p>Access is already granted. Revoke it first to change it.</p>
              </div>
            ) : (
              <div className="alert alert--danger" role="alert">
                <p>We couldn't grant access. Check your connection and try again.</p>
              </div>
            ))}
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
              {busy ? 'Granting…' : 'Grant access'}
            </Button>
          </div>
        </form>
      </FormDialog>
    </>
  );
}

function RevokeDialog({
  grant,
  open,
  onOpenChange,
  onToast,
  onDone,
}: {
  grant: SupportGrant;
  open: boolean;
  onOpenChange: (o: boolean) => void;
  onToast: (m: string) => void;
  onDone: () => void;
}) {
  const qc = useQueryClient();
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: SUPPORT_KEY });
    void qc.invalidateQueries({ queryKey: ['me'] });
  };
  const revoke = useMutation({
    mutationFn: () => api.revokeSupport(grant.id),
    onSuccess: () => {
      onOpenChange(false);
      onToast('Support access revoked.');
      refresh();
      onDone();
    },
    onError: (err) => {
      if (isCode(err, 'not_active') || (err instanceof ApiError && err.status === 404)) {
        onOpenChange(false);
        onToast('Access had already ended.');
        refresh();
        onDone();
      }
    },
  });
  const failed =
    revoke.isError && !isCode(revoke.error, 'not_active') && !isCode(revoke.error, 'not_found');
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={(o) => {
        if (!o) revoke.reset();
        onOpenChange(o);
      }}
      title="Revoke support access?"
      confirmLabel="Revoke access"
      confirmVariant="danger"
      busy={revoke.isPending}
      busyLabel="Revoking…"
      onConfirm={() => revoke.mutate()}
      alert={
        failed && (
          <div className="alert alert--danger" role="alert">
            <p>We couldn't revoke access. Check your connection and try again.</p>
          </div>
        )
      }
    >
      Support loses access straight away. What they already looked at stays in your Audit log.
    </ConfirmDialog>
  );
}

function History({ grants }: { grants: SupportGrant[] }) {
  return (
    <section className="card card--section stack" aria-labelledby="support-history-title">
      <h2 className="section-title" id="support-history-title">
        Past access
      </h2>
      {grants.length === 0 ? (
        <p>No past access.</p>
      ) : (
        <div
          className="table-scroll"
          role="region"
          aria-labelledby="support-history-title"
          tabIndex={0}
        >
          <table className="fact-table support-table" data-testid="support-history">
            <thead>
              <tr>
                <th scope="col">Granted</th>
                <th scope="col">Ended</th>
                <th scope="col">Areas</th>
                <th scope="col">Used by</th>
              </tr>
            </thead>
            <tbody>
              {grants.map((g) => (
                <tr key={g.id}>
                  <td>{grantedText(g)}</td>
                  <td>
                    <span className="support-ended">
                      {timeText(endedAt(g))}
                      <span className="chip chip--neutral">{endedText(g)}</span>
                    </span>
                  </td>
                  <td>{areasText(g.areas).replace(/^./, (c) => c.toUpperCase())}</td>
                  <td>
                    {g.sessions.length === 0 ? (
                      'Not used'
                    ) : (
                      <ul className="support-sessions">
                        {g.sessions.map((s) => (
                          <li key={s.startedAt}>{sessionText(s)}</li>
                        ))}
                      </ul>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p>
        <Link to="/settings/audit?actorType=operator">See in Audit log</Link>
      </p>
    </section>
  );
}
