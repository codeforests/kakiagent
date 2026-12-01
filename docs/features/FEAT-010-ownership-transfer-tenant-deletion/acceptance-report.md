# Acceptance report: FEAT-010 — Ownership transfer and tenant deletion

> Verified: 2026-12-01 · Verifier: an independent verify session that didn't write the code · PR #86
>
> - **Branch:** `feat/FEAT-010-ownership-transfer-tenant-deletion` at code head `bc320c0`. That is the build head `bb9f028`, plus the merge of origin/main `f284367` (`6482a8a`, no conflicts; migration 0065 still follows main's 0064), plus three verify commits: `1ac1f9b` (the widget refusal and the static purge catalogue check), and `2465115` and `bc320c0` (E2E fixes).
> - **M5 autonomous run:** decisions are in `docs/build/m5-decision-log.md`, rows 78–91.

## Verdict summary

**Accepted.** Tests cover every acceptance criterion from AC-1 to AC-11. The unit and integration tests were re-run here, the integration tests against real Postgres 16 and an S3 endpoint with Object Lock (moto). E2E ran in GitHub CI in three browsers, with axe at 1440 and 375 px.

The review covered:
- the one-Owner constraint;
- re-auth on transfer, accept, delete and restore;
- the purge: every tenant table and every S3 prefix, nothing of other tenants, idempotent reruns;
- the PII-free chain archive;
- the send gate, channels and dashboard closing during the grace period;
- restore.

It found one acceptance gap, fixed on the branch with a test (decision row 91). AC-5 and D7 say the widget refuses a tenant scheduled for deletion. In the build, `/widget/v1/config` still answered 200, because `resolve_widget_key()` reported `active`: deletion is a separate column, and only `status` was checked. `resolve_widget_key()` in 0065 now reports `deleting`, so the widget config, the logo and the hosted privacy page refuse the tenant as they refuse a suspended one. The new API assertion fails without the fix (200 ≠ 404) and passes with it.

## Audit standard

- Design `technical-design.md` §6 (AC-1..AC-11) and D1–D19; `ui-design.md` (SCR-APP-053, SCR-APP-060, SCR-APP-059, banner 6, SCR-APP-050, SCR-OPS-002/003).
- `AGENTS.md` invariants:
  - forced RLS on every tenant table, application roles own nothing;
  - tenant and user IDs only from verified sessions or the claimed row;
  - privileged writes only through NOLOGIN-owned SECURITY DEFINER functions with pinned `search_path` (ADR-005);
  - the audit chain is append-only and holds no PII (ADR-014);
  - PII deleted with the tenant (ADR-015);
  - side effects go through the outbox (ADR-012);
  - the send gate (ADR-013);
  - five runtime roles, no new dependency.

## Audit table

| AC | Requirement | Evidence | Result |
|---|---|---|---|
| AC-1 | UC-07 1–2, AUTH-03 (p) | `packages/identity/test/ownership.int.test.ts` (request under advisory lock, `not_admin` per case, `transfer_pending`, stale pending expired first, chain entry, notification); `apps/api/test/ownership-deletion.int.test.ts` "a request needs re-auth and an active Admin; one at a time" (403 `reauth_required` with nothing written, Admin and Agent 403) | Pass |
| AC-2 | UC-07 3–4, AUTH-06 | API "accept: another member 404, no re-auth 403, then the roles swap and both hear it"; identity swap and audit; `role_changed` published to both | Pass |
| AC-3 | AUTH-06 "exactly one Owner" | `memberships_one_owner_uq` (partial unique index) after a pre-check that aborts on duplicates; RLS suite FEAT-010 block (a second Owner refused; `ownership_swap` KO001–KO005); identity suite runs a parallel double accept and an accept racing a cancel, and each leaves one Owner | Pass |
| AC-4 | UC-07 3a | identity and API: decline, 7-day expiry `transfer_expired` with a new request allowed, cancel reasons `owner`/`member_changed`/`deletion`, `owner_changed` | Pass |
| AC-5 | UC-08 1–3, AUTH-07, AUTH-03 (p) | `packages/tenancy/test/deletion.int.test.ts`, `packages/channels/test/deletion.int.test.ts`, API "only the Owner, with re-auth and the exact name" (`name_mismatch`, re-auth, channels offline, Telegram cleared, transfer cancelled, grant revoked, chain entry, notifications); RLS suite `visitor_tenant_state().deleting`, and `email_route`/`channel_hook_route` return nothing; `gate.test.ts` `tenantOpen` false; **widget config 404 while deleting (verify case, fixed)** | Pass (after fix) |
| AC-6 | AUTH-07 grace | API "while deleting: tenant routes 403…" (`tenant_deleting`, `/me` status and dates, Owner export 200, Admin export 403) and "the operator console lists it as deleting and refuses plan and suspension"; `apps/realtime/src/ws-gate.test.ts` (4403 `tenant_deleting`, event closes sockets) | Pass |
| AC-7 | UC-08 3a | tenancy suite: row counts of every tenant table equal before and after a restore, channels stay offline, `channelsToReconnect`; API restore: re-auth, routes and widget open again, `not_scheduled`, `purge_started`, `verifyChain` ok | Pass |
| AC-8 | UC-08 4, AUTH-07, arch Q5 | `packages/governance/test/tenant-purge.int.test.ts` with S3 Object Lock (moto): the sweep claims once; a failure at each step leaves the rows and a rerun completes; `KT001` re-archives; zero rows in every table with `tenant_id`; the other tenant's rows, files and chain unchanged; the archive recomputes to the recorded head under COMPLIANCE retention ≥ 364 days; the deletion record has no PII; sessions' active tenant nulled; a redelivered job → `already_purged`; an unclaimed tenant → `not_claimed`. **Added (verify):** a static check that every `tenant_id` table is named in `tenant_purge()` with DELETE and a policy that applies to `kaki_tenant_purge` | Pass |
| AC-9 | ADR-014 decision 4 | RLS suite: DELETE on `audit_entries` refused for every app role and for `kaki_tenant_purge` on an unclaimed tenant; UPDATE/TRUNCATE still refused; `verifyChain` passes after transfer, schedule and restore (API) | Pass |
| AC-10 | registries | `ownership_transfers` in `TENANT_SCOPED_TABLES` and the RLS suite; `DSR_STORES`/`RETENTION_STORES`/`EXPORT_STORES` tests pass; the reminder goes out once (governance); `templates.test.ts` shows the four kinds are never muted | Pass |
| AC-11 | screens, NFR-09 | `e2e/tests/ownership-deletion.e2e.ts` in GitHub CI (Chromium, Firefox, WebKit): the transfer round trip with re-auth, delete with the export step, typed name and re-auth, the scheduled page and banner, the closed page for a member, the operator "Deleting", restore to Channels; axe at 1440 and 375 × 5000; dashboard and operator unit tests | Pass |

## Changed existing tests (reviewed, not weakened)

- `apps/api/test/approval-links.int.test.ts` (two inserts) and `packages/approvals/test/links.int.test.ts` (one insert) now insert an **Admin** where they inserted a second **Owner**. The one-Owner index (AC-3) makes a second Owner impossible. These tests exercise approval-link opening and deciding by a member who may approve. `canApprove` gives `approvals.decide` to Owner and Admin alike by role (`packages/identity/src/capabilities.ts`), and no assertion depends on the Owner role. So the behaviour under test and every assertion are unchanged.
- `packages/tenancy/test/admin.int.test.ts`: the operator detail's key list gains `deletion` (a new field).
- `packages/agent/src/gate.test.ts`: the fixture gains `deleting: false`, plus a new assertion.

## Corrected tests

- `e2e/tests/ownership-deletion.e2e.ts:242`: `getByRole('link', { name: /^Review/ })` also matched the nav's "Review" link (strict-mode violation, CI run 160). The locator is now scoped to the `incoming-transfer` notice. Same step, same assertion.
- `e2e/tests/ownership-deletion.e2e.ts` (the return transfer): CI run 161 opened the old Owner's accept page before the re-auth-retried request had been sent. The transfer dialog hides when the re-auth dialog opens, so `toBeHidden()` didn't prove the request was sent. The spec now waits for the "Waiting for" transfer card, the same check as the first transfer. This only adds a wait; no assertion was removed.
- Added cases (not corrections): the widget refusal while deleting and after restore (API), and the static purge catalogue check (governance).

## Independent execution

Local, cloud session without Docker: integration ran through `scripts/test-env.sh`, with S3 from moto (`KAKI_TEST_S3_ENDPOINT`).

- `scripts/check-summary.sh`: `pnpm format:check`, `pnpm lint` (ESLint, dependency-cruiser, RTM), `pnpm typecheck` and `pnpm test` (208 files, 2149 tests) all **PASS**.
- Coverage **PASS**:

  | Package | Files | Tests |
  |---|---|---|
  | `@kaki/identity` | 14 | 148 |
  | `@kaki/tenancy` | 12 | 81 |
  | `@kaki/channels` | 23 | 188 |
  | `@kaki/governance` | 35 | 215 |
  | `@kaki/db` | 5 | 296 |
  | `@kaki/contracts` | — | — |

- Integration **PASS**: `@kaki/api` (52 files, 520 tests, LocalStack-backed suites included via moto) and `@kaki/approvals` (3 files, 24 tests).
- Unit **PASS**: `@kaki/scheduler-worker` (32 tests) and `@kaki/realtime` (7 tests).
- The widget case was also run against 0065 without the fix: it fails (200 ≠ 404).

## Direct verification

**Migration 0065, read in full.**

- **`ownership_swap`.** It is SECURITY DEFINER, owned by NOLOGIN `kaki_ownership`, with `search_path` pinned, and only `app_dashboard` can EXECUTE it.
  - It locks the transfer row, then both memberships in user-ID order, so two swaps can't deadlock.
  - It checks that the transfer is pending, that it hasn't expired, that the target is an active Admin, that the sender is still the active Owner, and that the caller (`app.user_id` from `withMember`) is the target.
  - It demotes before it promotes, so the unique index holds at every step. Its role grants are column-level.
- **`tenant_deletion_due`** (NOLOGIN `kaki_tenant_timer`, EXECUTE for `app_outbox`).
  - It claims with `FOR UPDATE SKIP LOCKED`, at most 5 per call, and only rows with `delete_after <= now()` and an unset `purge_started_at`.
  - The claim and its outbox row are written in one statement.
  - A restore's conditional `WHERE purge_started_at IS NULL AND delete_after > now()` can't overlap a claim, because the two cover disjoint time ranges, and the row lock forces a re-check.
- **`tenant_purge`** (NOLOGIN `kaki_tenant_purge`, EXECUTE for `app_ingest`, D19).
  - It refuses unclaimed tenants (KT000) and sets the tenant context transaction-locally.
  - Every DELETE has `WHERE tenant_id = $1` and also runs under `tenant_isolation`, so no other tenant's row can match.
  - It locks the chain head (KT001 if the head moved), deletes children before parents with `tenants` last, nulls only `sessions.active_tenant_id`, keeps `users` (D15), and writes `tenant_deletions` with IDs, dates, hashes and counts only.
  - The list matches the 61 tables with a `tenant_id` column exactly; the snapshot was checked here, and the new test keeps it so.
- **`audit_entries_immutable`** allows DELETE only when `current_user = 'kaki_tenant_purge'` (true only inside the definer function) on a claimed tenant. UPDATE and TRUNCATE are still refused.
- **The send gate and routing.** `visitor_tenant_state().deleting` closes `tenantOpen`. `email_route`/`channel_hook_route` resolve no deleting tenant, so inbound is acknowledged and not stored (D7). `user_workspaces()` gives `authenticate` the `deleting` status, and `sessionFrom` refuses unless a route passes `allowDeleting`. Only the deletion routes and the export routes pass it, and the export routes allow the Owner only.
- **Re-auth.** `requireReauth` runs before any write on transfer request, accept, schedule and restore. Cancel and decline need none (D2).
- **The purge job** (governance `tenant-purge/run.ts`) runs archive, then objects, then rows, and each step is idempotent: an existing archive key is skipped, prefix deletes are repeatable, and the rows step returns the recorded counts on a rerun.
  - The archive holds chain entries only. `audit_pii` is never read.
  - The object prefixes (`uploads/`, `email/`, `files/`, `exports/`, each `<tenant>/`) match every tenant-keyed S3 key written in the code (searched here).
- **Terraform.** The ingest-worker gets a `tenant_purger` policy: archive put/retention/get on `archive/*`, and list/delete scoped to the four buckets' prefixes. Lifecycle rules: 35-day noncurrent expiry on sources and attachments, and `archive/` expires after 366 days. There are no duplicate lifecycle configurations per bucket.

## Findings

1. **Fixed (decision row 91):** the widget config, logo and hosted privacy page served a tenant scheduled for deletion (AC-5, D7). Fixed in `resolve_widget_key()` (0065), with an API test.
2. **Strengthened (decision row 91):** D14's catalogue test only caught a missed table if the seeds filled it. It now also checks statically that every `tenant_id` table is in `tenant_purge()` and deletable by `kaki_tenant_purge`.
3. **Follow-up (not blocking):** a visitor token issued before scheduling (TTL ≤ 1 h) can still add messages to a widget conversation that is already open. New conversations are refused (the widget is offline), the AI doesn't answer (send gate), and the purge removes such messages.
4. **Follow-ups carried from the design (§8):**
   - Anchors under `audit/<t>/` stay under the bucket's default retention.
   - A console view of `tenant_deletions`.
   - Background work (crawls, scans) for a deleting tenant, as FEAT-070's suspension follow-up.

## RTM

Test ref appended to:
- AUTH-06 and AUTH-07 (complete);
- AUTH-03 (partial: re-auth to transfer, accept, delete, restore);
- GOV-01 (partial: transfer, deletion and restore events; the chain archived PII-free).

`node scripts/check-rtm.mjs FEAT-010 --stage verify`: `RTM check passed (FEAT-010).`

## CI

- **Run 160** at `1ac1f9b`: every job green except the E2E spec `ownership-deletion.e2e.ts` in Chromium and Firefox (WebKit was cancelled by the next run). The `/^Review/` link also matched the nav's Review link. Fixed in `2465115`.
- **Run 161** at `2465115`: `ownership-deletion.e2e.ts` failed in Chromium and Firefox on the return-transfer race. Fixed in `bc320c0`. Firefox `handoff.e2e.ts:244` failed once on `toBeFocused` for "Open Telegram". This feature doesn't touch that spec, and it passed in run 162, so it's recorded as a flake to watch.
- **Run 162** at `bc320c0` (code head), 2026-12-01: **all green on attempt 1**. That covers format, lint, typecheck, unit and contrast, integration (Testcontainers, LocalStack suites included) and coverage, build and widget budget, AI eval (fast), Terraform, dependency scanning and workflow lint, plus E2E in Chromium, Firefox and WebKit. E2E includes `ownership-deletion.e2e.ts` with axe at 1440 and 375 × 5000 on SCR-APP-053 (both states), SCR-APP-060 and the closed page.
