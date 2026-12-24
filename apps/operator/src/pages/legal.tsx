import type {
  LegalVersionStatus,
  OpsLegalOverview,
  OpsLegalVersion,
  OpsLegalVersionSummary,
} from '@kaki/contracts';
import { Button, ErrorState, MetaGrid } from '@kaki/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { api, errorCode, ME_KEY } from '../lib/api.ts';
import { Field } from '../lib/field.tsx';
import { describedBy } from '../lib/form.ts';
import {
  LEGAL_KEY,
  VERSION_STATUS_TEXT,
  acceptanceText,
  dateHint,
  diffLines,
  earliestFor,
  effectiveText,
  hasChanges,
  materialText,
  needsNotice,
  noticesText,
  publishErrorText,
  publishErrors,
  publishedText,
  recipientsLine,
  registryText,
  withdrawErrorText,
  type DiffLine,
  type PublishErrors,
} from '../lib/legal.ts';
import { runWithStepUp } from '../lib/step-up.ts';
import { ActionDialog } from '../parts/action-dialog.tsx';
import { Icon } from '../parts/incident-parts.tsx';
import { useFocusAfterCommit } from '../parts/use-focus-after-commit.ts';
import { useStepUpField } from '../parts/use-step-up.ts';

type Doc = OpsLegalOverview['documents'][number];
type Dialog =
  { kind: 'publish'; doc: Doc } | { kind: 'withdraw'; doc: Doc; v: OpsLegalVersionSummary };

const STATUS_LOOK: Record<LegalVersionStatus, [string, Parameters<typeof Icon>[0]['name']]> = {
  current: ['success', 'check'],
  scheduled: ['warning', 'clock'],
  superseded: ['neutral', 'dash'],
  withdrawn: ['neutral', 'minus'],
};

/** Version status badge: icon and text. */
export function LegalStatusChip({ status }: { status: LegalVersionStatus }) {
  const [tone, icon] = STATUS_LOOK[status];
  return (
    <span className={`chip chip--${tone} status-chip`}>
      <Icon name={icon} />
      {VERSION_STATUS_TEXT[status]}
    </span>
  );
}

const DIFF_ICON: Record<DiffLine['kind'], Parameters<typeof Icon>[0]['name']> = {
  added: 'plus',
  removed: 'minus',
  changed: 'edit',
};

/** The diff as a list of lines, each with its icon; a location change is called out. */
export function DiffList({ lines }: { lines: DiffLine[] }) {
  return (
    <ul className="legal-diff">
      {lines.map((l) => (
        <li key={l.text} className={l.location ? 'legal-diff__location' : undefined}>
          <Icon name={l.location ? 'alert' : DIFF_ICON[l.kind]} />
          {l.text}
        </li>
      ))}
    </ul>
  );
}

/** SCR-OPS-009 Legal documents (AUTH-08, GOV-07, GOV-11, UC-34; FEAT-073 ui-design). */
export function LegalPage() {
  const queryClient = useQueryClient();
  const overview = useQuery({ queryKey: [...LEGAL_KEY, 'overview'], queryFn: api.legal });
  const me = useQuery({ queryKey: ME_KEY, queryFn: api.me });
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [said, setSaid] = useState('');
  const headings = useRef(new Map<string, HTMLHeadingElement | null>());
  const focusAfterCommit = useFocusAfterCommit();
  const stepUpFresh = me.data?.state === 'ok' ? me.data.stepUpFresh : false;
  const o = overview.data;

  return (
    <main id="main" className="ops__main" aria-busy={overview.isPending || undefined}>
      <div className="page-head">
        <div>
          <h1 className="page-title">Legal documents</h1>
          <p className="caption">
            Publish new versions of the terms and the sub-processor list. Material changes and new
            sub-processors are announced to every business 30 days ahead.
          </p>
        </div>
      </div>
      {overview.isError && (
        <ErrorState
          title="We couldn't load the legal documents."
          action={
            <Button variant="secondary" onClick={() => void overview.refetch()}>
              Try again
            </Button>
          }
        />
      )}
      {overview.isPending && (
        <div className="incident-stack" aria-hidden="true">
          {[0, 1, 2, 3].map((n) => (
            <div key={n} className="skeleton-card" />
          ))}
        </div>
      )}
      {o && (
        <div className="incident-stack">
          {o.documents.map((doc) => (
            <DocumentCard
              key={doc.document}
              doc={doc}
              registry={doc.document === 'subprocessors' ? o.registry : null}
              headingRef={(el) => {
                headings.current.set(doc.document, el);
              }}
              onPublish={() => setDialog({ kind: 'publish', doc })}
              onWithdraw={(v) => setDialog({ kind: 'withdraw', doc, v })}
            />
          ))}
        </div>
      )}
      {o && dialog?.kind === 'publish' && (
        <PublishDialog
          doc={dialog.doc}
          overview={o}
          stepUpFresh={stepUpFresh}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.kind === 'withdraw' && (
        <WithdrawDialog
          doc={dialog.doc}
          v={dialog.v}
          stepUpFresh={stepUpFresh}
          onClose={() => setDialog(null)}
          onDone={() => {
            void queryClient.invalidateQueries({ queryKey: LEGAL_KEY });
            setSaid('Withdrawn');
            const doc = dialog.doc.document;
            setDialog(null);
            // The dialog's own focus return is prevented; the card heading takes focus.
            focusAfterCommit(() => headings.current.get(doc) ?? null);
          }}
        />
      )}
      <p className="sr-only" role="status" aria-live="polite">
        {said}
      </p>
    </main>
  );
}

function DocumentCard({
  doc,
  registry,
  headingRef,
  onPublish,
  onWithdraw,
}: {
  doc: Doc;
  registry: OpsLegalOverview['registry'] | null;
  headingRef: (el: HTMLHeadingElement | null) => void;
  onPublish: () => void;
  onWithdraw: (v: OpsLegalVersionSummary) => void;
}) {
  const id = `legal-${doc.document}`;
  const { current, scheduled } = doc;
  const acceptance = scheduled?.acceptance ?? current.acceptance;
  const acceptanceOf = scheduled?.acceptance ? scheduled : current;
  const items = [
    {
      label: 'In effect',
      value: `${current.version} · since ${effectiveText(current.effectiveAt)}`,
      testId: `${id}-current`,
    },
    {
      label: 'Scheduled',
      value: scheduled ? (
        <span className="legal-scheduled">
          {scheduled.version} · takes effect {effectiveText(scheduled.effectiveAt)}
          <LegalStatusChip status="scheduled" />
        </span>
      ) : (
        'None'
      ),
      testId: `${id}-scheduled`,
    },
    ...(doc.document !== 'subprocessors' && acceptance
      ? [
          {
            label: 'Accepted',
            value: (
              <Link to={`/legal/versions/${acceptanceOf.id}`}>{acceptanceText(acceptance)}</Link>
            ),
          },
        ]
      : []),
    ...(scheduled?.notices
      ? [{ label: 'Notices', value: noticesText(scheduled.notices), testId: `${id}-notices` }]
      : []),
  ];
  const blockedId = `${id}-blocked`;
  return (
    <section className="card incident-card" aria-labelledby={id} data-testid={id}>
      <div className="incident-card__head">
        <h2 className="section-title" id={id} ref={headingRef} tabIndex={-1}>
          {doc.title}
        </h2>
        <div className="card-actions">
          {scheduled && (
            <Button variant="danger-ghost" onClick={() => onWithdraw(scheduled)}>
              Withdraw scheduled version<span className="sr-only"> of {doc.title}</span>
            </Button>
          )}
          <Button
            variant="secondary"
            disabled={!!scheduled}
            aria-describedby={scheduled ? blockedId : undefined}
            onClick={onPublish}
          >
            Publish new version<span className="sr-only"> of {doc.title}</span>
          </Button>
        </div>
      </div>
      {scheduled && (
        <p className="caption" id={blockedId}>
          Withdraw the scheduled version first to publish another.
        </p>
      )}
      <MetaGrid items={items} />
      {registry &&
        (hasChanges(registry.diff) ? (
          <div className="alert alert--info" data-testid="registry-diff">
            <p>{registryText(registry.diff)}</p>
          </div>
        ) : (
          <p className="caption">The published list matches the code registry.</p>
        ))}
      <details className="legal-history">
        <summary>History</summary>
        <div className="table-scroll" role="region" tabIndex={0} aria-labelledby={`${id}-history`}>
          <table className="ops-table">
            <caption id={`${id}-history`} className="sr-only">
              {doc.title} version history
            </caption>
            <thead>
              <tr>
                <th scope="col">Version</th>
                <th scope="col">Status</th>
                <th scope="col">Material</th>
                <th scope="col">Takes effect</th>
                <th scope="col">Published</th>
              </tr>
            </thead>
            <tbody>
              {doc.history.map((v) => (
                <tr key={v.id}>
                  <th scope="row">
                    <Link to={`/legal/versions/${v.id}`}>{v.version}</Link>
                  </th>
                  <td>
                    <LegalStatusChip status={v.status} />
                  </td>
                  <td>{materialText(v)}</td>
                  <td>{effectiveText(v.effectiveAt)}</td>
                  <td>{publishedText(v)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </section>
  );
}

function PublishDialog({
  doc,
  overview,
  stepUpFresh,
  onClose,
}: {
  doc: Doc;
  overview: OpsLegalOverview;
  stepUpFresh: boolean;
  onClose: () => void;
}) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const field = useStepUpField(!stepUpFresh);
  const isList = doc.document === 'subprocessors';
  const diff = overview.registry.diff;
  const [version, setVersion] = useState('');
  const [summary, setSummary] = useState('');
  const [material, setMaterial] = useState(false);
  const [effectiveOn, setEffectiveOn] = useState('');
  const [body, setBody] = useState('');
  const [errors, setErrors] = useState<PublishErrors>({});
  const notice = needsNotice(doc.document, material, diff);
  const min = earliestFor(notice, overview.earliest);
  const publish = useMutation({
    mutationFn: async () => {
      const code = field.body();
      if (code === 'invalid') return null;
      return runWithStepUp({
        code,
        stepUp: api.stepUp,
        action: () =>
          api.publishLegal({
            document: doc.document,
            version: version.trim(),
            summary: summary.trim(),
            effectiveOn,
            ...(isList ? {} : { material, ...(body.trim() ? { body } : {}) }),
          }),
      });
    },
    onSuccess: (r) => {
      if (!r) return;
      void queryClient.invalidateQueries({ queryKey: ME_KEY });
      if (!r.ok) return field.require();
      const v: OpsLegalVersion = r.value;
      void queryClient.invalidateQueries({ queryKey: LEGAL_KEY });
      void navigate(`/legal/versions/${v.id}`, {
        state: { focusTitle: true, said: `Published ${doc.title} version ${v.version}` },
      });
    },
    onError: (err) => {
      void queryClient.invalidateQueries({ queryKey: ME_KEY });
      if (field.handleError(err)) return;
      const named = publishErrorText(err);
      if (named?.field) setErrors((e) => ({ ...e, [named.field!]: named.text }));
    },
  });
  const submit = () => {
    const next = publishErrors({ version, summary, material, effectiveOn, body }, min);
    setErrors(next);
    if (Object.keys(next).length) return;
    publish.mutate();
  };
  const code = publish.isError ? errorCode(publish.error) : null;
  const named = publish.isError ? publishErrorText(publish.error) : null;
  const codeError = !!field.error || !!field.locked || code === 'step_up_required';
  const lines = diffLines(diff);
  const busy = publish.isPending;
  return (
    <ActionDialog
      open
      onClose={onClose}
      title={`Publish ${doc.title} version`}
      field={field}
      stepUpId="legal-code"
      busy={busy}
      submitLabel="Publish version"
      busyLabel="Publishing…"
      onSubmit={submit}
      error={
        <>
          <p className="caption" data-testid="recipients-line">
            {recipientsLine(doc.document, notice, effectiveOn)}
          </p>
          {publish.isError && !codeError && !named?.field && (
            <div className="alert alert--danger" role="alert">
              <p>{named?.text ?? 'Something went wrong. Try again.'}</p>
            </div>
          )}
        </>
      }
    >
      <Field
        id="legal-version"
        label="Version label"
        error={errors.version}
        help="Letters, digits, dots and dashes, e.g. 2027-01-25"
      >
        <input
          id="legal-version"
          className="input"
          value={version}
          maxLength={32}
          required
          disabled={busy}
          aria-invalid={!!errors.version || undefined}
          aria-describedby={describedBy('legal-version', errors.version, true)}
          onChange={(e) => setVersion(e.target.value)}
        />
      </Field>
      <Field
        id="legal-summary"
        label="What's changing"
        error={errors.summary}
        help="Businesses see this in the email and on Privacy and data."
      >
        <textarea
          id="legal-summary"
          className="input input--area"
          rows={4}
          value={summary}
          maxLength={2000}
          required
          disabled={busy}
          aria-invalid={!!errors.summary || undefined}
          aria-describedby={describedBy('legal-summary', errors.summary, true)}
          onChange={(e) => setSummary(e.target.value)}
        />
      </Field>
      {!isList && (
        <div className="field">
          <label className="checkbox" htmlFor="legal-material">
            <input
              id="legal-material"
              type="checkbox"
              checked={material}
              disabled={busy}
              aria-describedby="legal-material-help"
              onChange={(e) => setMaterial(e.target.checked)}
            />
            <span>This is a material change</span>
          </label>
          <p className="field__help" id="legal-material-help">
            The Owner of every business must accept it, and it can take effect no sooner than 30
            days from today.
          </p>
        </div>
      )}
      <Field
        id="legal-effective"
        label="Takes effect on (Singapore date)"
        error={errors.effectiveOn}
        help={dateHint(notice, overview.earliest)}
      >
        <input
          id="legal-effective"
          className="input"
          type="date"
          value={effectiveOn}
          min={min}
          required
          disabled={busy}
          aria-invalid={!!errors.effectiveOn || undefined}
          aria-describedby={describedBy('legal-effective', errors.effectiveOn, true)}
          onChange={(e) => setEffectiveOn(e.target.value)}
        />
      </Field>
      {!isList && (
        <Field
          id="legal-body"
          label="Full text (optional)"
          error={errors.body}
          help={
            doc.document === 'dpa'
              ? 'Use plain text without special symbols; it is printed in the DPA PDF.'
              : 'Plain text; leave a blank line between paragraphs.'
          }
        >
          <textarea
            id="legal-body"
            className="input input--area"
            rows={6}
            value={body}
            maxLength={200_000}
            disabled={busy}
            aria-invalid={!!errors.body || undefined}
            aria-describedby={describedBy('legal-body', errors.body, true)}
            onChange={(e) => setBody(e.target.value)}
          />
        </Field>
      )}
      {isList && (
        <div className="legal-changes" data-testid="registry-changes">
          <h3 className="field__label">Changes from the published list</h3>
          {lines.length ? (
            <DiffList lines={lines} />
          ) : (
            <p className="caption">No changes: the published list matches the code registry.</p>
          )}
          {diff.needsNotice && (
            <p className="caption">Every business&apos;s Owner and Admins will be emailed.</p>
          )}
        </div>
      )}
    </ActionDialog>
  );
}

function WithdrawDialog({
  doc,
  v,
  stepUpFresh,
  onClose,
  onDone,
}: {
  doc: Doc;
  v: OpsLegalVersionSummary;
  stepUpFresh: boolean;
  onClose: () => void;
  onDone: () => void;
}) {
  const queryClient = useQueryClient();
  const field = useStepUpField(!stepUpFresh);
  const withdraw = useMutation({
    mutationFn: async () => {
      const code = field.body();
      if (code === 'invalid') return null;
      return runWithStepUp({ code, stepUp: api.stepUp, action: () => api.withdrawLegal(v.id) });
    },
    onSuccess: (r) => {
      if (!r) return;
      void queryClient.invalidateQueries({ queryKey: ME_KEY });
      if (r.ok) onDone();
      else field.require();
    },
    onError: (err) => {
      void queryClient.invalidateQueries({ queryKey: ME_KEY });
      field.handleError(err);
    },
  });
  const code = withdraw.isError ? errorCode(withdraw.error) : null;
  const codeError = !!field.error || !!field.locked || code === 'step_up_required';
  const sent = v.notices?.sent ?? 0;
  return (
    <ActionDialog
      open
      focusCancel
      danger
      onClose={onClose}
      onCloseAutoFocus={(e) => e.preventDefault()}
      title={`Withdraw ${doc.title} version ${v.version}?`}
      field={field}
      stepUpId="legal-withdraw-code"
      busy={withdraw.isPending}
      submitLabel="Withdraw version"
      busyLabel="Withdrawing…"
      onSubmit={() => withdraw.mutate()}
      error={
        withdraw.isError && !codeError ? (
          <div className="alert alert--danger" role="alert">
            <p>{withdrawErrorText(code) ?? 'Something went wrong. Try again.'}</p>
          </div>
        ) : undefined
      }
    >
      <p>
        It won&apos;t take effect.{' '}
        {sent > 0
          ? `${sent} ${sent === 1 ? 'business that was' : 'businesses that were'} already emailed get a short withdrawal email; unsent notices are cancelled.`
          : 'No business has been emailed yet; unsent notices are cancelled.'}
      </p>
    </ActionDialog>
  );
}
