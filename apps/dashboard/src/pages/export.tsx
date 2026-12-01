import type { ExportOverview, TenantExport } from '@kaki/contracts';
import { Button, EmptyState, ErrorState, MetaGrid } from '@kaki/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { api, ApiError } from '../lib/api.ts';
import { useNow } from '../lib/approvals.ts';
import {
  announcement,
  canRequest,
  countsText,
  dateTimeText,
  dayTimeText,
  EXPORT_KEY,
  expiryText,
  FAILURE_TEXT,
  progressPercent,
  progressText,
  reloadsOn,
  sizeText,
  statusOf,
  tooManyText,
  useExportOverview,
} from '../lib/export.ts';
import { useToast } from '../lib/form.ts';
import { ReauthCancelled, useReauthGuard } from '../lib/reauth.ts';
import { Breadcrumb } from './data-request-parts.tsx';

const CONTENTS = [
  'Knowledge base: facts with their history, sources and uploaded files',
  'Conversations with every message and attachment',
  'Contacts, leads and consent records, including withdrawn consent',
  'Website visit records and data requests',
  'The audit log',
  'Your settings and team list',
];

/**
 * `/settings/export`: SCR-APP-051 Export all data (GOV-12, UC-24; FEAT-062 ui-design), Owner
 * and Admin. One card holds the newest export's state (polled every 5 s while it is queued or
 * running); requesting and downloading need a fresh sign-in (`useReauthGuard`).
 */
export function ExportPage() {
  const me = useQuery({ queryKey: ['me'], queryFn: api.me });
  const allowed = me.data ? me.data.role === 'owner' || me.data.role === 'admin' : undefined;
  const overview = useExportOverview(allowed === true);
  const [toast, setToast] = useToast();
  const forbidden =
    allowed === false || (overview.error instanceof ApiError && overview.error.status === 403);

  const header = (
    <>
      <Breadcrumb current="Export all data" />
      <div className="page-header">
        <div className="page-header__text">
          <h1 className="page-title">Export all data</h1>
        </div>
      </div>
    </>
  );

  if (forbidden)
    return (
      <div className="export-page">
        {header}
        <EmptyState title="You don't have access to this page">
          Only the Owner and Admins can export your business data.
        </EmptyState>
      </div>
    );

  return (
    <div className="export-page">
      {header}
      {toast && (
        <div className="toast" role="status">
          {toast}
        </div>
      )}
      <ExportPanel overview={overview} onToast={setToast} />
      <section className="card stack" aria-labelledby="export-contents-title">
        <h2 className="section-title" id="export-contents-title">
          What's in the export
        </h2>
        <ul className="export-contents">
          {CONTENTS.map((c) => (
            <li key={c}>{c}</li>
          ))}
        </ul>
        <p className="export-secondary">
          Files are CSV and JSON in one ZIP file, with a README that explains each one. Passwords,
          channel tokens and connection secrets are not included.
        </p>
      </section>
    </div>
  );
}

/**
 * The export card (FEAT-062), also on the scheduled-for-deletion page (FEAT-010 ui-design):
 * the newest export's state with request and download (both re-auth).
 */
export function ExportPanel({
  overview,
  onToast,
}: {
  overview: ReturnType<typeof useExportOverview>;
  onToast: (m: string) => void;
}) {
  return (
    <section
      className="card stack export-card"
      aria-labelledby="export-title"
      aria-busy={overview.isPending || undefined}
      data-testid="export-card"
    >
      <h2 className="section-title" id="export-title">
        Your data export
      </h2>
      {overview.isPending ? (
        <div className="stack" aria-label="Loading your exports">
          <div className="skeleton-line export-skeleton__line" />
          <div className="skeleton-field export-skeleton__button" />
        </div>
      ) : overview.isError ? (
        <ErrorState
          title="We couldn't load your exports."
          action={
            <Button variant="secondary" onClick={() => void overview.refetch()}>
              Try again
            </Button>
          }
        />
      ) : (
        <ExportState data={overview.data} onToast={onToast} />
      )}
    </section>
  );
}

function ExportState({ data, onToast }: { data: ExportOverview; onToast: (m: string) => void }) {
  const qc = useQueryClient();
  const { guard } = useReauthGuard();
  const now = useNow(30_000);
  const latest = data.latest;
  const status = latest ? statusOf(latest, now) : null;
  const [othersRunning, setOthersRunning] = useState(false);
  const [downloadFailed, setDownloadFailed] = useState(false);
  const downloadButton = useRef<HTMLButtonElement>(null);
  const reload = () => void qc.invalidateQueries({ queryKey: EXPORT_KEY });

  const start = useMutation({
    mutationFn: () => guard(() => api.requestExport()),
    onSuccess: (row) => {
      setOthersRunning(false);
      qc.setQueryData<ExportOverview>(EXPORT_KEY, (old) =>
        old ? { ...old, latest: row, requestsLeft: Math.max(0, old.requestsLeft - 1) } : old,
      );
      reload();
      onToast("Export started. We'll email you when it's ready.");
    },
    onError: (err) => {
      if (err instanceof ReauthCancelled) return;
      if (err instanceof ApiError && err.code === 'export_running') setOthersRunning(true);
      if (reloadsOn(err)) reload();
    },
  });

  const download = useMutation({
    mutationFn: (id: string) => guard(() => api.downloadExport(id)),
    onMutate: () => setDownloadFailed(false),
    onSuccess: (res) => {
      window.location.assign(res.url);
      onToast('Download started.');
      reload();
    },
    onError: (err) => {
      if (err instanceof ReauthCancelled) return;
      if (reloadsOn(err)) reload();
      else setDownloadFailed(true);
    },
  });

  // When the export turns ready, move focus to "Download ZIP" only if it was on the request
  // button that the running state removed (focus fell to the body), else leave it.
  const prevStatus = useRef(status);
  useEffect(() => {
    if (prevStatus.current !== status && status === 'ready') {
      const active = document.activeElement;
      if (!active || active === document.body) downloadButton.current?.focus();
    }
    prevStatus.current = status;
  }, [status]);

  const allowed = canRequest(data) && status !== 'queued' && status !== 'running';
  const tooMany = data.requestsLeft === 0 && status !== 'queued' && status !== 'running';
  const requestButton = (label: string, variant: 'primary' | 'secondary' = 'primary') => (
    <>
      <Button
        variant={variant}
        className="export-action"
        disabled={!allowed || start.isPending}
        aria-busy={start.isPending || undefined}
        aria-describedby={tooMany ? 'export-too-many' : undefined}
        onClick={() => start.mutate()}
      >
        {start.isPending ? 'Starting…' : label}
      </Button>
      {tooMany && (
        <p className="export-hint" id="export-too-many">
          {tooManyText(data.nextRequestAt)}
        </p>
      )}
    </>
  );

  return (
    <>
      <div className="sr-only" role="status" data-testid="export-live">
        {announcement(latest ? { status: status ?? latest.status, step: latest.step } : null)}
      </div>
      {!latest ? (
        <>
          <p className="export-lede">
            We'll put all your business data in one ZIP file. It usually takes a few minutes, and
            we'll email you when it's ready. The download works for 24 hours.
          </p>
          <div className="export-actions">{requestButton('Export all data')}</div>
        </>
      ) : status === 'queued' || status === 'running' ? (
        <Running row={latest} othersRunning={othersRunning} />
      ) : status === 'ready' ? (
        <>
          <span className="chip chip--success export-chip">Ready</span>
          <MetaGrid
            className="export-meta"
            items={[
              { label: 'Created', value: dateTimeText(latest.readyAt ?? latest.requestedAt) },
              { label: 'Size', value: latest.bytes === null ? '—' : sizeText(latest.bytes) },
              {
                label: 'Expires',
                value: latest.expiresAt ? expiryText(latest.expiresAt, now) : '—',
                testId: 'export-expires',
              },
              { label: 'Downloads', value: String(latest.downloads) },
            ]}
          />
          {latest.counts && countsText(latest.counts) && (
            <p className="export-secondary" data-testid="export-counts">
              {countsText(latest.counts)}
            </p>
          )}
          {downloadFailed && (
            <div className="alert alert--danger" role="alert">
              <p>We couldn't start the download. Try again.</p>
            </div>
          )}
          <div className="export-actions">
            <Button
              ref={downloadButton}
              className="export-action"
              disabled={download.isPending}
              aria-busy={download.isPending || undefined}
              onClick={() => download.mutate(latest.id)}
            >
              {download.isPending ? 'Preparing download…' : 'Download ZIP'}
            </Button>
            {requestButton('Export again', 'secondary')}
          </div>
        </>
      ) : status === 'expired' ? (
        <>
          <span className="chip chip--neutral export-chip">Expired</span>
          <p className="export-lede">
            {latest.expiresAt
              ? `This export expired on ${dayTimeText(latest.expiresAt)} and its file was deleted.`
              : 'This export expired and its file was deleted.'}
          </p>
          <div className="export-actions">{requestButton('Export all data')}</div>
        </>
      ) : (
        <>
          <div className="alert alert--danger" data-testid="export-failed">
            <p className="alert__title">The export didn't finish.</p>
            <p>{FAILURE_TEXT[latest.failure ?? 'internal']}</p>
          </div>
          {latest.failure !== 'too_large' && (
            <div className="export-actions">{requestButton('Try again')}</div>
          )}
        </>
      )}
    </>
  );
}

function Running({ row, othersRunning }: { row: TenantExport; othersRunning: boolean }) {
  const percent = progressPercent(row);
  const text = progressText(row);
  return (
    <>
      {othersRunning && (
        <div className="alert alert--info">
          <p>Someone on your team already started an export.</p>
        </div>
      )}
      <span className="chip chip--info export-chip">Preparing</span>
      <div className="export-progress">
        <div
          className="progress"
          role="progressbar"
          aria-label="Export progress"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={percent ?? undefined}
          aria-valuetext={text}
        >
          <div
            className={
              percent === null ? 'progress__bar progress__bar--indeterminate' : 'progress__bar'
            }
            style={percent === null ? undefined : { width: `${percent}%` }}
          />
        </div>
        <span className="export-progress__text" data-testid="export-step">
          {text}
        </span>
      </div>
      <p className="export-secondary">
        You can leave this page. We'll email {row.requestedBy.name} when it's ready.
      </p>
      <MetaGrid
        className="export-meta"
        items={[
          {
            label: 'Requested',
            value: `${dateTimeText(row.requestedAt)} by ${row.requestedBy.name}`,
          },
        ]}
      />
    </>
  );
}
