# Acceptance report: FEAT-072 — Security incident register and tenant notifications

> Verified: 2026-12-24 · Verifier: an independent verify session that didn't write the code · PR #92
>
> - **Branch:** `feat/FEAT-072-security-incidents`, build head `ff54004` plus the verify commit (one added test, this report, RTM, STATE, handoff). `origin/main` had not moved since the design branched (`f82151f`), so no merge was needed.
> - **M5 autonomous run:** design decisions are in `docs/build/m5-decision-log.md`, rows 123–127. Verify took none.

## Verdict summary

**Accepted** (local; GitHub CI result in § CI). All thirteen acceptance criteria are met by tests re-run fresh here (AC-1 to AC-10, AC-13) or by the E2E spec that CI runs (AC-11, AC-12, and AC-13's live half). GOV-10 stays partial by design (D7): the runbook's tabletop test before pilot go-live is Ken's, and live SES delivery and alarm wiring wait for MD. Three AC clauses were named by the build's tests but not asserted; one verifier test now asserts them (§ Corrected tests) and passes against the unchanged production code.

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

GOV-10 Test ref appended (`acceptance-report.md (partial: runbook tabletop test before pilot go-live, D7; live SES delivery and alarm wiring at MD)`); Design and Plan refs were already present.

```
$ node scripts/check-rtm.mjs FEAT-072 --stage verify
RTM check passed (FEAT-072).
```

## CI

PENDING
