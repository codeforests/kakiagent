# Acceptance report: FEAT-065 — Home dashboard: KPIs, "Needs you", KB health

> Verified: 2026-12-23 · Verifier: an independent verify session that didn't write the code · PR #89
>
> - **Branch:** `feat/FEAT-065-home-dashboard`, build head `7c16057` plus the verify commits (corrected E2E `14f4a68`, this report, RTM and STATE). `origin/main` had not moved since the design branched (738e4cb), so no merge was needed.
> - **M5 autonomous run:** design decisions are in `docs/build/m5-decision-log.md`, rows 102–107. Verify took none.

## Verdict summary

**Accepted.** Tests cover every acceptance criterion from AC-1 to AC-10, and the criteria are faithful to DSH-01 (with SRS §1.4's AI-resolved definition), DSH-08's Home part, KB-17's and KB-18's Home counts, and UC-37 steps 1 and 4. Unit and integration tests were re-run here against real Postgres 16 + pgvector. E2E (`home.e2e.ts`, with axe at 1440 and 375 × 5000 for the Owner and the Agent) ran green in GitHub CI run 166 after one test correction (see Corrected tests).

## Audit standard

- `technical-design.md` §6 (AC-1..AC-10) and D1–D10; `ui-design.md` (SCR-APP-013 states: business, Agent, new tenant, loading, error).
- SRS DSH-01 ("conversations, AI resolution rate (§1.4), escalations, leads (after-hours leads highlighted), pending approvals, KB health. Data is at most 5 minutes old."), DSH-08, KB-17 and KB-18 acceptance clauses; §1.4 AI-resolved conversation; UC-37 actors (Agents: own stats).
- `AGENTS.md` invariants: reads inside `withTenant` on the dashboard zone with the tenant from the session, explicit `tenant_id` filters (ADR-005); no new table (D2: indexes only, so no RLS/registry entries); module boundaries (analytics gains `@kaki/tenancy` and `@kaki/contracts`, dependency-cruiser clean); no new third-party dependency.

## Audit table

| AC | Requirement | Evidence | Result |
|---|---|---|---|
| AC-1 | DSH-01 conversations, escalations | `analytics metrics.int` "KPI windows": rows at exactly now − 7d count in the current window, at now − 14d in the previous, older and future rows ignored, tenant B counted apart; `metrics.test.ts` `windowsOf` | Pass |
| AC-2 | DSH-01 AI resolution, §1.4 | `metrics.int` "AI resolution": escalated, staff message, takeover audit entry (`conversation.state_changed` to human), approval pending at close, `thumbs_down` correction each not resolved; untouched and decided-before-close resolved (2 of 7; previous 1 of 1); open and other-tenant ignored; closed = 0 case; `home.test.ts` `rateOf` null → "—" | Pass |
| AC-3 | DSH-01 leads, after-hours | `metrics.int` "leads": superseded excluded, `afterHours` null without hours; 03:00 SGT lead counted after-hours, 12:00 not | Pass |
| AC-4 | DSH-01 pending approvals, one count | `api home.int` Owner: `pendingApprovals.value` equals `GET /approvals?view=pending` `pendingCount` (2), overdue 1; Agent with rights gets it, without rights null; `metrics.int` decided and other tenant excluded | Pass |
| AC-5 | KB-17, KB-18 counts | `api home.int` Owner `kbHealth` equals `GET /kb/review/summary`'s four counts (open corrections 1); Admin has it; Agent null (route calls kb `reviewSummary`, the same function) | Pass |
| AC-6 | UC-37 Agent own stats | `metrics.int` "Agent own scope" (replied-in conversations once each, assigned escalations only, nulls, Needs you = mine or nobody, `mine` flag); `api home.int` Agent view; `home.e2e.ts` Agent test | Pass (E2E in CI) |
| AC-7 | Needs you | `metrics.int` "Needs you": 7 escalations → 5 shown, urgent first then oldest, totals 7; 6 approvals → 5 by earliest SLA, urgency = SLA ≤ 30 min (build deviation, see Findings), totals 6; resolved/decided absent | Pass |
| AC-8 | DSH-08 Home meter | `home.e2e.ts` Owner: four meters' `aria-valuetext` equal `GET /plan` usage, "See plan and usage" → `/settings/plan`; Agent sees no usage card | Pass (CI) |
| AC-9 | DSH-01 ≤ 5 min old | `lib/home.ts` `refetchInterval: 60_000`; `['home']` invalidated on conversation, approval and reconnect socket events (`useInboxSocket` is mounted by the app shell); `home.e2e.ts` escalation from the widget raises the tile within 30 s without navigation; "Updated hh:mm" shown | Pass (CI) |
| AC-10 | SCR-APP-013 | `home.e2e.ts` tile links (`/inbox?view=escalated`, `?view=closed`, `/leads`, `/approvals`, `/review/conflicts`), axe 1440 and 375 × 5000 for Owner and Agent, no horizontal scroll; `home.test.ts` `kpiLinks`, `deltaOf`, `reviewRows`, `updatedText` | Pass (CI) |

## Changed existing tests (reviewed, not weakened)

None. The feature's test diff only adds files: `metrics.test.ts`, `metrics.int.test.ts`, `home.int.test.ts`, `lib/home.test.ts`, `e2e/tests/home.e2e.ts`. No skips, `.only` or loosened assertions.

## Corrected tests

- `14f4a68` `home.e2e.ts` AC-8: the spec looked for a `role=meter` named Channels, but the dev tenant's Growth plan has no channel limit, and `Meter` renders an unlimited figure as "N · Unlimited" text with no track (FEAT-067 design). The test now checks that text when `GET /plan`'s limit is null, and the full "N of M" value text otherwise (stricter than before). The product behaviour is correct, so this is a test fix, not rework.

## Independent execution

All run in this session (2026-12-23), `scripts/test-env.sh scripts/check-summary.sh`:
- `pnpm format:check`, `pnpm lint` (ESLint, dependency-cruiser, RTM), `pnpm typecheck`: PASS.
- `pnpm test`: 236 files, 2,622 tests PASS.
- `@kaki/db test:integration` 305 PASS (0067 applies; RLS suite unchanged); `@kaki/analytics test:coverage` 18 PASS; `@kaki/api` `home.int.test.ts` 6 PASS; dashboard `lib/home.test.ts` 12 PASS.
- Full `@kaki/api` integration and coverage, and E2E: GitHub CI.

## Direct verification

- `GET /api/v1/home` reads inside `withTenant(dashboardDb, s.tenantId, …)` with the tenant and role from the session; every metrics query filters `tenant_id` explicitly and joins on `tenant_id` (ADR-005). `Cache-Control: no-store`.
- Migration 0067 adds three indexes only (`conversations (tenant_id, closed_at)` partial, `escalations (tenant_id, created_at)`, `leads (tenant_id, created_at)`); no table, so no RLS, purge, DSR, retention or export registry change is due.
- Agents: route gates on `inbox.read`; KB health only with `kb.manage`; approvals only with `canApprove` (D3).

## Findings

- F1 (accepted deviation, build): approval urgency in "Needs you" is SLA within 30 minutes or past, the Approvals queue's rule, because the design's `urgent_at` timer is null when an approval is urgent from creation. Consistent with the queue, so accepted.
- F2 (known gap, design §8): the thumbs-down clause of §1.4 has no producer until AGT-15; the metric already reads `thumbs_down` corrections.
- F3 (UI copy): approval kind label reuses the Approvals queue's "Promise" for commitments, not ui-design's "Commitment" (handoff); kept for one consistent label.
- Ken to review D1, D3, D6 (pending actions).

## RTM

Test ref appended to:
- DSH-01 (complete);
- DSH-08 (complete with FEAT-067: Home meter);
- KB-17 (partial: overdue count in Home KB health);
- KB-18 (partial: open-items count on Home).

`node scripts/check-rtm.mjs FEAT-065 --stage verify`: `RTM check passed (FEAT-065).`

## CI

- **Run 165** at `7c16057`: every job green except E2E: `home.e2e.ts:37` (AC-8) failed in Chromium and WebKit on the unlimited Channels meter (above); Firefox hit the job time limit after the same failure. The other two `home.e2e.ts` tests (AC-9 live escalation, AC-6 Agent view with axe) passed.
- **Run 166** at `14f4a68` (code head), 2026-12-23: **all green on attempt 1**: format, lint, typecheck, unit and contrast, integration and coverage, build and widget budget, AI eval (fast), Terraform, dependency scan, workflow lint, and E2E in Chromium, Firefox and WebKit.
