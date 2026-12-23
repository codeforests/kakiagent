/**
 * Public interface of the `analytics` module (architecture §5.2): the usage ledger and
 * the cost governor (ADR-021, ADR-007; FEAT-004). Dashboards and the EIS report arrive
 * with FEAT-066 and FEAT-067. Other modules may import only this file.
 */
export {
  DEFAULT_GOVERNOR,
  runCostGovernor,
  usage,
  usageSink,
  type GovernorChange,
  type GovernorConfig,
} from './usage.js';
export {
  homeMetrics,
  NEEDS_YOU_EACH,
  windowsOf,
  type HomeMetricsInput,
  type HomeWindows,
} from './metrics.js';
export {
  DAILY_BUCKET_MAX_DAYS,
  insightsMetrics,
  InvalidRange,
  MAX_RANGE_DAYS,
  rangeOf,
  sgtToday,
  type InsightsInput,
  type InsightsMetrics,
  type InsightsRange,
} from './insights.js';
export { approvalStats, editChangesOf, type ApprovalStatsInput } from './approval-stats.js';
export { csvCell, INSIGHTS_CSV_HEADER, insightsCsv, insightsCsvFileName } from './insights-csv.js';
