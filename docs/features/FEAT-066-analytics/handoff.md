# Handoff: FEAT-066 — Insights: analytics with date range and CSV; approval analytics
Branch: feat/FEAT-066-analytics · PR: none · Updated: 2026-12-23 by build (backend)
Stage done: build (T1–T4 of 7)
Next: build (UI, T5–T7) — kickoff: "Build FEAT-066 (UI) on branch feat/FEAT-066-analytics. Read docs/build/STATE.md, then run .claude/skills/feature-stage/SKILL.md, stage build (UI session, from T5)."

## What the UI session needs
- API: `GET /api/v1/analytics?from&to` → `AnalyticsView`; `GET /api/v1/analytics/export?from&to` → CSV (filename `insights-<from>-to-<to>.csv`). Bad/missing dates, `from > to`, `to` after today SGT, > 366 days → 400 `{ error: 'invalid_range' }`.
- Dashboard client (done in T4): `api.analytics(range)` and `api.analyticsCsv(range)` → `{ name, blob }` in `lib/api.ts`; `range` is `AnalyticsQuery` (`{ from, to }`).
- Contracts: `PlainDate`, `AnalyticsQuery`, `AnalyticsView`, `AnalyticsDuration`, `ApprovalEditChange` (section "Insights" at the end of contracts).
- View facts: `trend.channels` always lists widget, email, telegram (zeros included), `counts.length = buckets.length`; `conversion.byChannel` lists all three too. `unanswered.topics[].question` is the newest ask (may be '' if none found). Deleted facts are labelled "Removed fact". Approval rate is the UI's: (approved + editedApproved) ÷ (approved + editedApproved + rejected).
- Null rules: Agent → `scope: 'own'`, null topQuestions/unanswered/conversion/feedback/responseTimes.ai; `unanswered` also null without `kb.manage`; `approvals` null without approval rights (an Agent with rights gets only their own decisions).
- CSV long format: `section,metric,dimension,period_start,value`; overall conversations row is `trend,total,all,,<n>` (useful for the E2E total check).
- Audit event `analytics.exported` (payload `{ from, to, scope }`): add `'analytics.exported': 'Insights exported'` to `apps/dashboard/src/lib/audit.ts`.
- Exports from `@kaki/analytics` also include `rangeOf`, `sgtToday`, `MAX_RANGE_DAYS`, `DAILY_BUCKET_MAX_DAYS` (server-side; the dashboard should keep its own pure helpers per design §5.6).

## Left to CI or later
- E2E `insights.e2e.ts` and axe run in the verify stage's GitHub CI (no local stack).
- T7 still owes code-map.md entries for the backend parts (Schema 0068, analytics `insights.ts`/`approval-stats.ts`/`insights-csv.ts`, API `insights.ts`).

## Pending for Ken
- Non-blocking: D1 (no rollups), D5 (top questions by fact), D8 (aggregate-only CSV) at his next decision-log review (rows 108–114).
