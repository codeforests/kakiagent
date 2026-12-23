# Tasks: FEAT-066 — Insights: analytics with date range and CSV; approval analytics

> Executes: [technical-design.md](technical-design.md) (screens: [ui-design.md](ui-design.md))
> Status: in build (T1–T4 done) · Last updated: 2026-12-23 (build, backend)

- [x] T1 — Schema and contracts: `0068_insights_indexes.sql` (two indexes, design §4) + Drizzle `index(...)` entries; contracts section "Insights" (`PlainDate`, `AnalyticsQuery`, `AnalyticsView`, design §3) (AC-1)
      Done when: `scripts/test-env.sh pnpm --filter @kaki/db test:integration` passes (migration applies; RLS suite unchanged); `pnpm --filter @kaki/contracts typecheck` passes.
- [x] T2 — Range and figures: `packages/analytics/src/insights.ts` `rangeOf`, `InvalidRange`, `insightsMetrics` (design §5.1, §5.2), exported from `@kaki/analytics` (AC-1–AC-7, AC-9)
      Done when: unit tests for `rangeOf` (1 and 366 days, 367 rejected, `from > to`, future `to`, SGT boundaries, week buckets from Monday, every bucket present); `packages/analytics/test/insights.int.test.ts` (FEAT-065's `metrics.int.test.ts` setup) covers the 23:59:59/00:00 SGT boundary (AC-1), trend by channel + tenant B (AC-2), top questions incl. a fact twice in one reply and non-answer replies (AC-3), unanswered by reason, ungrouped, topics order and `open` (AC-4), conversion with a superseded lead (AC-5), AI and staff medians/p90 on a hand-computed set + an unanswered escalation (AC-6), thumbs-down counts (AC-7), Agent own scope (AC-9); all with an explicit `now`.
- [x] T3 — Approvals and CSV: `approval-stats.ts` (`approvalStats`, pure `editChangesOf`) and `insights-csv.ts` (`insightsCsv`, `csvCell` copy) (design §5.3, §5.4) (AC-8, AC-10)
      Done when: unit tests: `editChangesOf` one case per change kind, a no-change edit, unparsable terms skipped; `insightsCsv` BOM, CRLF, header, null sections omitted, `=` prefixed; integration: status counts, mean/median decide time, latest 5 reasons, own `decidedBy` filter.
- [x] T4 — API: `apps/api/src/insights.ts` `registerInsightRoutes` (`GET /api/v1/analytics`, `GET /api/v1/analytics/export`) wired in `app.ts`; labels via kb `factLabel` and inbox `gapQuestions`; audit `analytics.exported`; `api.analytics`/`api.analyticsCsv` in the dashboard's `lib/api.ts` (design §5.5) (AC-3, AC-4, AC-8–AC-10)
      Done when: `apps/api/test/insights.int.test.ts`: Owner view with fact labels and "Removed fact", topic questions (AC-3, AC-4); Agent without rights gets own scope and null approvals, with rights only their decisions (AC-8, AC-9); 400 `invalid_range` cases; no session → 401; CSV figures equal the view, seeded question and reason marker strings absent, audit entry payload `{ from, to, scope }` (AC-10); `Cache-Control: no-store`.

## Build session 2 (UI)

- [x] T5 — Dashboard: `lib/insights.ts` (`useInsights`, `presetRange`, `rangeFromSearch`, `durationText`, `percentText`, `approvalRate`, `editChangeText`, `bucketLabel`, `downloadInsightsCsv`) with `lib/insights.test.ts`; `pages/insights.tsx` + `pages/insights-parts.tsx` per ui-design.md; router replaces the placeholder; `lib/audit.ts` text for `analytics.exported`; CSS in `app.css` (FEAT-066 block, tokens only) (AC-11)
      Done when: `pnpm --filter @kaki/dashboard test` passes (presets, URL parsing and clamping, duration and percent texts, approval rate "—" at 0 decided); typecheck and build pass; a stubbed-API Playwright render at 1440 and 375 × 5000 (Owner, Agent, no data) shows the sections, no horizontal scroll, axe 0 violations.
- [x] T6 — E2E `e2e/tests/insights.e2e.ts`: Owner opens Insights, switches 7 days → 90 days → custom and the URL and range caption follow (AC-11); a conversation the spec creates appears in the widget trend total (AC-2); Download CSV returns a file whose header and conversation total match the page (AC-10); Agent sees the own-stats view without top questions, unanswered, conversion, feedback (AC-9); axe at 1440 and 375 × 5000 for both (wait for no `main [aria-busy="true"]`) (AC-11)
      Done when: the spec type-checks; it runs in the verify stage's GitHub CI (no local stack).
      Note: E2E inputs must not depend on the time of day (STATE.md, run 153); compare totals before/after the spec's own conversation rather than absolute counts (seeded data varies by spec order).
- [ ] T7 — Verify: full `pnpm lint`, `pnpm typecheck`, `pnpm test`; `node scripts/check-rtm.mjs FEAT-066`; `code-map.md` entries (Schema 0068, Domain analytics `insights.ts`/`approval-stats.ts`/`insights-csv.ts`, API `insights.ts`, Dashboard Insights parts); status `developer-done`

## Verification evidence

- T1 (c2c3372): `drizzle-kit generate --name insights_indexes` → `0068_insights_indexes.sql` (two indexes); contracts and db typecheck PASS.
- T2: `insights.test.ts` 4 unit PASS (inclusive SGT days, end = now on today, Monday weeks past 92 days, 366 ok / 367 and bad dates rejected); `insights.int.test.ts` trend boundaries + tenant B, weekly buckets, top questions, unanswered, conversion, response times (hand-computed median/p90), feedback, Agent own scope PASS.
- T3: `approval-stats.test.ts` (each change kind, label-keyed lines, no-change edit, unparsable) and `insights-csv.test.ts` (BOM, CRLF, header, formula prefix, marker strings absent, null sections omitted) PASS; approvals integration cases (cohort counts, mean 270 / median 210, edit changes, latest reasons, Agent's own decisions) PASS. analytics: 13 unit, 27 integration.
- T4: `apps/api/test/insights.int.test.ts` 5 PASS (labels incl. "Removed fact", newest gap question, Agent own view, five `invalid_range` cases + 401, CSV headers/figures/markers absent, `analytics.exported` payload `{ from, to, scope }`, no audit on a refused export). `pnpm lint` and `pnpm format:check` PASS; api and dashboard typecheck PASS.
- Deviation: `approvalStats` takes `range: { start, end }` (not `InsightsRange`) to avoid an import cycle with `insights.ts` (dependency-cruiser).
