import { Button, EmptyState, ErrorState } from '@kaki/ui';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { api, ApiError } from '../lib/api.ts';
import { useToast } from '../lib/form.ts';
import {
  downloadInsightsCsv,
  isEmpty,
  presetRange,
  rangeCaption,
  rangeFromSearch,
  searchOf,
  sgtToday,
  useInsights,
  type Range,
} from '../lib/insights.ts';
import { useProgress } from '../lib/onboarding.ts';
import { Glyph } from './conversation-parts.tsx';
import {
  ApprovalStats,
  ChannelTrend,
  Conversion,
  Feedback,
  InsightsSkeleton,
  RangeBar,
  ResponseTimes,
  SummaryTiles,
  TopQuestions,
  UnansweredTopics,
} from './insights-parts.tsx';

/** Insights (SCR-APP-034; DSH-02, APR-05, UC-37; FEAT-066 ui-design). */
export function InsightsPage() {
  const [today] = useState(() => sgtToday());
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const { range, valid } = rangeFromSearch(params, today);
  const [toast, setToast] = useToast();
  const [downloading, setDownloading] = useState(false);

  // Missing or invalid dates: the last 30 days, without a history entry.
  useEffect(() => {
    if (!valid) void navigate({ search: searchOf(range) }, { replace: true });
  }, [valid, range.from, range.to]); // eslint-disable-line react-hooks/exhaustive-deps

  const go = (next: Range) => void navigate({ search: searchOf(next) });
  const insights = useInsights(range);

  // A hand-edited URL the server rejects (e.g. a date that's today in UTC but not yet in SGT).
  const invalid = insights.error instanceof ApiError && insights.error.code === 'invalid_range';
  useEffect(() => {
    if (invalid) void navigate({ search: searchOf(presetRange('30d', today)) }, { replace: true });
  }, [invalid]); // eslint-disable-line react-hooks/exhaustive-deps

  const download = async () => {
    setDownloading(true);
    try {
      await downloadInsightsCsv(range);
    } catch {
      setToast('Couldn’t download the CSV. Try again.');
    } finally {
      setDownloading(false);
    }
  };

  return (
    <div className="insights">
      <div className="page-header">
        <h1 className="page-title">Insights</h1>
        <Button variant="secondary" onClick={() => void download()} disabled={downloading}>
          {downloading ? (
            <>
              <span className="spinner" aria-hidden="true" /> Preparing…
            </>
          ) : (
            <>
              <Glyph name="download" /> Download CSV
            </>
          )}
        </Button>
      </div>
      <RangeBar range={range} today={today} onChange={go} />
      <p className="insights-caption" data-testid="insights-range">
        {rangeCaption(range)}
      </p>
      <Figures insights={insights} onLonger={() => go(presetRange('12m', today))} />
      {toast && (
        <div className="toast" role="status">
          {toast}
        </div>
      )}
    </div>
  );
}

function Figures({
  insights,
  onLonger,
}: {
  insights: ReturnType<typeof useInsights>;
  onLonger: () => void;
}) {
  const me = useQuery({ queryKey: ['me'], queryFn: api.me });
  const manager = me.data?.role === 'owner' || me.data?.role === 'admin';
  const progress = useProgress({ enabled: manager });

  if (insights.data) {
    const view = insights.data;
    const own = view.scope === 'own';
    if (isEmpty(view))
      return (
        <EmptyState
          title="No conversations in this period"
          action={
            own ? undefined : (
              <div className="insights-empty-actions">
                <Button variant="secondary" onClick={onLonger}>
                  Try a longer range
                </Button>
                {progress.data && !progress.data.firstLiveAt && (
                  <Link to="/coach">Test your assistant</Link>
                )}
              </div>
            )
          }
        />
      );
    return (
      <div className="insights-figures">
        <SummaryTiles view={view} />
        <ChannelTrend view={view} />
        {own ? (
          <ResponseTimes view={view} />
        ) : (
          <div className="insights-grid">
            <div className="insights-col">
              {view.topQuestions && <TopQuestions items={view.topQuestions} />}
              {view.unanswered && <UnansweredTopics data={view.unanswered} />}
            </div>
            <div className="insights-col">
              <ResponseTimes view={view} />
              {view.conversion && <Conversion data={view.conversion} />}
              {view.feedback && <Feedback data={view.feedback} />}
            </div>
          </div>
        )}
        {view.approvals && <ApprovalStats data={view.approvals} own={own} />}
      </div>
    );
  }
  if (insights.isError)
    return (
      <ErrorState
        title="Couldn’t load insights."
        action={
          <Button variant="secondary" onClick={() => void insights.refetch()}>
            Try again
          </Button>
        }
      />
    );
  return <InsightsSkeleton tiles={me.data?.role === 'agent' ? 2 : 4} />;
}
