import { INCIDENT_SOURCES, type IncidentSource, type OpsIncidentSummary } from '@kaki/contracts';
import { Button, EmptyState, ErrorState, FormDialog } from '@kaki/ui';
import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { api } from '../lib/api.ts';
import { Field } from '../lib/field.tsx';
import { describedBy } from '../lib/form.ts';
import { dateTime } from '../lib/format.ts';
import {
  INCIDENTS_KEY,
  SOURCE_TEXT,
  filterFromSearch,
  fromSgtInput,
  nextDueText,
  tenantsText,
  toSgtInput,
} from '../lib/incidents.ts';
import { DialogError } from '../parts/action-dialog.tsx';
import { IncidentStatusChip, OverdueText, RunbookLink } from '../parts/incident-parts.tsx';

const FILTERS = [
  ['open', 'Open'],
  ['closed', 'Closed'],
  ['all', 'All'],
] as const;

/** SCR-OPS-007 Incidents: the security incident register (GOV-10, UC-38; FEAT-072). */
export function IncidentsPage() {
  const [search, setSearch] = useSearchParams();
  const status = filterFromSearch(search);
  const [recording, setRecording] = useState(false);
  const list = useInfiniteQuery({
    queryKey: [...INCIDENTS_KEY, 'list', status],
    queryFn: ({ pageParam }) =>
      api.incidents({ status, ...(pageParam ? { cursor: pageParam } : {}) }),
    initialPageParam: '',
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
  const items = list.data?.pages.flatMap((p) => p.incidents) ?? [];
  const now = new Date();

  return (
    <main id="main" className="ops__main" aria-busy={list.isPending || undefined}>
      <div className="page-head">
        <div>
          <h1 className="page-title">Incidents</h1>
          <p className="caption">
            Suspected and confirmed security incidents. Each affected business must be notified
            within 24 hours of confirming its data is affected. <RunbookLink />
          </p>
        </div>
        <Button onClick={() => setRecording(true)}>Record incident</Button>
      </div>
      <form className="ops-filters" role="search" onSubmit={(e) => e.preventDefault()}>
        <div className="field">
          <span className="field__label" id="inc-show">
            Show
          </span>
          <div className="segmented" role="radiogroup" aria-labelledby="inc-show">
            {FILTERS.map(([value, label]) => (
              <label key={value} className="segmented__option">
                <input
                  type="radio"
                  name="incident-status"
                  checked={status === value}
                  onChange={() =>
                    setSearch(value === 'open' ? {} : { status: value }, { replace: true })
                  }
                />
                <span>{label}</span>
              </label>
            ))}
          </div>
        </div>
      </form>

      {list.isError && (
        <ErrorState
          title="We couldn't load incidents."
          action={
            <Button variant="secondary" onClick={() => void list.refetch()}>
              Try again
            </Button>
          }
        />
      )}
      {list.isSuccess && items.length === 0 && (
        <EmptyState
          title={
            status === 'closed'
              ? 'No closed incidents.'
              : status === 'all'
                ? 'No incidents recorded.'
                : 'No open incidents.'
          }
        />
      )}
      {(list.isPending || items.length > 0) && (
        <section className="card card--table">
          <div
            className="table-scroll"
            role="region"
            tabIndex={0}
            aria-labelledby="incidents-caption"
          >
            <table className="ops-table">
              <caption id="incidents-caption" className="sr-only">
                Incidents
              </caption>
              <thead>
                <tr>
                  <th scope="col">Ref</th>
                  <th scope="col">Title</th>
                  <th scope="col">Status</th>
                  <th scope="col">Businesses</th>
                  <th scope="col">Next notice due</th>
                  <th scope="col">Detected</th>
                </tr>
              </thead>
              <tbody>
                {list.isPending
                  ? Array.from({ length: 5 }, (_, i) => (
                      <tr key={i} aria-hidden="true">
                        <td colSpan={6}>
                          <div className="skeleton-line" />
                        </td>
                      </tr>
                    ))
                  : items.map((i) => <IncidentRow key={i.id} i={i} now={now} />)}
              </tbody>
            </table>
          </div>
        </section>
      )}
      {list.hasNextPage && (
        <div className="load-more">
          <Button
            variant="secondary"
            disabled={list.isFetchingNextPage}
            aria-busy={list.isFetchingNextPage || undefined}
            onClick={() => void list.fetchNextPage()}
          >
            {list.isFetchingNextPage ? 'Loading…' : 'Load more'}
          </Button>
        </div>
      )}
      {recording && <RecordIncidentDialog onClose={() => setRecording(false)} />}
    </main>
  );
}

function IncidentRow({ i, now }: { i: OpsIncidentSummary; now: Date }) {
  const due = nextDueText(i.nextDueAt, now);
  return (
    <tr>
      <th scope="row" className="mono">
        <Link to={`/incidents/${i.id}`}>{i.ref}</Link>
      </th>
      <td>{i.title}</td>
      <td>
        <IncidentStatusChip i={i} />
      </td>
      <td>{tenantsText(i.tenants)}</td>
      <td>{due.overdue ? <OverdueText text={due.text} /> : due.text}</td>
      <td className="ops-table__time">
        <time dateTime={i.detectedAt}>{dateTime(i.detectedAt)}</time>
      </td>
    </tr>
  );
}

interface RecordErrors {
  title?: string;
  detectedAt?: string;
  summary?: string;
}

/** Record incident (ui-design): no step-up, recording changes no business. */
function RecordIncidentDialog({ onClose }: { onClose: () => void }) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [title, setTitle] = useState('');
  const [source, setSource] = useState<IncidentSource>('operator_alert');
  const [detected, setDetected] = useState(() => toSgtInput(new Date()));
  const [summary, setSummary] = useState('');
  const [errors, setErrors] = useState<RecordErrors>({});
  const record = useMutation({
    mutationFn: api.recordIncident,
    onSuccess: (incident) => {
      void queryClient.invalidateQueries({ queryKey: INCIDENTS_KEY });
      void navigate(`/incidents/${incident.id}`, { state: { focusTitle: true } });
    },
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const detectedAt = fromSgtInput(detected);
    const next: RecordErrors = {};
    if (!title.trim()) next.title = 'Enter a title.';
    if (!detectedAt) next.detectedAt = 'Enter when it was detected.';
    else if (Date.parse(detectedAt) > Date.now()) next.detectedAt = "This can't be in the future.";
    if (!summary.trim()) next.summary = 'Say what happened.';
    setErrors(next);
    if (Object.keys(next).length || !detectedAt) return;
    record.mutate({ title: title.trim(), source, detectedAt, summary: summary.trim() });
  };
  const busy = record.isPending;
  return (
    <FormDialog
      open
      onOpenChange={(next) => (next ? undefined : onClose())}
      title="Record incident"
      busy={busy}
    >
      <form className="dialog-stack" onSubmit={submit} noValidate>
        <Field id="rec-title" label="Title" error={errors.title}>
          <input
            id="rec-title"
            className="input"
            value={title}
            maxLength={120}
            required
            aria-invalid={!!errors.title || undefined}
            aria-describedby={describedBy('rec-title', errors.title)}
            onChange={(e) => setTitle(e.target.value)}
          />
        </Field>
        <Field id="rec-source" label="How it was found">
          <select
            id="rec-source"
            className="input"
            value={source}
            onChange={(e) => setSource(e.target.value as IncidentSource)}
          >
            {INCIDENT_SOURCES.map((s) => (
              <option key={s} value={s}>
                {SOURCE_TEXT[s]}
              </option>
            ))}
          </select>
        </Field>
        <Field id="rec-detected" label="Detected at (Singapore time)" error={errors.detectedAt}>
          <input
            id="rec-detected"
            className="input"
            type="datetime-local"
            value={detected}
            max={toSgtInput(new Date())}
            required
            aria-invalid={!!errors.detectedAt || undefined}
            aria-describedby={describedBy('rec-detected', errors.detectedAt)}
            onChange={(e) => setDetected(e.target.value)}
          />
        </Field>
        <Field
          id="rec-summary"
          label="What happened"
          error={errors.summary}
          help="Don't include customers' personal details. NRIC, card and bank numbers are masked."
        >
          <textarea
            id="rec-summary"
            className="input input--area"
            rows={5}
            value={summary}
            maxLength={4000}
            required
            aria-invalid={!!errors.summary || undefined}
            aria-describedby={describedBy('rec-summary', errors.summary, true)}
            onChange={(e) => setSummary(e.target.value)}
          />
        </Field>
        {record.isError && <DialogError />}
        <div className="kaki-dialog__actions">
          <Button type="button" variant="secondary" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" disabled={busy} aria-busy={busy || undefined}>
            {busy ? 'Recording…' : 'Record incident'}
          </Button>
        </div>
      </form>
    </FormDialog>
  );
}
