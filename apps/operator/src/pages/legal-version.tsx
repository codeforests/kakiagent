import type { OpsLegalVersion } from '@kaki/contracts';
import { Button, EmptyState, ErrorState, MetaGrid } from '@kaki/ui';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useParams } from 'react-router';
import { api, errorCode } from '../lib/api.ts';
import { dateTime } from '../lib/format.ts';
import {
  LEGAL_KEY,
  businessesShown,
  diffLines,
  effectiveText,
  hasChanges,
  materialText,
  noticeText,
  paragraphs,
  peopleText,
  publishedText,
  unsentNotices,
} from '../lib/legal.ts';
import { FailedText, Icon } from '../parts/incident-parts.tsx';
import { DiffList, LegalStatusChip } from './legal.tsx';

/** SCR-OPS-009 version page (FEAT-073 ui-design): text or list, notice, acceptance and notices. */
export function LegalVersionPage() {
  const { id = '' } = useParams();
  const location = useLocation();
  const version = useQuery({
    queryKey: [...LEGAL_KEY, 'version', id],
    queryFn: () => api.legalVersion(id),
    // Notices still being sent refresh every 15 s (ui-design).
    refetchInterval: (q) => (q.state.data && unsentNotices(q.state.data) ? 15_000 : false),
  });
  const titleRef = useRef<HTMLHeadingElement>(null);
  const state = location.state as { focusTitle?: boolean; said?: string } | null;
  const loaded = version.isSuccess;
  useEffect(() => {
    if (state?.focusTitle && loaded) titleRef.current?.focus();
  }, [state?.focusTitle, loaded]);

  if (version.isError && ['not_found', 'bad_request'].includes(errorCode(version.error) ?? ''))
    return (
      <main id="main" className="ops__main">
        <EmptyState
          title="This version doesn't exist."
          action={
            <Button asChild variant="secondary">
              <Link to="/legal">Back to legal documents</Link>
            </Button>
          }
        />
      </main>
    );

  const v = version.data;
  return (
    <main id="main" className="ops__main" aria-busy={version.isPending || undefined}>
      <nav aria-label="Breadcrumb" className="breadcrumb">
        <ol>
          <li>
            <Link to="/legal">Legal documents</Link>
          </li>
          {v && (
            <li>
              <span aria-current="page">
                {v.title} {v.version}
              </span>
            </li>
          )}
        </ol>
      </nav>
      {version.isError && !v && (
        <ErrorState
          title="We couldn't load this version."
          action={
            <Button variant="secondary" onClick={() => void version.refetch()}>
              Try again
            </Button>
          }
        />
      )}
      {version.isPending && (
        <div aria-hidden="true">
          <div className="skeleton-line skeleton-title" />
          <div className="incident-stack">
            {[0, 1].map((n) => (
              <div key={n} className="skeleton-card" />
            ))}
          </div>
        </div>
      )}
      {v && <VersionView v={v} titleRef={titleRef} />}
      <p className="sr-only" role="status" aria-live="polite">
        {state?.said ?? ''}
      </p>
    </main>
  );
}

function VersionView({
  v,
  titleRef,
}: {
  v: OpsLegalVersion;
  titleRef: React.RefObject<HTMLHeadingElement | null>;
}) {
  const isList = v.document === 'subprocessors';
  return (
    <>
      <div className="tenant-head">
        <div className="tenant-head__main">
          <h1 className="page-title" ref={titleRef} tabIndex={-1}>
            {v.title} {v.version}
          </h1>
          <p className="tenant-head__meta">
            <LegalStatusChip status={v.status} />
          </p>
        </div>
      </div>
      <MetaGrid
        items={[
          { label: 'Takes effect', value: effectiveText(v.effectiveAt) },
          { label: 'Published', value: publishedText(v) },
          { label: 'Material', value: materialText(v) },
          ...(v.withdrawnAt ? [{ label: 'Withdrawn', value: dateTime(v.withdrawnAt) }] : []),
        ]}
      />
      <div className="incident-stack">
        <section className="card incident-card" aria-labelledby="legal-summary-title">
          <h2 className="section-title" id="legal-summary-title">
            What&apos;s changing
          </h2>
          <p className="prewrap">{v.summary}</p>
        </section>
        {isList ? <ListCard v={v} /> : <TextCard body={v.body} />}
        {v.noticeText && (
          <section className="card incident-card" aria-labelledby="legal-email-title">
            <h2 className="section-title" id="legal-email-title">
              Email sent to businesses
            </h2>
            <div
              className="notice-text"
              role="region"
              aria-label="Email text"
              tabIndex={0}
              data-testid="legal-notice-text"
            >
              {v.noticeText}
            </div>
          </section>
        )}
        <BusinessesCard v={v} />
      </div>
    </>
  );
}

function TextCard({ body }: { body: string | null }) {
  return (
    <section className="card incident-card" aria-labelledby="legal-text-title">
      <h2 className="section-title" id="legal-text-title">
        Full text
      </h2>
      {body ? (
        <div className="legal-text" role="region" aria-label="Full text" tabIndex={0}>
          {paragraphs(body).map((p, i) => (
            <p key={i}>{p}</p>
          ))}
        </div>
      ) : (
        <p className="caption">
          No full text yet. The page shows a note that it arrives before the pilot.
        </p>
      )}
    </section>
  );
}

function ListCard({ v }: { v: OpsLegalVersion }) {
  const s = v.snapshot;
  const lines = v.diff && hasChanges(v.diff) ? diffLines(v.diff) : [];
  return (
    <section className="card incident-card" aria-labelledby="legal-list-title">
      <h2 className="section-title" id="legal-list-title">
        Sub-processors
      </h2>
      {lines.length > 0 && (
        <div className="alert alert--info" data-testid="version-diff">
          <p>Changes from the previous version:</p>
          <DiffList lines={lines} />
        </div>
      )}
      {s && (
        <>
          <div className="table-scroll" role="region" tabIndex={0} aria-labelledby="sp-caption">
            <table className="ops-table">
              <caption id="sp-caption" className="sr-only">
                Sub-processors
              </caption>
              <thead>
                <tr>
                  <th scope="col">Name</th>
                  <th scope="col">Service</th>
                  <th scope="col">Purpose</th>
                  <th scope="col">Location</th>
                  <th scope="col">Data stored</th>
                </tr>
              </thead>
              <tbody>
                {s.subProcessors.map((p) => (
                  <tr key={p.name}>
                    <th scope="row">{p.name}</th>
                    <td>{p.service}</td>
                    <td>{p.purpose}</td>
                    <td>{p.location}</td>
                    <td>{p.dataAtRest ? 'Yes' : 'No'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <h3 className="field__label" id="tr-title">
            Cross-border transfers
          </h3>
          <div className="table-scroll" role="region" tabIndex={0} aria-labelledby="tr-title">
            <table className="ops-table">
              <thead>
                <tr>
                  <th scope="col">Data</th>
                  <th scope="col">From</th>
                  <th scope="col">To</th>
                  <th scope="col">Purpose</th>
                  <th scope="col">Safeguard</th>
                  <th scope="col">Retention</th>
                </tr>
              </thead>
              <tbody>
                {s.transfers.map((t) => (
                  <tr key={`${t.data}-${t.to}`}>
                    <th scope="row">{t.data}</th>
                    <td>{t.from}</td>
                    <td>{t.to}</td>
                    <td>{t.purpose}</td>
                    <td>{t.safeguard}</td>
                    <td>{t.retention}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}

function BusinessesCard({ v }: { v: OpsLegalVersion }) {
  const tracksAcceptance = !!v.acceptance;
  const [filter, setFilter] = useState<'pending' | 'all'>(tracksAcceptance ? 'pending' : 'all');
  const rows = businessesShown(v, filter);
  const showNotice = v.businesses.some((b) => b.notice);
  return (
    <section className="card incident-card" aria-labelledby="legal-businesses-title">
      <div className="incident-card__head">
        <h2 className="section-title" id="legal-businesses-title">
          Businesses
        </h2>
        {tracksAcceptance && (
          <div className="field">
            <span className="field__label" id="legal-show">
              Show
            </span>
            <div className="segmented" role="radiogroup" aria-labelledby="legal-show">
              {(
                [
                  ['pending', 'Not yet accepted'],
                  ['all', 'All'],
                ] as const
              ).map(([value, label]) => (
                <label key={value} className="segmented__option">
                  <input
                    type="radio"
                    name="legal-businesses"
                    checked={filter === value}
                    onChange={() => setFilter(value)}
                  />
                  <span>{label}</span>
                </label>
              ))}
            </div>
          </div>
        )}
      </div>
      {rows.length === 0 ? (
        <p className="caption">
          {tracksAcceptance && filter === 'pending'
            ? 'Every business has accepted this version.'
            : 'No businesses.'}
        </p>
      ) : (
        <div className="table-scroll" role="region" tabIndex={0} aria-labelledby="biz-caption">
          <table className="ops-table">
            <caption id="biz-caption" className="sr-only">
              Businesses
            </caption>
            <thead>
              <tr>
                <th scope="col">Business</th>
                {tracksAcceptance && <th scope="col">Accepted</th>}
                {showNotice && <th scope="col">Notice</th>}
                {showNotice && <th scope="col">Recipients</th>}
              </tr>
            </thead>
            <tbody>
              {rows.map((b) => {
                const n = noticeText(b.notice);
                return (
                  <tr key={b.tenant.id} data-testid={`legal-business-${b.tenant.id}`}>
                    <th scope="row">
                      <Link to={`/tenants/${b.tenant.id}`}>{b.tenant.name}</Link>
                    </th>
                    {tracksAcceptance && (
                      <td>
                        {b.acceptedAt ? (
                          <time dateTime={b.acceptedAt}>{dateTime(b.acceptedAt)}</time>
                        ) : (
                          <span className="incident-flag">
                            <Icon name="clock" />
                            Not yet
                          </span>
                        )}
                      </td>
                    )}
                    {showNotice && <td>{n.failed ? <FailedText text={n.text} /> : n.text}</td>}
                    {showNotice && <td>{peopleText(b.notice?.recipients ?? null)}</td>}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
