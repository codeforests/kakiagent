# Acceptance report: FEAT-067 — Plan stubs, limits, trial, downgrade preview, usage meter

> Verified: 2026-12-23 · Verifier: an independent verify session that didn't write the code · PR #88
>
> - **Branch:** `feat/FEAT-067-plans-limits-usage`, build head `fbc5bd4` plus the verify commits (acceptance tests `3a6c71c`, this report, RTM and STATE). `origin/main` had not moved since the design branched (598492d), so no merge was needed.
> - **M5 autonomous run:** design decisions are in `docs/build/m5-decision-log.md`, rows 92–99. Verify took one: row 100, security overrides for `ws` and `domutils` to clear CI's dependency scan.

## Verdict summary

**Accepted.** Tests cover every acceptance criterion from AC-1 to AC-11, and the criteria are faithful to DSH-04, DSH-07, DSH-08, UC-34 3a and UC-37 4 (SRS D2, D6, D10). Unit and integration tests were re-run here against real Postgres 16 + pgvector, and the S3 suites against a moto S3 endpoint with Object Lock. E2E (`plan-usage.e2e.ts`, with axe at 1440 and 375 × 5000) runs in GitHub CI (see CI).

The audit found two criteria clauses with no test, both now covered by tests added in `3a6c71c` (the one artifact class verify may change); both passed first time, so neither is a code defect:
- AC-5's "`Me.tenant.plan` carries both" was tested only for an assigned plan. New test: a 13-day-old tenant reads `trial` with `trialEndsAt` one day out through `/me` and `GET /plan`; at 15 days `trial_ended` with Growth limits.
- AC-2's "seats are not limited (an invitation still works)" had no test. New test: a Starter tenant at its file and channel limits (upload ticket 409) still invites an Admin and an Agent (201).

## Audit standard

- `technical-design.md` §6 (AC-1..AC-11) and D1–D12; `ui-design.md` (SCR-APP-046, banner 2, prompts and Paused chips, SCR-OPS-003).
- SRS DSH-04, DSH-07, DSH-08 verbatim, D2 tiers, D6 fair use, D10 trial; UC-34 3a, UC-37 4.
- `AGENTS.md` invariants: forced RLS and a policy on every new tenant table; cross-tenant work only in NOLOGIN-owned SECURITY DEFINER functions with pinned `search_path` (ADR-005); facts reach visitors only through `visitor_facts` (ADR-010); chain entries codes and counts only (ADR-014); side effects through the outbox (ADR-012); no new dependency, five runtime roles.

## Audit table

| AC | Requirement | Evidence | Result |
|---|---|---|---|
| AC-1 | DSH-04, D2 | `tenancy/src/admin/plans.test.ts` (D2 numbers and features; mirrors `plan_limit()` in 0066 and contracts `PLAN_CATALOGUE`); `rls.int` "plan_limit() holds the SRS D2 and D6 numbers"; `limits.int` "a trial (and an ended trial) has Growth limits and features" | Pass |
| AC-2 | DSH-04 enforcement | `limits.int` (51st file 409 shape; pages left 40 of 100, none left refused; one non-widget channel live, widget always, paused never); `api uploads.int`, `chats.int`, `spreadsheets.int` (file limit across kinds); `plan.int` 51st ticket 409; **added** seats test; `limits.int` "no conversations gate" | Pass |
| AC-3 | DSH-08 figures match | `rls.int` "plan_usage_of counts what enforcement counts" (paused excluded, in-flight crawl reserved, SGT month boundary, other tenant gets nothing, operator zone equal); `plan.int` usage vs 409s; Agent 403, Admin `canChoose: false` | Pass |
| AC-4 | DSH-08 alerts | `rls.int` "plan_usage_sweep alerts once per level, re-arms stock rows and skips deleting tenants"; `scheduler plan-timers.test.ts` | Pass |
| AC-5 | DSH-07, D10 | `plans.test.ts` planState 13/14/15 days; **added** `/me` and `GET /plan` trial test | Pass |
| AC-6 | DSH-07, UC-34 3a | `downgrade.int` "scheduling" (7 days, Owner alerted, chain + operator audit, fitting applies at once); `operator.int` preview, schedule, cancel with step-up; `rls.int` default selection | Pass |
| AC-7 | DSH-07 chosen by the Owner | `downgrade.int` (save 200, `over_limit` 422, stale 409, unknown refused, apply); `plan.int` Admin 403; `limits.int` pending holds additions to lower limits | Pass |
| AC-8 | DSH-07 nothing deleted | `rls.int` apply (source and channel counts equal, exact paused set, plan set, refuses twice and cross-tenant); `downgrade.int` (sources, facts, channels counted before and after; facts leave `visitor_facts`; scheduler default apply once); `rls.int` paused facts leave `visitor_facts`/`visitor_chunks` | Pass |
| AC-9 | resume | `downgrade.int` resume (needs room 409, source visible again, channel can go live); `plan.int` end-to-end resume and chain events | Pass |
| AC-10 | ADR-005, ADR-014 | `TENANT_SCOPED_TABLES` + `rls.int`; DSR/retention/export catalogue tests (in `pnpm test`); governance `tenant-purge.int` (run here on moto); `plan.int` chain has no `@` or file names and verifies | Pass |
| AC-11 | SCR-APP-046, banner 2, SCR-OPS-003, NFR-09 | `e2e/tests/plan-usage.e2e.ts` with axe at 1440 and 375 × 5000 (GitHub CI); `dashboard lib/plan.test.ts`, audit text tests | Pass (CI) |

Criteria vs sources: DSH-04's "plan features" are declared and readable (`planFeature`) but enforced only when FEAT-030 (proactive greetings) and FEAT-053 (webhooks) exist (D10), so DSH-04 is recorded partial. DSH-08's Home meter (SCR-APP-013) is FEAT-065's (D12), so DSH-08 is partial. DSH-07 is complete.

## Changed existing tests (reviewed, not weakened)

- `api uploads.int`, `chats.int`, `spreadsheets.int`, `kb files/sources/sheets/chats/ingest/conflicts.int`: `FILE_LIMIT`/`FileLimitError`/`file_limit_reached` replaced by the plan's limit and `PlanLimitError`/`plan_limit` (D11); same refusals still asserted. Retry calls gained a plan argument (`plan-fixture.ts`).
- `operator.int`: plan-change response is now `{ detail, … }`; the same fields are asserted inside `detail`.
- `tenancy admin.int`, `plans.test.ts`: extended, nothing removed.

## Corrected tests

- `3a6c71c` `apps/api/test/plan.int.test.ts`: added "trial and seats" (AC-2, AC-5), described above. No existing test was changed.

## Independent execution

All run in this session (2026-12-23), `scripts/test-env.sh scripts/check-summary.sh`:
- `pnpm format:check`, `pnpm lint` (ESLint, dependency-cruiser, RTM), `pnpm typecheck`: PASS.
- `pnpm test`: 211 files, 2,175 tests PASS.
- `@kaki/tenancy test:coverage` 94 tests PASS; `@kaki/kb test:coverage` 379 PASS; `@kaki/db test:integration` 305 PASS; `@kaki/channels` 74 PASS; `@kaki/identity` 102 PASS; `@kaki/scheduler-worker test` 35 PASS; `@kaki/governance test:integration` 95 PASS (with `KAKI_TEST_S3_ENDPOINT` on moto: `anchors.int`, `tenant-purge.int`).
- `@kaki/api test:coverage`: 537 passed, only the S3 presigner block failed without S3; re-run with moto: `uploads.int` 48 PASS; `plan.int` 5 PASS (with the added tests).
- Not runnable here (Testcontainers or the fixture site): `@kaki/platform` `rate-limit.int` (Valkey), `ingest-worker` integration (`files.int`, `chromium.int`). Covered by GitHub CI.

## Direct verification

- 0066 re-creates `visitor_facts` with every earlier condition (approved, valid window, GST unknown rule; diffed against 0011) plus the paused-source filter (ADR-010).
- `plan_downgrades` and `plan_usage_alerts` have FORCE RLS and `tenant_isolation`; six SECURITY DEFINER functions all pin `search_path`; owners `kaki_plan_usage`, `kaki_plan_apply`, `kaki_plan_timer` are NOLOGIN; the `plan_timer_read USING (true)` policies apply only to the NOLOGIN timer role (ADR-005).
- Paused channels: the 0066 check keeps a paused channel offline and never the widget (`rls.int`).

## Findings

- F1 (fixed by test, no code change): AC-2 seats and AC-5 `/me` trial clauses had no test.
- F2 (cosmetic, design stage): DSH-07 and DSH-08 RTM Design ref lists `FEAT-067 ui-design.md` twice. Left as is (append-only column).
- F3 (outside this feature, fixed on the branch): CI dependency scan and an aged `approvals.int` date (CI section).
- Follow-ups from the design stand: FEAT-030/FEAT-053 must call `planFeature`; FEAT-065 renders the Home meter from `GET /plan`; Ken to review D1, D2, D4 (pending actions).

## RTM

Test ref appended to:
- DSH-07 (complete);
- DSH-04 (partial: channels, KB pages and files with the upgrade prompt; plan features enforced by FEAT-030 and FEAT-053);
- DSH-08 (partial: Plan and usage meters and Owner alerts; Home meter with FEAT-065).

`node scripts/check-rtm.mjs FEAT-067 --stage verify`: `RTM check passed (FEAT-067).`

## CI

- **Run 163** at `a875313`: Chromium and WebKit E2E (incl. `plan-usage.e2e.ts` with axe) green. Two jobs red on things outside this feature that fail on main too:
  - Dependency scan: new high advisories in `ws` < 8.23.0 and `domutils` <= 4.0.2 (transitive). Fixed in `60fe706` with pnpm overrides (`ws` 8.23.0, `domutils` 4.1.2; decision row 100). `ws` 8.23.4 was tried first and failed the realtime `/ws` tests with 400.
  - Integration: `approvals.int` "lists pending ones…" asserted decided approvals exist, but its fixed November dates fell out of the 30-day decided window on 2026-12-04. Fixed in `027efe7` by passing the test's `now` (lesson: fixed test dates expire).
- **Run 164** at `027efe7` (code head), 2026-12-23: **all green on attempt 1**: format, lint, typecheck, unit and contrast, integration and coverage, build and widget budget, AI eval (fast), Terraform, dependency scan, workflow lint, and E2E in Chromium, Firefox and WebKit (`plan-usage.e2e.ts`, `operator-console.e2e.ts`, `files.e2e.ts` included).
