import { useQuery } from '@tanstack/react-query';
import { Link, useParams, useSearchParams } from 'react-router';
import { api, ApiError } from '../lib/api.ts';
import { sgtToday } from '../lib/insights.ts';
import { formatDay } from '../lib/privacy.ts';
import { paragraphs } from '../lib/terms.ts';
import { AuthLayout } from './auth-layout.tsx';
import { NotFound } from './system.tsx';

/**
 * `/legal/:document?version=` (FEAT-005 supporting route; FEAT-073 ui-design): the version in
 * effect, or a named version, from the published versions. The full text arrives after legal
 * review; until then the page says so.
 */
export function LegalPage() {
  const { document = '' } = useParams();
  const [search] = useSearchParams();
  const version = search.get('version') ?? undefined;
  const doc = useQuery({
    queryKey: ['legal', document, version ?? null],
    queryFn: () => api.legalDocument(document, version),
    retry: (n, err) => !(err instanceof ApiError && err.status < 500) && n < 2,
  });
  if (doc.isError && doc.error instanceof ApiError && [400, 404].includes(doc.error.status))
    return (
      <main id="main" className="auth">
        <NotFound />
      </main>
    );
  if (doc.isError)
    return (
      <AuthLayout title="We couldn't load this page">
        <p className="auth__body">Check your connection and try again.</p>
      </AuthLayout>
    );
  if (!doc.data) return <AuthLayout title=" " busy />;
  const d = doc.data;
  const scheduled = d.effectiveOn > sgtToday();
  return (
    <AuthLayout title={d.title}>
      <p className="auth__note" data-testid="legal-version">
        Version {d.version} ·{' '}
        {scheduled
          ? `takes effect ${formatDay(d.effectiveOn)}`
          : `in effect since ${formatDay(d.effectiveOn)}`}
      </p>
      {d.upcoming && !scheduled && (
        <div className="alert alert--info">
          <p>
            A new version takes effect on {formatDay(d.upcoming.effectiveOn)}.{' '}
            <Link to={`/legal/${d.document}?version=${encodeURIComponent(d.upcoming.version)}`}>
              Read version {d.upcoming.version}
            </Link>
          </p>
        </div>
      )}
      {d.summary && <p className="auth__body">{d.summary}</p>}
      {d.body ? (
        <div className="legal-body">
          {paragraphs(d.body).map((p, i) => (
            <p key={i}>{p}</p>
          ))}
        </div>
      ) : (
        <p className="auth__body">The full text will be published here before the pilot.</p>
      )}
    </AuthLayout>
  );
}
