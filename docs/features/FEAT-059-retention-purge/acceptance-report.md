# Acceptance report: FEAT-059 — Retention settings and purge job

> Verifier: independent verify session (M5 autonomous run), 2026-11-30 · Branch `feat/FEAT-059-retention-purge` · PR #80

## Verdict summary

**Accepted.** Tests cover all eleven acceptance criteria and assert what each one says. AC-4's last clause (a surviving lead superseded by a purged one becomes unsuperseded) had no test, so this stage added one. It passes, and the purge needed no change. Every FEAT-059 suite passes on a fresh run, and so do the full local checks. GitHub CI run 150 passed all 11 jobs on the build head, including the retention E2E in Chromium, Firefox and WebKit, and run 151 ran on the final code head (see CI). Nothing blocks the merge; the follow-ups are under Findings.

## Audit standard

Each AC was checked against its tests: the assertion has to state the criterion, not just exercise the code. Where a test was indirect, the code was read directly: `0061_retention.sql` (its functions, grants, policies and delete order), `retention/purge.ts`, `retention/objects.ts`, the API routes, the scheduler tick and the agent-worker branch. The test diff was reviewed for weakened or deleted tests, and the change was checked against the `AGENTS.md` invariants.

## Audit table

| AC | Requirement | Tests | Result |
|---|---|---|---|
| AC-1 | GOV-06 tenant-configurable | api `retention.int` (Owner and Admin read defaults at version 0; Agent 403 on GET, preview and PUT; 400 `invalid_period`; 409 stale; tenant B still sees its defaults and has no row); governance `retention-settings.int` (save → version 1, stale → `RetentionStale`, audit payload months only); `db/rls.int` "retention settings (FEAT-059)" (tenant B can't read, update or insert A's row; the dashboard can't write the run columns; the months check); contracts `retention.test` (list only, 25 refused) | Pass |
| AC-2 | D6 | api: shortening 403 `reauth_required` with a stale re-auth, then 200; lengthening 200 without re-auth; preview counts under proposed periods and 0 for tenant B; governance: preview with a live request's person held; unit `wouldShorten` | Pass |
| AC-3 | GOV-06 conversations and attachments; UC-35 1–2 | `retention-purge.int`: `seedSubject` data aged 25 months; after 03:00 SGT every `conversation`/`lead`/`contact` store of `RETENTION_STORES` has zero rows for the subject (`rowsLeft`), plus owners, email rows, deliveries and corrections by conversation; the attachment key is in one `retention_objects` outbox row; another contact's recent chat and tenant B's (10-year) copy stay; `removeRetentionObjects` deletes keys and audits the count | Pass |
| AC-4 | GOV-06 leads | `retention-purge.int`: aged lead deleted; a 25-month-old lead whose contact chatted 7 days ago kept; **added by verify:** in a merge cluster (the `contact_merge()` shape), the merged contact's lead superseded by the survivor's aged lead is unsuperseded when that lead is purged, and the cluster is kept | Pass |
| AC-5 | D3 | `retention-purge.int`: both contacts of the merged cluster deleted with identities, consents, Telegram chat, handoff links, merges and `audit_pii` (zero rows); contacts with a surviving conversation or lead kept | Pass |
| AC-6 | D4 | `retention-purge.int`: with an open request matching the subject's phone, only the anonymous chat goes; after the request closes the next run deletes the subject's three chats, lead and two contacts | Pass |
| AC-7 | GOV-06 audit; UC-35 3; GOV-01 | `retention-purge.int`: `retention.purged` per deleting batch with exactly the five counts as payload, in the batch transaction (code read); `verifyChain` ok for both tenants after each run; the audit entry count only grows | Pass |
| AC-8 | ADR-012 | `retention-purge.int`: nothing before 03:00 SGT; a second run the same day claims nothing and appends nothing; `batch: 1, maxBatches: 1` leaves `run_complete = false` and the next tick finishes with day totals summed; `rls.int` `retention_claim_due()` cases. Concurrent batches serialise on `pg_advisory_xact_lock(hashtext('retention:' || t))` at the top of `retention_purge_batch()`: verified by reading, not by a test | Pass |
| AC-9 | registry | `retention/stores.test.ts`: every `TENANT_SCOPED_TABLES` entry classified; no unknown table; a DSR-erased table kept only for a D9 reason | Pass |
| AC-10 | D10 | api `retention.int` "the hosted notice states the periods in force" (changes after a save); `notice-template.test.ts` sentence and `periodText` 6…120; E2E reads `/privacy/wk_dev_bakery` | Pass |
| AC-11 | SCR-APP-047 (p); NFR-09 | `e2e/tests/retention.e2e.ts` (defaults, lengthen saves directly, shorten → confirm with counts → re-auth, notice periods, audit row, axe at 1440 and 375 × 5000; Agent no access): passed in CI run 150 on all three browsers; dashboard `lib/retention.test.ts` (labels, last/next run texts, `isShorter`, confirm text, save failures) | Pass |

## Changed existing tests (reviewed, not weakened)

The diff adds 10 test files and otherwise only adds to existing ones. `rls.int.test.ts` gains the "retention settings (FEAT-059)" block. `notice-template.test.ts` gains two cases and an import. `governance/test/dsr-seed.ts` (`seedSubject`) can now seed twice per tenant: it reuses the tenant's marketing wording and makes the upload key unique. FEAT-061's suites that use it pass unchanged.

## Corrected tests

None corrected. One test added (AC-4, above). Its first version put both leads on one contact, which `leads_one_open_uq` forbids and `contact_merge()` never produces. It was rewritten to the merge-cluster shape before it was counted.

## Independent execution

Fresh `pnpm install`, then `scripts/test-env.sh scripts/check-summary.sh …` at `12c4849`:

- `pnpm format:check`, `pnpm lint` (ESLint, dependency-cruiser, check-rtm), `pnpm typecheck`: PASS. `pnpm test`: PASS, 182 files, 2011 tests.
- Coverage (unit + integration): `@kaki/db` 250: PASS. `@kaki/governance`: 179 passed. The only failures were `anchors.int` (needs a LocalStack container) and the first version of the added test. `@kaki/api`: 51 of 52 files passed; the failing file, `uploads.int`, needs LocalStack. This session has no Docker. All of these pass in CI's integration and coverage job (runs 150 and 151). `scheduler-worker`, `agent-worker`, `dashboard` and `contracts` have no `test:coverage` script; their unit tests ran in `pnpm test`.
- FEAT-059 suites by name: governance `retention-purge.int` 7 (with the added test, at `2337983`), `retention-settings.int` 2, api `retention.int` 5, `rls.int` retention block, unit `schedule`, `stores`, `notice-template`, contracts `retention.test`, scheduler `retention-purge.test`, dashboard `lib/retention.test`: all PASS.

## Direct verification

- **Deletes** run only through `retention_purge_batch()`. It is SECURITY DEFINER, owned by the NOLOGIN role `kaki_retention_purge` with column-scoped grants, and raises KR000 unless `t` equals `app_current_tenant()`, so it runs under the forced `tenant_isolation` policies. EXECUTE is revoked from PUBLIC and granted to `app_outbox` only (`rls.int`: the dashboard and visitor roles get permission denied). Preview is the only function the dashboard can call. It takes the tenant from `app_current_tenant()` and reuses the same predicate helpers, so the preview and the purge can't drift.
- **Delete order** matches `dsr_erase()`. Children go before parents, and no FK blocks the order: corrections before messages is safe because a message's `gap_correction_id` points only at `coverage_gap` corrections, which aren't deleted. `leads.conversation_id` is cleared before conversations are deleted, so the composite SET NULL foreign key doesn't null `tenant_id`. A merge cluster is deleted in one statement.
- **Tenant from a trusted source**: the API takes it from the session; the scheduler from `retention_claim_due()`, which is cross-tenant only for claiming. Audit payloads hold counts and months only. The S3 deletion goes through an outbox job written in the batch transaction. Governance imports nothing above it (dependency-cruiser passes).
- **New table** `retention_settings`: forced RLS, policy, `TENANT_SCOPED_TABLES`, RLS case, classified in `DSR_STORES` and `RETENTION_STORES`. A restrictive insert policy stops the dashboard from seeding run state.

## Findings

1. **Follow-up (ops, not blocking):** `runRetentionPurge` catches a tenant's failure and returns `error: true` without the cause, so the scheduler logs "retention purge failed for a tenant" with no reason. A tenant that fails on every tick (for example on a data shape no test covers) would show the same message each hour and nothing else. Logging the error's code and message (no PII) would make it diagnosable. Recorded in the M5 decision log for Ken.
2. AC-8's advisory-lock serialisation is verified by reading the code, not by a test (see the table).
3. The UI mockup was not reviewed by Ken (D11). The card follows `ui-design.md`, and E2E with axe passed in all three browsers.
5. **Not this feature's (flaky test, pre-existing):** `packages/approvals/test/approvals.int.test.ts:329` checks that no price is in the audit JSON with `/700|595|350/`, but the JSON holds random UUIDs, which contain one of those digit runs now and then (run 151, attempt 1). Matching the prices as whole numbers (e.g. `/\b(700|595|350)\b/` or the formatted amounts) would make it deterministic without weakening it. Left unchanged here (out of scope; never touch another feature's test in a verify), recorded for a fix PR.
4. Modern Web Guidance was not used in the UI build (the pinned `pnpx` search was refused by that session's sandbox, as `tasks.md` notes). Verify stages don't use it.

## RTM

`node scripts/check-rtm.mjs FEAT-059 --stage verify`: see the PR body (run after this report, the `accepted` status and the Test ref were written).

Test ref appended to GOV-06. GOV-01 is not in the design's `> Implements:` line. AC-7 shows the chain still verifies after a purge, the same property FEAT-061 recorded.

## CI

- Run 150 at `8136851` (the build head), 2026-11-30: **all 11 jobs green on attempt 1**. That includes E2E on Chromium, Firefox and WebKit (`retention.e2e.ts` both tests; Chromium 108 passed), integration tests and coverage (with the S3 suites), terraform validate/test/tflint, build and widget size, and the eval.
- Run 151 at `2337983` (the final code head: build head plus the verify stage's added test), 2026-11-30: 10 of 11 jobs green on attempt 1. The integration job failed once, in FEAT-055's `approvals.int.test.ts`, which this branch doesn't touch: it asserts the audit JSON doesn't match `/700|595|350/`, and that run's random approval UUID (`…326c86a27006`) contains "700" (Findings 5). Re-run once (failed jobs only): **attempt 2 all green, all 11 jobs.**
