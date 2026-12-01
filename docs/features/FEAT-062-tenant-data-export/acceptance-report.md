# Acceptance report: FEAT-062 — Tenant data export

> Verified: 2026-12-01 · Verifier: independent verify session (did not write the code) · Branch `feat/FEAT-062-tenant-data-export` at code head `1137803` (verified at `55e6d81`; the only later code change is the FEAT-061 E2E spec fix below) (origin/main `7790572`, #81, merged in) · PR #82

## Verdict summary

**Accepted.** Every acceptance criterion AC-1 to AC-11 is met by tests that were re-run here (integration and unit) or in GitHub CI (E2E in three browsers, axe at 1440 and 375 px, LocalStack suites, Terraform). No test was weakened. Two minor observations are follow-ups, not blockers (Findings).

## Audit standard

Design `technical-design.md` §6 (AC-1..AC-11) and D1–D16, `ui-design.md` (SCR-APP-051), and the `AGENTS.md` invariants: forced RLS on the new table, tenant ID only from the session, the job or the sweep's own query, side effects through the outbox, idempotent consumers, no PII in audit entries, data in ap-southeast-1, no new dependency. The `agentic-sdlc-kit:acceptance-verification` skill is not installed in this session; the previous report's headings were used as the format.

## Audit table

| AC | Requirement | Evidence (re-run here unless marked CI) | Result |
|---|---|---|---|
| AC-1 | GOV-12, UC-24 1–2, AUTH-03 (p) | `apps/api/test/exports.int.test.ts`: Agent 403 on all three routes; Owner without fresh re-auth 403 `reauth_required`, with it 202 `queued`, one `tenant_export` outbox row, `export.requested`; tenant B 404. `export-requests.int` same transaction. `rls.int` "tenant B can't see A's export" | Pass |
| AC-2 | D6 | `exports.int` "409 export_running while live, then 429 with nextRequestAt after 3 in 24 h"; `export-requests.int`; `rls.int` unique index `tenant_exports_live_uq` | Pass |
| AC-3 | GOV-12 contents and formats | `export-build.int` "builds every registry file with the right rows, a matching manifest and the README" and "holds no secret, no audit_pii data and nothing of tenant B" (byte search); `readme.test.ts` README equals `docs/operations/tenant-export-format.md` | Pass |
| AC-4 | ADR-005 isolation | `export-build.int` (tenant B seeded with the same identifiers absent); `rls.int` "app_export reads only its tenant, never omitted columns, and writes only progress, audit and alerts" (no DELETE, no other writes, B context can't touch A); schema guard: `app_export` owns nothing, no BYPASSRLS | Pass |
| AC-5 | UC-24 3, "link valid 24 hours" | `export-build.int` one `export_ready` alert, `expires_at = ready_at + 24 h`; `exports.int` download: re-auth, 5-minute signed URL, counted, `export.downloaded`; 403 without re-auth; 409 `not_ready`; 410 past expiry before the sweep | Pass |
| AC-6 | expiry, D12 | `export-sweep.int` expires, queues one `export_delete`, audits `export.expired`; `rls.int` sweep case; `export-build.int` `deleteExportObject` removes every version, missing key succeeds; `s3-exports.test.ts` | Pass |
| AC-7 | UC-24 3a, D8 | `export-build.int` retry then `failed internal` after 3 attempts with alert; redelivered job for a ready export does nothing; `export-sweep.int` 2 h timeout with alert; E2E failed state offers "Try again" (CI) | Pass |
| AC-8 | GOV-12 audit, GOV-01 (p) | `export-build.int` "audits request-to-completion; the chain verifies"; payloads are IDs, codes, counts and bytes (`auditId`, `auditCode`) | Pass |
| AC-9 | GOV-12 "within 1 hour" | `export-scale.int`: **82,000 rows in 1.7 s (49,577 rows/s), 3.7 MiB; A1 12-month estimate 0.3 min** (local run, this session); `too_large` guard `export-build.int` and `export.test.ts` | Pass |
| AC-10 | registry | `stores.test.ts` fails for an unclassified tenant table; `tenant_exports` is `keep` in `DSR_STORES` and `RETENTION_STORES` (their own tests pass) | Pass |
| AC-11 | SCR-APP-051, NFR-09 | `e2e/tests/export.e2e.ts`: idle, request with re-auth, running with progress, ready, download with re-auth (ZIP with `manifest.json`), expired, failed with retry, 3 a day reached, Agent no-access; axe at 1440 and 375 px (CI run 153, three browsers); `lib/export.test.ts` | Pass (CI) |

## Changed existing tests (reviewed, not weakened)

- `packages/db/test/rls.int.test.ts`: the role list and owner checks gain `app_export` (5 → 6 roles); the FEAT-005 `users` policy case now also lists NOLOGIN `kaki_export_team` (D15). Only extensions.
- `apps/api/test/support.ts`: deps gain `exportDownloads` (a fake signer).
- `packages/approvals/test/approvals.int.test.ts`: from main (#81), not this feature.

## Corrected tests

- `e2e/tests/data-requests.e2e.ts` (FEAT-061, pre-existing): the visitor typed "Can someone call me about a cake?", which the fake triage reads as `escalate`; `cardForReply` offers the consent card on an escalation only after hours, so the spec passed only outside 8 am–7 pm SGT on weekdays and failed in all three browsers in CI run 153 (08:59 SGT). The visitor now types "Can someone get back to me about a cake?" (`capture_lead`, as `lead-capture` and `consent-withdrawal` do); every assertion is unchanged. Not caused by this feature's diff (run 152 on main was green at 05:53 SGT).

## Independent execution

`scripts/test-env.sh scripts/check-summary.sh` at `55e6d81`, 2026-12-01:

- PASS `pnpm format:check`; PASS `pnpm lint` (ESLint, dependency-cruiser, RTM); PASS `pnpm typecheck`; PASS `pnpm test` (190 files, 2042 tests).
- PASS `pnpm --filter @kaki/db test:coverage` (5 files, 254 tests).
- `@kaki/governance`, `@kaki/api`, `@kaki/platform` `test:coverage`: every suite passes except the ones that start a container through Testcontainers (`governance/anchors.int` and `api/uploads.int` need LocalStack, `platform/rate-limit.int` needs Valkey): "Could not find a working container runtime strategy", no Docker in this session. Those suites and the coverage thresholds run in GitHub CI.
- The feature's suites run verbose: governance `export-*.int` 15/15, `api exports.int` 5/5, `rls.int` FEAT-062 block 4/4 plus the schema guard.

## Direct verification

- Migration `0062_tenant_export.sql`: forced RLS and `tenant_isolation` on `tenant_exports`; `app_dashboard` gets INSERT (`tenant_id`, `requested_by`) and UPDATE (`downloads`) only; `app_export` column grants leave out `kb_sources.upload_key`, `messages.gap_embedding`, the routing/cost columns of `tenants`, and every `channel_connections` credential; `audit_pii` (`tenant_id`, `id`) only. `tenant_exports_sweep()` and `export_team()` are SECURITY DEFINER with a fixed `search_path`, owned by NOLOGIN roles, `REVOKE ALL FROM PUBLIC`.
- API: tenant from the session; `requireReauth` before the request and before signing; download is POST so the audit entry precedes the URL.
- Builder: claim by status and attempt; an earlier attempt's multipart uploads are aborted; the ready update matches the attempt, so a superseded build deletes its own file; one `REPEATABLE READ, READ ONLY` snapshot; `deleteExportObject` refuses a key outside the export's prefix.

## Findings

1. *(minor, follow-up)* The build's `export_ready`/`export_failed` alert goes to the requester if still an **active member** (`stillMember` in `export/build.ts`), while the sweep's timeout alert goes only if still an **Owner or Admin** (`channel_alert_recipients()`). A requester demoted to Agent would get a "ready" email linking to a page they can't open. No data is exposed (the email holds a link only). Suggest using the same check in both.
2. *(minor, follow-up)* `POST /:id/download` commits the download count and `export.downloaded` before signing; if signing throws, the audit records a download that produced no URL. Signing is local (no network) so this is unlikely.

## RTM

Test ref appended to GOV-12, AUTH-03 (partial: tenant data export re-auth) and GOV-01 (partial: export events audited, chain verifies).

`node scripts/check-rtm.mjs FEAT-062 --stage verify`: `RTM check passed (FEAT-062).`

## CI

- Run 153 at `55e6d81` (2026-12-01): 10 of 11 jobs green incl. integration, coverage, Terraform, build/size, eval; the three E2E jobs failed only on FEAT-061's `data-requests.e2e.ts` (Corrected tests); all three `export.e2e.ts` tests passed in every browser.
- **Run 154 at `1137803` (2026-12-01): all 11 jobs green, attempt 1** (E2E Chromium, Firefox, WebKit incl. `export.e2e.ts` and `data-requests.e2e.ts`; integration and coverage; Terraform; build and widget size; eval; scans).
