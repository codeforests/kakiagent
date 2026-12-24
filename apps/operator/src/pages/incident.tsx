import {
  INCIDENT_DATA_CATEGORIES,
  INCIDENT_INDIVIDUALS_MAX,
  INCIDENT_SOURCES,
  type IncidentDataCategory,
  type IncidentNoticeKind,
  type IncidentOutcome,
  type IncidentSource,
  type OpsIncident,
  type OpsIncidentTenant,
  type OpsIncidentUpdate,
} from '@kaki/contracts';
import { Button, ConfirmDialog, EmptyState, ErrorState, FormDialog, MetaGrid } from '@kaki/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Link, useBlocker, useLocation, useParams } from 'react-router';
import { api, errorCode, ME_KEY } from '../lib/api.ts';
import { Field } from '../lib/field.tsx';
import { describedBy } from '../lib/form.ts';
import { count, dateTime } from '../lib/format.ts';
import {
  CATEGORY_TEXT,
  INCIDENTS_KEY,
  NOTICE_KIND_TEXT,
  OUTCOME_TEXT,
  SOURCE_TEXT,
  STALE_TEXT,
  closeErrorText,
  dueLines,
  eventText,
  fromSgtInput,
  individualsText,
  missingText,
  noticeAction,
  noticeErrorText,
  noticeSentText,
  recipientsText,
  tenantDueText,
  toSgtInput,
  unsentNotice,
} from '../lib/incidents.ts';
import { runWithStepUp } from '../lib/step-up.ts';
import { ActionDialog, DialogError } from '../parts/action-dialog.tsx';
import {
  FailedText,
  IncidentStatusChip,
  OverdueText,
  RunbookLink,
  TenantStateChip,
} from '../parts/incident-parts.tsx';
import { useStepUpField } from '../parts/use-step-up.ts';

type Dialog =
  | { kind: 'close' }
  | { kind: 'note' }
  | { kind: 'add' }
  | { kind: 'assess'; tenant: OpsIncidentTenant; state: 'affected' | 'not_affected' }
  | { kind: 'notice'; tenant: OpsIncidentTenant; notice: IncidentNoticeKind };

/** SCR-OPS-007 Incident detail (FEAT-072 ui-design): assessment, businesses, notices, timeline. */

/**
 * Focus an element once React has committed the render that mounts it. A
 * requestAnimationFrame straight after a state change can run before that commit (seen in
 * Firefox), finding the ref still null; an effect runs after every commit, and keeps the
 * request until the target exists.
 */
function useFocusAfterCommit() {
  const pending = useRef<(() => HTMLElement | null) | null>(null);
  const [, bump] = useState(0);
  useEffect(() => {
    const target = pending.current?.();
    if (target) {
      pending.current = null;
      target.focus();
    }
  });
  return (target: () => HTMLElement | null) => {
    pending.current = target;
    // Make sure a commit follows even if nothing else changed state.
    bump((n) => n + 1);
  };
}

export function IncidentPage() {
  const { id = '' } = useParams();
  const location = useLocation();
  const queryClient = useQueryClient();
  const key = [...INCIDENTS_KEY, 'detail', id] as const;
  const incident = useQuery({
    queryKey: key,
    queryFn: () => api.incident(id),
    // Notices still being sent refresh every 15 s (ui-design).
    refetchInterval: (q) => (q.state.data?.tenants.some((t) => unsentNotice(t)) ? 15_000 : false),
  });
  const me = useQuery({ queryKey: ME_KEY, queryFn: api.me });
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [said, setSaid] = useState('');
  const [stale, setStale] = useState(false);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const businessesRef = useRef<HTMLHeadingElement>(null);
  const focusAfterCommit = useFocusAfterCommit();

  // A new incident lands here with focus on its title (Record incident).
  const focusTitle = (location.state as { focusTitle?: boolean } | null)?.focusTitle;
  const loaded = incident.isSuccess;
  useEffect(() => {
    if (focusTitle && loaded) titleRef.current?.focus();
  }, [focusTitle, loaded]);

  const apply = (fresh: OpsIncident, text?: string) => {
    queryClient.setQueryData(key, fresh);
    void queryClient.invalidateQueries({ queryKey: [...INCIDENTS_KEY, 'list'] });
    setStale(false);
    if (text) setSaid(text);
  };
  const start = useMutation({
    mutationFn: (version: number) => api.setIncidentStatus(id, { version, status: 'assessing' }),
    onSuccess: (fresh) => apply(fresh, 'Assessment started'),
    onError: (err) => {
      if (errorCode(err) === 'stale' || errorCode(err) === 'wrong_state') setStale(true);
    },
  });

  if (incident.isError && ['not_found', 'bad_request'].includes(errorCode(incident.error) ?? ''))
    return (
      <main id="main" className="ops__main">
        <EmptyState
          title="This incident doesn't exist."
          action={
            <Button asChild variant="secondary">
              <Link to="/incidents">Back to incidents</Link>
            </Button>
          }
        />
      </main>
    );

  const i = incident.data;
  const reload = () => {
    setStale(false);
    void incident.refetch();
  };
  const closed = i?.status === 'closed';
  const due = i ? dueLines(i) : [];
  const anyOverdue = due.some((d) => d.overdue);

  return (
    <main id="main" className="ops__main" aria-busy={incident.isPending || undefined}>
      <nav aria-label="Breadcrumb" className="breadcrumb">
        <ol>
          <li>
            <Link to="/incidents">Incidents</Link>
          </li>
          {i && (
            <li>
              <span aria-current="page" className="mono">
                {i.ref}
              </span>
            </li>
          )}
        </ol>
      </nav>
      {incident.isError && !i && (
        <ErrorState
          title="We couldn't load this incident."
          action={
            <Button variant="secondary" onClick={() => void incident.refetch()}>
              Try again
            </Button>
          }
        />
      )}
      {incident.isPending && (
        <div aria-hidden="true">
          <div className="skeleton-line skeleton-title" />
          <div className="incident-stack">
            {[0, 1, 2].map((n) => (
              <div key={n} className="skeleton-card" />
            ))}
          </div>
        </div>
      )}
      {i && (
        <>
          <div className="tenant-head">
            <div className="tenant-head__main">
              <h1 className="page-title" ref={titleRef} tabIndex={-1}>
                {i.title}
              </h1>
              <p className="tenant-head__meta">
                <span className="mono">{i.ref}</span>
                <IncidentStatusChip i={i} />
              </p>
              <p className="caption">
                <RunbookLink />
              </p>
            </div>
            {!closed && (
              <div className="card-actions">
                {i.status === 'suspected' && (
                  <Button
                    variant="secondary"
                    disabled={start.isPending}
                    aria-busy={start.isPending || undefined}
                    onClick={() => start.mutate(i.version)}
                  >
                    {start.isPending ? 'Starting…' : 'Start assessment'}
                  </Button>
                )}
                <Button variant="secondary" onClick={() => setDialog({ kind: 'close' })}>
                  Close incident
                </Button>
              </div>
            )}
          </div>
          {stale && <StaleAlert onReload={reload} />}
          {start.isError && !stale && (
            <p className="alert alert--danger" role="alert">
              Couldn&apos;t start the assessment. Try again.
            </p>
          )}
          {closed && i.outcome && (
            <div className="alert alert--info">
              <p>
                Closed as {OUTCOME_TEXT[i.outcome].toLowerCase()}
                {closedAt(i) ? ` on ${dateTime(closedAt(i)!)}` : ''}. {i.closedNote}
              </p>
            </div>
          )}
          {due.length > 0 && (
            <div
              className={`alert ${anyOverdue ? 'alert--warning' : 'alert--info'}`}
              data-testid="due-banner"
            >
              {due.map((d) => (
                <p key={d.id}>{d.text}</p>
              ))}
            </div>
          )}
          <div className="incident-stack">
            <AssessmentCard
              i={i}
              onSaved={(fresh) => apply(fresh, 'Assessment saved')}
              onStale={() => setStale(true)}
              stale={stale}
            />
            <BusinessesCard
              i={i}
              headingRef={businessesRef}
              onAdd={() => setDialog({ kind: 'add' })}
              onAssess={(tenant, state) => setDialog({ kind: 'assess', tenant, state })}
              onNotice={(tenant, notice) => setDialog({ kind: 'notice', tenant, notice })}
            />
            <NoticesCard i={i} />
            <TimelineCard i={i} onNote={() => setDialog({ kind: 'note' })} />
          </div>
          {dialog?.kind === 'close' && (
            <CloseDialog
              i={i}
              onClose={() => setDialog(null)}
              onDone={(fresh) => {
                apply(fresh, 'Incident closed');
                setDialog(null);
                focusAfterCommit(() => titleRef.current);
              }}
              onStale={() => {
                setDialog(null);
                setStale(true);
              }}
            />
          )}
          {dialog?.kind === 'note' && (
            <NoteDialog
              id={i.id}
              onClose={() => setDialog(null)}
              onDone={(fresh) => {
                apply(fresh, 'Note added');
                setDialog(null);
              }}
            />
          )}
          {dialog?.kind === 'add' && (
            <AddBusinessesDialog
              i={i}
              onClose={() => setDialog(null)}
              onDone={(fresh, n) => {
                apply(fresh, `${count(n)} ${n === 1 ? 'business' : 'businesses'} added`);
                setDialog(null);
              }}
            />
          )}
          {dialog?.kind === 'assess' && (
            <AssessDialog
              id={i.id}
              tenant={dialog.tenant}
              state={dialog.state}
              onClose={() => setDialog(null)}
              onDone={(fresh) => {
                apply(
                  fresh,
                  `${dialog.tenant.tenant.name} marked ${dialog.state === 'affected' ? 'affected' : 'not affected'}`,
                );
                setDialog(null);
              }}
            />
          )}
          {dialog?.kind === 'notice' && (
            <NoticeDialog
              id={i.id}
              tenant={dialog.tenant}
              notice={dialog.notice}
              stepUpFresh={me.data?.state === 'ok' ? me.data.stepUpFresh : false}
              onClose={() => setDialog(null)}
              onDone={(fresh) => {
                apply(fresh, `Notice queued for ${dialog.tenant.tenant.name}`);
                const tid = dialog.tenant.tenant.id;
                setDialog(null);
                focusAfterCommit(
                  () =>
                    document.querySelector<HTMLElement>(`[data-notice="${tid}"]`) ??
                    businessesRef.current,
                );
              }}
            />
          )}
        </>
      )}
      <p className="sr-only" role="status" aria-live="polite">
        {said}
      </p>
    </main>
  );
}

/** The closing time, from the timeline's `closed` event. */
const closedAt = (i: OpsIncident) => i.events.find((e) => e.kind === 'closed')?.at ?? null;

function StaleAlert({ onReload }: { onReload: () => void }) {
  return (
    <div className="alert alert--warning" role="alert">
      <p>{STALE_TEXT}</p>
      <Button variant="secondary" onClick={onReload}>
        Reload
      </Button>
    </div>
  );
}

function Card({
  id,
  title,
  headingRef,
  action,
  children,
}: {
  id: string;
  title: string;
  headingRef?: React.RefObject<HTMLHeadingElement | null>;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="card incident-card" aria-labelledby={id}>
      <div className="incident-card__head">
        <h2 className="section-title" id={id} ref={headingRef} tabIndex={-1}>
          {title}
        </h2>
        {action}
      </div>
      {children}
    </section>
  );
}

const textOr = (v: string | null, empty = 'Still being assessed') => v ?? empty;

// ---- Assessment --------------------------------------------------------------------------------

interface Draft {
  title: string;
  source: IncidentSource;
  detectedAt: string;
  occurredFrom: string;
  occurredTo: string;
  summary: string;
  cause: string;
  dataCategories: IncidentDataCategory[];
  harm: string;
  containment: string;
  tenantSteps: string;
}

const draftOf = (i: OpsIncident): Draft => ({
  title: i.title,
  source: i.source,
  detectedAt: toSgtInput(i.detectedAt),
  occurredFrom: i.occurredFrom ? toSgtInput(i.occurredFrom) : '',
  occurredTo: i.occurredTo ? toSgtInput(i.occurredTo) : '',
  summary: i.summary,
  cause: i.cause ?? '',
  dataCategories: [...i.dataCategories],
  harm: i.harm ?? '',
  containment: i.containment ?? '',
  tenantSteps: i.tenantSteps ?? '',
});

const sameDraft = (a: Draft, b: Draft) => JSON.stringify(a) === JSON.stringify(b);

type DraftErrors = Partial<Record<'title' | 'detectedAt' | 'occurredTo' | 'summary', string>>;

function AssessmentCard({
  i,
  onSaved,
  onStale,
  stale,
}: {
  i: OpsIncident;
  onSaved: (fresh: OpsIncident) => void;
  onStale: () => void;
  stale: boolean;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<Draft>(() => draftOf(i));
  const [errors, setErrors] = useState<DraftErrors>({});
  const [discard, setDiscard] = useState(false);
  const [version, setVersion] = useState(i.version);
  const editRef = useRef<HTMLButtonElement>(null);
  const focusAfterCommit = useFocusAfterCommit();
  const dirty = editing && !sameDraft(draft, draftOf(i));
  // A reload brings a new version: the form starts again from it (ui-design: keep the typed
  // text until reloaded).
  if (version !== i.version && !stale) {
    setVersion(i.version);
    if (editing) setDraft(draftOf(i));
  }
  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) =>
      dirty && currentLocation.pathname !== nextLocation.pathname,
  );
  const save = useMutation({
    mutationFn: (body: OpsIncidentUpdate) => api.updateIncident(i.id, body),
    onSuccess: (fresh) => {
      onSaved(fresh);
      setEditing(false);
      focusAfterCommit(() => editRef.current);
    },
    onError: (err) => {
      if (errorCode(err) === 'stale') onStale();
    },
  });
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setDraft((d) => ({ ...d, [k]: v }));
  const startEdit = () => {
    setDraft(draftOf(i));
    setErrors({});
    save.reset();
    setEditing(true);
  };
  const stopEdit = () => {
    setEditing(false);
    setDiscard(false);
    focusAfterCommit(() => editRef.current);
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const detectedAt = fromSgtInput(draft.detectedAt);
    const from = draft.occurredFrom ? fromSgtInput(draft.occurredFrom) : null;
    const to = draft.occurredTo ? fromSgtInput(draft.occurredTo) : null;
    const next: DraftErrors = {};
    if (!draft.title.trim()) next.title = 'Enter a title.';
    if (!detectedAt) next.detectedAt = 'Enter when it was detected.';
    else if (Date.parse(detectedAt) > Date.now()) next.detectedAt = "This can't be in the future.";
    if ((draft.occurredFrom && !from) || (draft.occurredTo && !to))
      next.occurredTo = 'Enter a full date and time, or leave both empty.';
    else if (from && to && Date.parse(from) > Date.parse(to))
      next.occurredTo = "The end can't be before the start.";
    if (!draft.summary.trim()) next.summary = 'Say what happened.';
    setErrors(next);
    if (Object.keys(next).length || !detectedAt) return;
    const opt = (v: string) => (v.trim() ? v.trim() : null);
    save.mutate({
      version: i.version,
      title: draft.title.trim(),
      source: draft.source,
      detectedAt,
      occurredFrom: from,
      occurredTo: to,
      summary: draft.summary.trim(),
      cause: opt(draft.cause),
      dataCategories: draft.dataCategories,
      harm: opt(draft.harm),
      containment: opt(draft.containment),
      tenantSteps: opt(draft.tenantSteps),
    });
  };

  const occurred =
    i.occurredFrom || i.occurredTo
      ? `${i.occurredFrom ? dateTime(i.occurredFrom) : 'Unknown'} to ${i.occurredTo ? dateTime(i.occurredTo) : 'Unknown'}`
      : 'Unknown';
  const busy = save.isPending;
  const textArea = (k: keyof Draft & string, label: string, error?: string) => (
    <Field id={`as-${k}`} label={label} error={error}>
      <textarea
        id={`as-${k}`}
        className="input input--area"
        maxLength={4000}
        value={draft[k] as string}
        aria-invalid={!!error || undefined}
        aria-describedby={describedBy(`as-${k}`, error)}
        onChange={(e) => set(k, e.target.value as never)}
      />
    </Field>
  );

  return (
    <Card
      id="assessment-title"
      title="Assessment"
      action={
        !editing && i.status !== 'closed' ? (
          <Button ref={editRef} variant="secondary" onClick={startEdit}>
            Edit assessment
          </Button>
        ) : undefined
      }
    >
      {!editing ? (
        <MetaGrid
          className="incident-meta"
          items={[
            { label: 'How it was found', value: SOURCE_TEXT[i.source] },
            {
              label: 'Detected',
              value: <time dateTime={i.detectedAt}>{dateTime(i.detectedAt)}</time>,
            },
            { label: 'When it happened', value: occurred },
            { label: 'What happened', value: <span className="prewrap">{i.summary}</span> },
            { label: 'Cause', value: <span className="prewrap">{textOr(i.cause)}</span> },
            {
              label: 'Kinds of data involved',
              value: i.dataCategories.length
                ? i.dataCategories.map((c) => CATEGORY_TEXT[c]).join(', ')
                : 'Still being assessed',
            },
            { label: 'Likely impact', value: <span className="prewrap">{textOr(i.harm)}</span> },
            {
              label: 'What we have done',
              value: <span className="prewrap">{textOr(i.containment)}</span>,
            },
            {
              label: 'What businesses should do',
              value: <span className="prewrap">{textOr(i.tenantSteps, 'Nothing yet')}</span>,
            },
          ]}
        />
      ) : (
        <form className="dialog-stack incident-form" onSubmit={submit} noValidate>
          <Field id="as-title" label="Title" error={errors.title}>
            <input
              id="as-title"
              className="input"
              maxLength={120}
              value={draft.title}
              aria-invalid={!!errors.title || undefined}
              aria-describedby={describedBy('as-title', errors.title)}
              onChange={(e) => set('title', e.target.value)}
            />
          </Field>
          <Field id="as-source" label="How it was found">
            <select
              id="as-source"
              className="input"
              value={draft.source}
              onChange={(e) => set('source', e.target.value as IncidentSource)}
            >
              {INCIDENT_SOURCES.map((s) => (
                <option key={s} value={s}>
                  {SOURCE_TEXT[s]}
                </option>
              ))}
            </select>
          </Field>
          <Field id="as-detected" label="Detected at (Singapore time)" error={errors.detectedAt}>
            <input
              id="as-detected"
              className="input"
              type="datetime-local"
              value={draft.detectedAt}
              aria-invalid={!!errors.detectedAt || undefined}
              aria-describedby={describedBy('as-detected', errors.detectedAt)}
              onChange={(e) => set('detectedAt', e.target.value)}
            />
          </Field>
          <Field id="as-from" label="Occurred from (Singapore time, optional)">
            <input
              id="as-from"
              className="input"
              type="datetime-local"
              value={draft.occurredFrom}
              onChange={(e) => set('occurredFrom', e.target.value)}
            />
          </Field>
          <Field
            id="as-to"
            label="Occurred to (Singapore time, optional)"
            error={errors.occurredTo}
          >
            <input
              id="as-to"
              className="input"
              type="datetime-local"
              value={draft.occurredTo}
              aria-invalid={!!errors.occurredTo || undefined}
              aria-describedby={describedBy('as-to', errors.occurredTo)}
              onChange={(e) => set('occurredTo', e.target.value)}
            />
          </Field>
          {textArea('summary', 'What happened', errors.summary)}
          {textArea('cause', 'Cause')}
          <fieldset className="field incident-fieldset">
            <legend className="field__label">Kinds of data involved</legend>
            {INCIDENT_DATA_CATEGORIES.map((c) => (
              <label key={c} className="checkbox">
                <input
                  type="checkbox"
                  checked={draft.dataCategories.includes(c)}
                  onChange={(e) =>
                    set(
                      'dataCategories',
                      e.target.checked
                        ? INCIDENT_DATA_CATEGORIES.filter(
                            (x) => x === c || draft.dataCategories.includes(x),
                          )
                        : draft.dataCategories.filter((x) => x !== c),
                    )
                  }
                />
                {CATEGORY_TEXT[c]}
              </label>
            ))}
          </fieldset>
          {textArea('harm', 'Likely impact')}
          {textArea('containment', 'What we have done')}
          {textArea('tenantSteps', 'What businesses should do')}
          {save.isError && errorCode(save.error) !== 'stale' && <DialogError />}
          <div className="kaki-dialog__actions">
            <Button
              type="button"
              variant="secondary"
              disabled={busy}
              onClick={() => (dirty ? setDiscard(true) : stopEdit())}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={busy} aria-busy={busy || undefined}>
              {busy ? 'Saving…' : 'Save'}
            </Button>
          </div>
        </form>
      )}
      <ConfirmDialog
        open={discard || blocker.state === 'blocked'}
        onOpenChange={(open) => {
          if (open) return;
          setDiscard(false);
          if (blocker.state === 'blocked') blocker.reset();
        }}
        title="Discard changes?"
        confirmLabel="Discard changes"
        confirmVariant="danger"
        onConfirm={() => {
          if (blocker.state === 'blocked') {
            setDiscard(false);
            blocker.proceed();
          } else stopEdit();
        }}
      >
        <p>Your changes to the assessment haven&apos;t been saved.</p>
      </ConfirmDialog>
    </Card>
  );
}

// ---- Businesses --------------------------------------------------------------------------------

function BusinessesCard({
  i,
  headingRef,
  onAdd,
  onAssess,
  onNotice,
}: {
  i: OpsIncident;
  headingRef: React.RefObject<HTMLHeadingElement | null>;
  onAdd: () => void;
  onAssess: (t: OpsIncidentTenant, state: 'affected' | 'not_affected') => void;
  onNotice: (t: OpsIncidentTenant, kind: IncidentNoticeKind) => void;
}) {
  const open = i.status !== 'closed';
  const now = new Date();
  return (
    <Card
      id="businesses-title"
      title="Businesses"
      headingRef={headingRef}
      action={
        open ? (
          <Button variant="secondary" onClick={onAdd}>
            Add businesses
          </Button>
        ) : undefined
      }
    >
      {i.tenants.length === 0 ? (
        <p className="caption">No businesses added yet.</p>
      ) : (
        <div
          className="table-scroll"
          role="region"
          tabIndex={0}
          aria-labelledby="businesses-caption"
        >
          <table className="ops-table">
            <caption id="businesses-caption" className="sr-only">
              Businesses in this incident
            </caption>
            <thead>
              <tr>
                <th scope="col">Business</th>
                <th scope="col">State</th>
                <th scope="col">Confirmed</th>
                <th scope="col">People affected</th>
                <th scope="col">Notice due</th>
                <th scope="col">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {i.tenants.map((t) => {
                const action = noticeAction(t);
                const pending = unsentNotice(t);
                const due = tenantDueText(t, now);
                const name = t.tenant.name;
                return (
                  <tr key={t.tenant.id}>
                    <th scope="row">
                      <Link to={`/tenants/${t.tenant.id}`}>{name}</Link>
                    </th>
                    <td>
                      <TenantStateChip state={t.state} />
                    </td>
                    <td className="ops-table__time">
                      {t.confirmedAt ? (
                        <time dateTime={t.confirmedAt}>{dateTime(t.confirmedAt)}</time>
                      ) : (
                        '—'
                      )}
                    </td>
                    <td>{t.state === 'affected' ? individualsText(t.individuals) : '—'}</td>
                    <td>
                      {pending && pending.kind === 'initial' ? (
                        `Queued at ${dateTime(pending.queuedAt)}`
                      ) : due.overdue ? (
                        <OverdueText text={due.text} />
                      ) : (
                        due.text
                      )}
                    </td>
                    <td>
                      {open && t.state === 'possible' && (
                        <span className="row-actions">
                          <Button variant="secondary" onClick={() => onAssess(t, 'affected')}>
                            Mark affected<span className="sr-only"> {name}</span>
                          </Button>
                          <Button variant="ghost" onClick={() => onAssess(t, 'not_affected')}>
                            Mark not affected<span className="sr-only"> {name}</span>
                          </Button>
                        </span>
                      )}
                      {open && action && (
                        <Button
                          variant="secondary"
                          data-notice={t.tenant.id}
                          // aria-disabled keeps the button focusable while a notice sends, so
                          // focus can return to it from the dialog (ui-design).
                          aria-disabled={action.pending ? true : undefined}
                          onClick={() => {
                            if (!action.pending) onNotice(t, action.kind);
                          }}
                        >
                          {action.pending ? 'Send update' : action.label}
                          <span className="sr-only"> {name}</span>
                        </Button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

function NoticesCard({ i }: { i: OpsIncident }) {
  const rows = i.tenants
    .flatMap((t) => t.notices.map((n) => ({ ...n, tenant: t.tenant })))
    .sort((a, b) => Date.parse(b.queuedAt) - Date.parse(a.queuedAt));
  return (
    <Card id="notices-title" title="Notices sent">
      {rows.length === 0 ? (
        <p className="caption">No notices yet.</p>
      ) : (
        <div className="table-scroll" role="region" tabIndex={0} aria-labelledby="notices-caption">
          <table className="ops-table">
            <caption id="notices-caption" className="sr-only">
              Notices sent to businesses
            </caption>
            <thead>
              <tr>
                <th scope="col">Business</th>
                <th scope="col">Kind</th>
                <th scope="col">Queued</th>
                <th scope="col">Sent</th>
                <th scope="col">Recipients</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((n) => {
                const sent = noticeSentText(n);
                return (
                  <tr key={n.id}>
                    <th scope="row">{n.tenant.name}</th>
                    <td>{NOTICE_KIND_TEXT[n.kind]}</td>
                    <td>
                      <time dateTime={n.queuedAt}>{dateTime(n.queuedAt)}</time> by {n.queuedBy.name}
                    </td>
                    <td data-testid="notice-sent">
                      {sent.failed ? <FailedText text={sent.text} /> : sent.text}
                    </td>
                    <td>{recipientsText(n.recipients)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

function TimelineCard({ i, onNote }: { i: OpsIncident; onNote: () => void }) {
  const events = [...i.events].sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  return (
    <Card
      id="timeline-title"
      title="Timeline"
      action={
        <Button variant="secondary" onClick={onNote}>
          Add note
        </Button>
      }
    >
      <ol className="incident-timeline">
        {events.map((e) => (
          <li key={e.id}>
            <p>
              <time dateTime={e.at}>{dateTime(e.at)}</time> · {e.operator?.name ?? 'System'}
            </p>
            <p className="incident-timeline__text">{eventText(e)}</p>
            {e.note && <p className="caption prewrap">{e.note}</p>}
          </li>
        ))}
      </ol>
    </Card>
  );
}

// ---- Dialogs -----------------------------------------------------------------------------------

function SimpleDialog({
  title,
  busy,
  submitLabel,
  busyLabel,
  onClose,
  onSubmit,
  error,
  children,
}: {
  title: string;
  busy: boolean;
  submitLabel: string;
  busyLabel: string;
  onClose: () => void;
  onSubmit: () => void;
  error?: ReactNode;
  children: ReactNode;
}) {
  return (
    <FormDialog
      open
      onOpenChange={(next) => (next ? undefined : onClose())}
      title={title}
      busy={busy}
    >
      <form
        className="dialog-stack"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          onSubmit();
        }}
      >
        {children}
        {error}
        <div className="kaki-dialog__actions">
          <Button type="button" variant="secondary" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" disabled={busy} aria-busy={busy || undefined}>
            {busy ? busyLabel : submitLabel}
          </Button>
        </div>
      </form>
    </FormDialog>
  );
}

function NoteField({
  id,
  label,
  value,
  onChange,
  error,
  required = false,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (v: string) => void;
  error?: string | undefined;
  required?: boolean;
}) {
  return (
    <Field id={id} label={label} error={error}>
      <textarea
        id={id}
        className="input input--area"
        maxLength={4000}
        required={required}
        value={value}
        aria-invalid={!!error || undefined}
        aria-describedby={describedBy(id, error)}
        onChange={(e) => onChange(e.target.value)}
      />
    </Field>
  );
}

function NoteDialog({
  id,
  onClose,
  onDone,
}: {
  id: string;
  onClose: () => void;
  onDone: (fresh: OpsIncident) => void;
}) {
  const [note, setNote] = useState('');
  const [error, setError] = useState<string>();
  const add = useMutation({
    mutationFn: (n: string) => api.noteIncident(id, n),
    onSuccess: onDone,
  });
  return (
    <SimpleDialog
      title="Add note"
      busy={add.isPending}
      submitLabel="Add note"
      busyLabel="Adding…"
      onClose={onClose}
      onSubmit={() => {
        if (!note.trim()) return setError('Write the note.');
        setError(undefined);
        add.mutate(note.trim());
      }}
      error={add.isError ? <DialogError /> : undefined}
    >
      <NoteField
        id="note-text"
        label="Note"
        value={note}
        onChange={setNote}
        error={error}
        required
      />
    </SimpleDialog>
  );
}

function CloseDialog({
  i,
  onClose,
  onDone,
  onStale,
}: {
  i: OpsIncident;
  onClose: () => void;
  onDone: (fresh: OpsIncident) => void;
  onStale: () => void;
}) {
  const [outcome, setOutcome] = useState<IncidentOutcome | ''>('');
  const [note, setNote] = useState('');
  const [errors, setErrors] = useState<{ outcome?: string; note?: string }>({});
  const close = useMutation({
    mutationFn: (o: IncidentOutcome) =>
      api.setIncidentStatus(i.id, {
        version: i.version,
        status: 'closed',
        outcome: o,
        note: note.trim(),
      }),
    onSuccess: onDone,
    onError: (err) => {
      if (errorCode(err) === 'stale') onStale();
    },
  });
  const refusal = close.isError ? closeErrorText(errorCode(close.error)) : null;
  return (
    <SimpleDialog
      title="Close incident"
      busy={close.isPending}
      submitLabel="Close incident"
      busyLabel="Closing…"
      onClose={onClose}
      onSubmit={() => {
        const next: typeof errors = {};
        if (!outcome) next.outcome = 'Choose an outcome.';
        if (!note.trim()) next.note = 'Write a closing note.';
        setErrors(next);
        if (outcome && !next.note) close.mutate(outcome);
      }}
      error={
        close.isError ? (
          refusal ? (
            <div className="alert alert--danger" role="alert">
              <p>{refusal}</p>
            </div>
          ) : (
            <DialogError />
          )
        ) : undefined
      }
    >
      <fieldset
        className="field incident-fieldset"
        aria-describedby={errors.outcome ? 'close-outcome-error' : undefined}
      >
        <legend className="field__label">Outcome</legend>
        {(['breach', 'not_breach'] as const).map((o) => (
          <label key={o} className="checkbox">
            <input
              type="radio"
              name="close-outcome"
              checked={outcome === o}
              onChange={() => setOutcome(o)}
            />
            {OUTCOME_TEXT[o]}
          </label>
        ))}
        {errors.outcome && (
          <p className="field__error" id="close-outcome-error">
            <span aria-hidden="true">!</span> {errors.outcome}
          </p>
        )}
      </fieldset>
      <NoteField
        id="close-note"
        label="Closing note"
        value={note}
        onChange={setNote}
        error={errors.note}
        required
      />
    </SimpleDialog>
  );
}

function AssessDialog({
  id,
  tenant,
  state,
  onClose,
  onDone,
}: {
  id: string;
  tenant: OpsIncidentTenant;
  state: 'affected' | 'not_affected';
  onClose: () => void;
  onDone: (fresh: OpsIncident) => void;
}) {
  const [people, setPeople] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState<string>();
  const assess = useMutation({
    mutationFn: (individuals: number | null) =>
      api.assessIncidentTenant(id, tenant.tenant.id, {
        state,
        ...(state === 'affected' ? { individuals } : {}),
        ...(note.trim() ? { note: note.trim() } : {}),
      }),
    onSuccess: onDone,
  });
  const affected = state === 'affected';
  return (
    <SimpleDialog
      title={`Mark ${tenant.tenant.name} ${affected ? 'affected' : 'not affected'}`}
      busy={assess.isPending}
      submitLabel={affected ? 'Mark affected' : 'Mark not affected'}
      busyLabel="Saving…"
      onClose={onClose}
      onSubmit={() => {
        const n = people.trim() === '' ? null : Number(people);
        if (n !== null && (!Number.isInteger(n) || n < 0 || n > INCIDENT_INDIVIDUALS_MAX))
          return setError('Enter a whole number, or leave it empty.');
        setError(undefined);
        assess.mutate(n);
      }}
      error={
        assess.isError ? (
          errorCode(assess.error) === 'notice_sent' ? (
            <div className="alert alert--danger" role="alert">
              <p>A notice has already been sent to this business.</p>
            </div>
          ) : (
            <DialogError />
          )
        ) : undefined
      }
    >
      {affected && (
        <>
          <p>The 24-hour notice clock starts now.</p>
          <Field
            id="assess-people"
            label="People affected (estimate, optional)"
            error={error}
            help="Leave empty while it's still being assessed."
          >
            <input
              id="assess-people"
              className="input"
              type="number"
              inputMode="numeric"
              min={0}
              max={INCIDENT_INDIVIDUALS_MAX}
              step={1}
              value={people}
              aria-invalid={!!error || undefined}
              aria-describedby={describedBy('assess-people', error, true)}
              onChange={(e) => setPeople(e.target.value)}
            />
          </Field>
        </>
      )}
      <NoteField id="assess-note" label="Note (optional)" value={note} onChange={setNote} />
    </SimpleDialog>
  );
}

function AddBusinessesDialog({
  i,
  onClose,
  onDone,
}: {
  i: OpsIncident;
  onClose: () => void;
  onDone: (fresh: OpsIncident, added: number) => void;
}) {
  const [q, setQ] = useState('');
  const [query, setQuery] = useState('');
  const [picked, setPicked] = useState<Map<string, string>>(new Map());
  const already = new Set(i.tenants.map((t) => t.tenant.id));
  const results = useQuery({
    queryKey: ['ops-tenants', 'incident-search', query],
    queryFn: () => api.tenants({ ...(query ? { q: query } : {}), sort: 'name' }),
  });
  const add = useMutation({
    mutationFn: () => api.addIncidentTenants(i.id, [...picked.keys()]),
    onSuccess: (fresh) => onDone(fresh, picked.size),
  });
  const [error, setError] = useState<string>();
  const rows = (results.data?.items ?? []).filter((t) => !already.has(t.id));
  return (
    <SimpleDialog
      title="Add businesses"
      busy={add.isPending}
      submitLabel={picked.size ? `Add ${count(picked.size)}` : 'Add'}
      busyLabel="Adding…"
      onClose={onClose}
      onSubmit={() => {
        if (!picked.size) return setError('Choose at least one business.');
        setError(undefined);
        add.mutate();
      }}
      error={add.isError ? <DialogError /> : undefined}
    >
      <div className="ops-filters__search">
        <Field id="add-q" label="Search businesses">
          <input
            id="add-q"
            className="input"
            type="search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                setQuery(q.trim());
              }
            }}
          />
        </Field>
        <Button type="button" variant="secondary" onClick={() => setQuery(q.trim())}>
          Search
        </Button>
      </div>
      <fieldset
        className="field incident-fieldset incident-pick"
        aria-describedby={error ? 'add-error' : undefined}
        aria-busy={results.isPending || undefined}
      >
        <legend className="field__label">Businesses</legend>
        {results.isError && <p className="caption">Couldn&apos;t search. Try again.</p>}
        {results.isSuccess && rows.length === 0 && <p className="caption">No businesses match.</p>}
        {rows.map((t) => (
          <label key={t.id} className="checkbox">
            <input
              type="checkbox"
              checked={picked.has(t.id)}
              disabled={!picked.has(t.id) && picked.size >= 200}
              onChange={(e) =>
                setPicked((m) => {
                  const next = new Map(m);
                  if (e.target.checked) next.set(t.id, t.name);
                  else next.delete(t.id);
                  return next;
                })
              }
            />
            {t.name}
          </label>
        ))}
        {error && (
          <p className="field__error" id="add-error">
            <span aria-hidden="true">!</span> {error}
          </p>
        )}
      </fieldset>
      <p className="caption" aria-live="polite">
        {picked.size ? `${count(picked.size)} chosen` : ''}
      </p>
    </SimpleDialog>
  );
}

/**
 * The notice dialog (ui-design, D4): the exact text, who gets it, step-up when due, and
 * focus starting on Cancel, because a sent notice can't be recalled.
 */
function NoticeDialog({
  id,
  tenant,
  notice,
  stepUpFresh,
  onClose,
  onDone,
}: {
  id: string;
  tenant: OpsIncidentTenant;
  notice: IncidentNoticeKind;
  stepUpFresh: boolean;
  onClose: () => void;
  onDone: (fresh: OpsIncident) => void;
}) {
  const queryClient = useQueryClient();
  const field = useStepUpField(!stepUpFresh);
  const preview = useQuery({
    queryKey: [...INCIDENTS_KEY, 'preview', id, tenant.tenant.id, notice],
    queryFn: () => api.noticePreview(id, tenant.tenant.id, notice),
    retry: false,
  });
  const send = useMutation({
    mutationFn: async () => {
      const code = field.body();
      if (code === 'invalid') return null;
      return runWithStepUp({
        code,
        stepUp: api.stepUp,
        action: () => api.queueNotice(id, tenant.tenant.id, notice),
      });
    },
    onSuccess: (r) => {
      if (!r) return;
      void queryClient.invalidateQueries({ queryKey: ME_KEY });
      if (r.ok) onDone(r.value);
      else field.require();
    },
    onError: (err) => {
      void queryClient.invalidateQueries({ queryKey: ME_KEY });
      field.handleError(err);
    },
  });
  const code = send.isError ? errorCode(send.error) : null;
  const codeError = !!field.error || !!field.locked || code === 'step_up_required';
  const named = noticeErrorText(code);
  const p = preview.data;
  const missing = p ? missingText(p.missing) : null;
  return (
    <ActionDialog
      open
      focusCancel
      onClose={onClose}
      title={`Send security notice to ${tenant.tenant.name}`}
      field={field}
      stepUpId="notice-code"
      busy={send.isPending}
      submitLabel="Send notice"
      busyLabel="Sending…"
      submitDisabled={!p}
      onSubmit={() => send.mutate()}
      error={
        send.isError && !codeError ? (
          <div className="alert alert--danger" role="alert">
            <p>{named ?? 'Something went wrong. Try again.'}</p>
          </div>
        ) : undefined
      }
    >
      {preview.isPending && <div className="skeleton-card" aria-hidden="true" />}
      {preview.isError && (
        <div className="alert alert--danger" role="alert">
          <p>
            {noticeErrorText(errorCode(preview.error)) ?? "Couldn't load the notice. Try again."}
          </p>
        </div>
      )}
      {p && (
        <>
          <p>
            <strong>Subject:</strong> {p.subject}
          </p>
          <div
            className="notice-text"
            role="region"
            aria-label="Notice text"
            tabIndex={0}
            data-testid="notice-text"
          >
            {p.text}
          </div>
          <p>
            Goes to {count(p.recipients)} {p.recipients === 1 ? 'person' : 'people'}: the
            business&apos;s Owner and Admins.
          </p>
          {missing && (
            <div className="alert alert--warning">
              <p>{missing}</p>
            </div>
          )}
        </>
      )}
    </ActionDialog>
  );
}
