/**
 * The Insights CSV (DSH-02; FEAT-066 §5.4, D8): one row per figure in long format
 * (`section,metric,dimension,period_start,value`), UTF-8 with BOM, CRLF. Aggregates and fact
 * labels only: no visitor question text and no staff reason text ever reaches the file.
 */
import type { AnalyticsView } from '@kaki/contracts';

/**
 * One CSV cell (RFC 4180), the same rule as governance's and leads' exports (analytics may
 * import neither): a cell a spreadsheet would read as a formula (starting `=`, `+`, `-`, `@`,
 * tab or CR) is prefixed with `'`; quoted when it holds a quote, comma or line break.
 */
export function csvCell(v: string | number | null): string {
  let s = v === null ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export const INSIGHTS_CSV_HEADER = ['section', 'metric', 'dimension', 'period_start', 'value'];

type Row = [string, string, string, string, number | null];

/** `insights-<from>-to-<to>.csv`. */
export const insightsCsvFileName = (range: { from: string; to: string }) =>
  `insights-${range.from}-to-${range.to}.csv`;

export function insightsCsv(view: AnalyticsView): string {
  const rows: Row[] = [];
  const add = (section: string, metric: string, dimension: string, value: number | null) =>
    rows.push([section, metric, dimension, '', value]);

  for (const c of view.trend.channels) {
    c.counts.forEach((n, i) =>
      rows.push(['trend', 'conversations', c.channel, view.trend.buckets[i] ?? '', n]),
    );
  }
  for (const c of view.trend.channels) add('trend', 'total', c.channel, c.total);
  add('trend', 'total', 'all', view.trend.total);

  for (const t of view.topQuestions ?? []) add('top_questions', 'answers', t.label, t.answers);

  const u = view.unanswered;
  if (u) {
    add('unanswered', 'asks', 'all', u.asks);
    for (const [reason, n] of Object.entries(u.byReason)) add('unanswered', 'asks', reason, n);
    add('unanswered', 'ungrouped', 'all', u.ungrouped);
    add('unanswered', 'topics', 'all', u.topics.length);
  }

  const cv = view.conversion;
  if (cv) {
    add('conversion', 'conversations', 'all', cv.conversations);
    add('conversion', 'with_lead', 'all', cv.withLead);
    for (const c of cv.byChannel) {
      add('conversion', 'conversations', c.channel, c.conversations);
      add('conversion', 'with_lead', c.channel, c.withLead);
    }
  }

  const { ai, staff } = view.responseTimes;
  if (ai) {
    add('response_times', 'ai_count', 'all', ai.count);
    add('response_times', 'ai_median_seconds', 'all', ai.medianSeconds);
    add('response_times', 'ai_p90_seconds', 'all', ai.p90Seconds);
  }
  add('response_times', 'staff_count', 'all', staff.count);
  add('response_times', 'staff_median_seconds', 'all', staff.medianSeconds);
  add('response_times', 'staff_p90_seconds', 'all', staff.p90Seconds);
  add('response_times', 'staff_unanswered', 'all', staff.unanswered);

  if (view.feedback) {
    add('feedback', 'thumbs_down', 'all', view.feedback.thumbsDown);
    add('feedback', 'conversations', 'all', view.feedback.conversations);
  }

  const a = view.approvals;
  if (a) {
    add('approvals', 'created', 'all', a.created);
    add('approvals', 'pending', 'all', a.pending);
    add('approvals', 'approved', 'all', a.approved);
    add('approvals', 'edited_approved', 'all', a.editedApproved);
    add('approvals', 'rejected', 'all', a.rejected);
    add('approvals', 'expired', 'all', a.expired);
    add('approvals', 'undeliverable', 'all', a.undeliverable);
    add('approvals', 'mean_decide_seconds', 'all', a.meanDecideSeconds);
    add('approvals', 'median_decide_seconds', 'all', a.medianDecideSeconds);
    for (const e of a.editChanges) add('approvals', 'edit_change', e.change, e.count);
  }

  const lines = [INSIGHTS_CSV_HEADER, ...rows].map((l) => l.map(csvCell).join(','));
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}
