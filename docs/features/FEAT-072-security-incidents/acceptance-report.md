# Acceptance report: FEAT-072 — Security incident register and tenant notifications

> Verified: 2026-12-24 · Verifier: an independent verify session that didn't write the code · PR #92
>
> - **Branch:** `feat/FEAT-072-security-incidents`, build head `ff54004` plus the verify commit (one added test, this report, RTM, STATE, handoff). `origin/main` had not moved since the design branched (`f82151f`), so no merge was needed.
> - **M5 autonomous run:** design decisions are in `docs/build/m5-decision-log.md`, rows 123–127. Verify took none.

## Verdict summary

**Accepted (re-verified after rework R1, 2026-12-24).** All 13 ACs met. R1 replaced the four `requestAnimationFrame` focus calls in `apps/operator/src/pages/incident.tsx` with `useFocusAfterCommit()` (focus from an effect after the commit that mounts the target, retried until the target exists); reviewed here, no spec or test changed. CI run 174 at `7171f31`: `incidents.e2e.ts` (AC-11, AC-12, AC-13) green in Chromium, Firefox and WebKit; its only failures were three older tests that failed on any Singapore public holiday, made date-safe here (test code only). CI run 175 at `bd621d0`: all green on 25 Dec.

History: the first verify found AC-12's focus return racing in Firefox (CI run 173, `incidents.e2e.ts:180`, rAF before React's commit) and sent it back as R1.

Everything else passed: AC-1 to AC-10 and AC-13 by tests re-run here and in CI; AC-11 and the rest of AC-12 in run 173 Chromium and WebKit (`incidents.e2e.ts` green in both). Three AC clauses the build named but did not assert now have a verifier test (§ Corrected tests); the E2E mail wait was too short for the 60 s sweep (test-only fix, § Corrected tests). GOV-10 stays partial by design (D7).

## Audit standard

Each criterion in `technical-design.md` §6 was read against the test that claims it, checking that the assertion says what the criterion says (status codes, error codes, exact recipients, codes-only audit payloads, explicit `now`). Tests were re-run from the repo state, not taken from `tasks.md` evidence.

## Audit table

| AC | Requirement | Test (file) | Result |
|---|---|---|---|
| AC-1 record, ref, mask, 400/401 | GOV-10, UC-38 s1 | `apps/api/test/incidents.int.test.ts` "recording (AC-1)" | Pass |
| AC-2 version, stale, forward only, closed, period | GOV-10, UC-38 s2 | same file, "assessing (AC-2)" | Pass |
| AC-3 tenants possible/affected, confirm once, 404, `notice_sent` | GOV-10, UC-38 s2 | same file, "tenants and closing" + "notices" (`notice_sent`) + verifier test (404 status) | Pass |
| AC-4 notice facts, own count only, missing, no other tenant | GOV-10 | `packages/governance/src/incidents/notice.test.ts` (3) + api preview test | Pass |
| AC-5 step-up 403, 202 frozen body, `notice_pending`, `no_initial`, possible → 409 | GOV-10, D4 | api "queues with step-up only…" + verifier test (possible → 409 `not_affected`) | Pass |
| AC-6 send to active Owner/Admins only, once; retry, fail at 24 h, one alert; codes-only chain entry | GOV-10 | `packages/governance/test/incident-send.int.test.ts` (3 cases) | Pass |
| AC-7 12 h alert once, not at 11:59, not after send; overdue, `nextDueAt` | GOV-10, NFR-20 | same file "sweepIncidentDue (AC-7)" + api list test | Pass |
| AC-8 close rules, valid close sets outcome, `closed_at`, note, event | GOV-10, UC-38 s4 | api "tenants and closing", "lists closed…" + verifier test (valid breach close, `closed_at`) | Pass |
| AC-9 tenant zones can't read; append-only; ref immutable | ADR-005, ADR-014 | `packages/db/test/rls.int.test.ts` "security incidents" (3) | Pass |
| AC-10 runbook, alarm description URL, alert emails carry it | GOV-10 | `docs/operations/incident-runbook.md`; `profiles.tftest.hcl` (CI `terraform` job); `abuse/email.test.ts` | Pass (terraform in CI) |
| AC-11 Incidents list, states, axe 1440 and 375 × 5000 | SCR-OPS-007 | `e2e/tests/incidents.e2e.ts`; `apps/operator/src/lib/incidents.test.ts` | CI |
| AC-12 detail, step-up dialog focus on Cancel, notices, timeline, close, axe | SCR-OPS-007 | `e2e/tests/incidents.e2e.ts` | CI |
| AC-13 tenant audit text for `incident.notified` | GOV-10 | `apps/dashboard/src/lib/audit.test.ts`; E2E bakery Owner check | Pass (E2E in CI) |

## Changed existing tests (reviewed, not weakened)

- `packages/db/test/rls.int.test.ts`: `users` forced-RLS role list gains `kaki_incidents` (the NOLOGIN owner of `incident_notice_recipients()`), matching the migration's policy; a new block for the four tables.
- `packages/contracts/src/abuse.test.ts`, `support-access.test.ts`: widened for the two new operator alert kinds and audit actions; no assertion removed.
- No test was skipped, deleted or loosened.

## Corrected tests

- Added `verifier additions (AC-3, AC-5, AC-8)` to `apps/api/test/incidents.int.test.ts`: an unknown tenant answers **404** (the build checked only the error code); a notice to a `possible` tenant answers 409 `not_affected` and writes no row (the build tested only the preview); a valid `breach` close after a sent initial notice returns 200 with outcome, note, `closed_at` and a `closed` event (the build tested only the refusals and a `not_breach` close).

- `e2e/tests/support.ts` `emailWithSubject` takes an optional `tries` (default 60 × 500 ms, unchanged for other callers); `incidents.e2e.ts` passes 180 (90 s), since the scheduler sends on a 60 s sweep (CI run 172: Chromium and WebKit failed waiting ~30 s; Firefox passed).

- **Holiday-safe dates (re-verify, 2026-12-24, coordinator's call):** three older tests failed on 25 Dec (an SG public holiday) in run 174, test code only changed:
  - agent `language-hours.int` "a closure today": a closure on a holiday reads as the holiday (`hours.ts`, by design), so the turn now runs with the existing `clock` dep on today, or the next ordinary day when today is a holiday; same assertions.
  - api `escalation.int` "in hours" ×2: the always-open bakery is also open on public holidays (`open_on_public_holidays = true`), so the hours alone decide; same assertions.
  - E2E `business-profile.e2e.ts:88`: the closure goes on today, or the next ordinary day on a holiday (a closure on a holiday is listed under that holiday), with the bakery closed on public holidays, so the widget is still closed today; same assertions. On ordinary days the test is unchanged.
  - Proven here on 25 Dec SGT: api `escalation.int` 2 failed / 8 passed before, 10/10 after; agent `language-hours.int` 11/12 before, 12/12 after.

## Independent execution

Run here 2026-12-24 (no Docker; Postgres + pgvector through `scripts/test-env.sh`):

- Feature suites: api `incidents.int` 9/9 (with the verifier test), governance `incident-send.int` 4/4, db `rls.int` 297/297, contracts 153, governance unit 126, operator 64, dashboard audit 19, scheduler-worker 40, identity 48.
- Full checks: `pnpm format:check` PASS, `pnpm lint` PASS (incl. dependency-cruiser and check-rtm), `pnpm typecheck` PASS, `pnpm test` PASS (227 files, 2,268 tests).
- Coverage: tenancy PASS (94), db PASS (310). governance (222 passed) and api (564 passed) failed only on the container-only suites `anchors.int`, `tenant-purge.int` and `uploads.int` ("Could not find a working container runtime strategy": they need an S3 container); CI runs them.

## Direct verification

- Migration `0070`: the four tables are platform tables with no tenant-zone grant; `app_operator` has INSERT/SELECT and column-limited UPDATE (no `ref`, no UPDATE on notices or events); all six `SECURITY DEFINER` functions set `search_path`, are owned by NOLOGIN roles and are `REVOKE`d from PUBLIC.
- `sendIncidentNotices`: recipients read at send time through `incident_notice_recipients()`, only the count stored; the tenant chain entry `incident.notified` carries `auditCode` values only (ADR-014, ADR-015); explicit `now` throughout.
- Side effect path is the scheduler sweep over rows written in the operator's transaction (design §9, same pattern as FEAT-071's alert email).

## Findings

- (Observation, no rework) A notice counts as sent when at least one recipient accepted it; a recipient whose send failed while another succeeded is not retried. Fine for "notify the organisation", worth a follow-up if Ken wants per-recipient retries.
- (Observation) A crash between the email send and `incident_notice_result` would resend on the next sweep (at-least-once), acceptable for a notice.

## RTM

(Appended at local acceptance; kept through R1 since the requirement scope is unchanged.) GOV-10 Test ref appended (`acceptance-report.md (partial: runbook tabletop test before pilot go-live, D7; live SES delivery and alarm wiring at MD)`); Design and Plan refs were already present.

```
$ node scripts/check-rtm.mjs FEAT-072 --stage verify
RTM check passed (FEAT-072).
```

## CI

- **Run 172** at `448905b`: all jobs green except E2E Chromium and WebKit, both `incidents.e2e.ts:219` "no email … reached owner@kaki-bakery.test" (the ~30 s mail wait, test fixed in `2379951`). Firefox E2E green (123 + incidents), integration and coverage (incl. the S3 suites), terraform test, build, scanning: green.
- **Run 173** at `2379951`: Chromium E2E green. Firefox: `incidents.e2e.ts:180` focus not returned to Edit assessment after save (**R1**). WebKit: `retention.e2e.ts:125` (FEAT-059, untouched by this PR; passed in run 172 WebKit) did not show "Retention saved" after `confirmByEmail`; re-run once with the R1 head before calling it this PR's.
- **Run 174** at `7171f31` (R1 head), 2026-12-24 16:14 UTC (00:14 SGT on 25 Dec, Christmas): `incidents.e2e.ts` green in all three browsers (R1 confirmed); `retention.e2e.ts` green in WebKit (run 173's failure didn't repeat). Lint, typecheck, unit, build/size, eval, terraform, scanning green. Failed only: `business-profile.e2e.ts:88` "closure for today" (all three browsers), agent `language-hours.int` "a closure today" and `escalation.int` "in hours" ×2. All three set or need an ordinary open day "today"; on an SG public holiday the closure is refused and the bakery is closed. The known holiday item in pending actions (FEAT-009 tests, due before 25 Dec). Not this PR's: none of these files or the code under them is in the diff. Fixed in this PR instead (§ Corrected tests, holiday-safe dates).
- **Run 175** at `bd621d0` (holiday-safe test dates), 2026-12-24 16:41 UTC (25 Dec SGT, still a public holiday): **all jobs green, attempt 1** (lint/typecheck, unit, integration + coverage, E2E Chromium/Firefox/WebKit, build/size, eval, terraform, scanning). Later commits are docs only.
