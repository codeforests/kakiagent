# Acceptance report: FEAT-066 — Insights: analytics with date range and CSV; approval analytics

> Verified: 2026-12-23 · Verifier: an independent verify session that didn't write the code · PR #90
>
> - **Branch:** `feat/FEAT-066-analytics`, build head `a8b5dce` plus the verify commit (this report, RTM, STATE). `origin/main` had not moved since the design branched (ac02306), so no merge was needed.
> - **M5 autonomous run:** design decisions are in `docs/build/m5-decision-log.md`, rows 109–114. Verify took none.

## Verdict summary

**Accepted.** Tests cover every acceptance criterion from AC-1 to AC-11, and the criteria are faithful to DSH-02 (feedback clause partial: thumbs-down only until FEAT-031), APR-05 and UC-37 step 2. Unit and integration tests were re-run here against real Postgres 16 + pgvector. E2E (`insights.e2e.ts`, with axe at 1440 and 375 × 5000 for the Owner and the Agent) ran green in GitHub CI run 167.

## Audit standard

Each AC is checked against its requirement text, then against the test that claims it: the assertion must check what the criterion says, with an explicit `now`, and cross-tenant cases where data is read. Code was read for the invariants in `AGENTS.md` (tenant from the session, explicit `tenant_id` filters, audit codes only, no PII in exports).

## Audit table

| AC | Requirement | Evidence | Result |
|---|---|---|---|
| AC-1 | DSH-02 date range | `insights.test.ts` `rangeOf` (inclusive SGT days, end = now on today, 366 ok / 367, `from > to`, future `to`, non-dates rejected, Monday weeks past 92 days); `insights.int` 23:59:59 SGT counts, 00:00 next day doesn't, every bucket present; `api insights.int` five `invalid_range` cases + 401 | Pass |
| AC-2 | DSH-02 trends by channel | `insights.int` "trend by channel": one count per conversation in its SGT day and channel, totals = sum, tenant B never counted; E2E new widget conversation shows in the trend | Pass |
| AC-3 | DSH-02 top questions | `insights.int` "top questions": answer replies only, in range, a fact twice in one reply once; `api insights.int` labels via `factChips`, "Removed fact" for a deleted fact | Pass |
| AC-4 | DSH-02 unanswered topics | `insights.int` "unanswered topics": asks by reason, ungrouped, topic order, `open`, null for Agents; API adds the newest gap question | Pass |
| AC-5 | DSH-02 conversion | `insights.int` "conversion": superseded lead excluded, by channel sums to total; `lib/insights.test.ts` percent → "—" with no conversations | Pass |
| AC-6 | DSH-02 response times | `insights.int` "response times": hand-computed median/p90 for AI and staff, unanswered escalation counted apart; nulls with no data | Pass |
| AC-7 | DSH-02 visitor feedback (partial) | `insights.int` "visitor feedback": thumbs-down corrections in range and distinct conversations; UI note on thumbs up/ratings | Pass |
| AC-8 | APR-05 | `approval-stats.test.ts` each change kind, no-change edit, unparsable terms; `insights.int` "approval analytics": status counts, mean 270 / median 210, latest 5 reasons, null without approval rights, own decisions with rights; `lib/insights.test.ts` approval rate | Pass |
| AC-9 | UC-37 Agent own stats | `insights.int` "Agent own stats"; `api insights.int` Agent view (null business sections, null approvals); E2E Agent view | Pass |
| AC-10 | DSH-02 CSV export | `insights-csv.test.ts` BOM, CRLF, header, formula prefix, marker strings absent, null sections omitted; `api insights.int` CSV = view figures, no question/reason text, `analytics.exported` with `{ from, to, scope }`, no audit on a refused export; E2E CSV matches the page | Pass |
| AC-11 | SCR-APP-034 | `insights.e2e.ts` presets and custom range drive `?from&to`, axe at 1440 and 375 × 5000 for Owner and Agent; `lib/insights.test.ts` 18 helpers | Pass |

## Changed existing tests (reviewed, not weakened)

None. The test diff only adds files (`insights.test.ts`, `approval-stats.test.ts`, `insights-csv.test.ts`, two `insights.int.test.ts`, `lib/insights.test.ts`, `insights.e2e.ts`). `placeholder.tsx` was removed with no test of its own. No skips, `.only` or loosened assertions.

## Corrected tests

None.

## Independent execution

All run in this session (2026-12-23), `scripts/test-env.sh scripts/check-summary.sh`:
- `pnpm format:check`, `pnpm lint` (ESLint, dependency-cruiser, RTM), `pnpm typecheck`: PASS.
- `pnpm test`: 217 files, 2,218 tests PASS.
- `@kaki/analytics test:coverage`: 7 files, 40 tests PASS (unit + integration, thresholds met).
- `@kaki/api test:coverage`: 58 of 59 files PASS, 548 tests incl. `insights.int.test.ts`; `uploads.int.test.ts` failed only because it needs a LocalStack container (no container runtime in this session; unrelated to this feature). Full run in GitHub CI.
- dashboard `pnpm test`: 39 files, 441 tests PASS.

## Direct verification

- Both routes gate on `inbox.read`, take tenant and role from the session, and read inside `withTenant(dashboardDb, s.tenantId, …)`; every query in `insights.ts` filters and joins on `tenant_id` (ADR-005). `Cache-Control: no-store`.
- The only write is `analytics.exported`, payload of `auditCode` values only (ADR-014). The CSV writes figures and fact labels only; visitor question text is added to the screen view after the metrics and never passed to `insightsCsv` fields (D8).
- Migration 0068 adds two indexes only (`approvals`, `messages` on `(tenant_id, created_at)`); no new table, so no RLS, purge, DSR, retention or export registry change is due.

## Findings

- F1 (known gap, design §8): DSH-02's feedback clause is thumbs-down only until FEAT-031 (AGT-15) adds thumbs up and ratings.
- F2 (design, D1): plan §4's metrics rollups are not built; live queries capped at 366 days. Revisit if a pilot tenant's 12-month range is slow.
- Ken to review D1, D5, D8 (decision-log rows 109–114).

## RTM

Test ref appended to:
- DSH-02 (partial: visitor feedback thumbs-down only until FEAT-031);
- APR-05 (complete).

`node scripts/check-rtm.mjs FEAT-066 --stage verify`: `RTM check passed (FEAT-066).`

## CI

- **Run 167** at `a8b5dce` (code head), 2026-12-23: **all green on attempt 1**: format, lint, boundaries, typecheck, unit and contrast, integration and coverage, build and widget budget, AI eval (fast), Terraform, dependency scan, workflow lint, and E2E in Chromium, Firefox and WebKit (incl. `insights.e2e.ts`, axe at 1440 and 375 × 5000). Later commits are docs only.
