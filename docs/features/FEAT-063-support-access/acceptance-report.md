# Acceptance report: FEAT-063 — Support access grants

> Verified: 2026-12-01 · Verifier: independent verify session (did not write the code) · Branch `feat/FEAT-063-support-access` at code head `24248c1` (build head `51a9123` plus the D17 fix `06d2ff4` and an E2E locator fix) · origin/main `ae17799` (#83) already contained, so no merge was needed (migration 0064 follows main's 0063) · PR #84 · M5 autonomous run (decisions in `docs/build/m5-decision-log.md`, rows 65–77)

## Verdict summary

**Accepted.** Tests cover every acceptance criterion from AC-1 to AC-9. They were re-run here (unit and integration) or in GitHub CI (E2E in three browsers, axe at 1440 and 375 px, and the LocalStack suites).

The security review checked RLS, trust zones, grant scope and expiry, revoke, step-up and audit. It found one gap, fixed on the branch with a test (D17, decision row 77). D4 refused only *starting* a support session on a suspended tenant. A session opened before the suspension kept reading, although the Owner can't revoke while suspended. Every `support/*` read and the session read now answer 409 `tenant_suspended` while the tenant is suspended. The new API test fails without the fix and passes with it.

## Audit standard

The audit standard is:
- Design `technical-design.md` §6 (AC-1..AC-9) and D1–D16.
- `ui-design.md` (SCR-APP-052, SCR-OPS-003/004, the support banner).
- The `AGENTS.md` invariants:
  - forced RLS on every tenant table, application roles own nothing;
  - a tenant ID only from a verified source (the URL of an `ok` operator session, checked by RLS);
  - cross-tenant reads only through NOLOGIN-owned SECURITY DEFINER functions (ADR-005);
  - ADR-005's second, grant-joined policy for operator access;
  - tenant chain entries carry codes and IDs only (ADR-014);
  - visitor and coaching scopes untouched (ADR-009);
  - five runtime roles, no new dependency.

The `agentic-sdlc-kit:acceptance-verification` skill is not installed in this environment. The report follows FEAT-070's format.

## Audit table

| AC | Requirement | Evidence | Result |
|---|---|---|---|
| AC-1 | UC-33 1, AUTH-03 (p) | `apps/api/test/support-access.int.test.ts` "grants only with a fresh re-auth…": 403 `reauth_required` with nothing written, Admin and Agent 403, 400 on shape, 409 `grant_exists`; `packages/identity/test/support.int.test.ts`: chain `support.granted { areas, hours }` without the note; concurrent grants leave exactly one live (advisory lock) | Pass |
| AC-2 | UC-33 3 | api "every member sees the banner state… revoke… 409 the second time"; identity revoke `not_active`/`not_found`, expired grant shows `expired`, a revoked or expired session ends once with that reason | Pass |
| AC-3 | DSH-06 (no access without a grant), ADR-005 | `packages/db/test/rls.int.test.ts` `support access (FEAT-063)`, run here against real Postgres 16: as `app_operator` with the tenant set, the 9 content tables return 0 rows without a session; with a live grant and an open session in place but not named (tenant only, operator only, session only, a random session, no tenant) also 0 rows (verify case, added); granted area only; other tenant, other operator, ended, idle, revoked, expired, revoked or expired console session, and a grant bound to another operator all return 0; INSERT, UPDATE and DELETE refused on every content table inside a session; the check functions are not executable by the six other zones | Pass |
| AC-4 | UC-33 2 | api "needs step-up and a grant; binds to one operator; refuses a suspended tenant", "reads the granted areas of its tenant only…", "reads facts and sources under a knowledge grant…" (`area_not_granted`); verify case "an open session reads nothing once its tenant is suspended (D4)" | Pass |
| AC-5 | UC-33 3, D4 (session ends) | api "End session ends it (operator) and sign-out ends it (signed_out)"; identity: idle, expired and revoked ends audited once, sign-out closes this console session's support sessions, sign-out everywhere closes all | Pass |
| AC-6 | UC-33 4, DSH-06 (audit), GOV-01 (p) | api: 4 reads add 4 chain entries and 4 `operator_audit` rows, with no filter text; `verifyChain` ok after a grant, a session, reads, an end and a sign-out; identity: start and end write one row in each log | Pass |
| AC-7 | DSH-06 (visible to the tenant) | api `/me.supportAccess` null → live → `inUse` → null for an Agent; `GET /support-access` history with sessions (D13 derived end reason); `apps/dashboard/src/lib/support-access.test.ts`; the five `support.*` texts in `lib/audit.ts`; the E2E checks the Audit log wording | Pass |
| AC-8 | Registries, ADR-014 | schema guard and RLS suite (both tables in `TENANT_SCOPED_TABLES`); governance registry unit tests; `export-build.int.test.ts`: support CSVs without operator IDs; RLS "the export zone reads both tables without operator IDs"; contracts test reads 0064 for `OPS_AUDIT_ACTIONS` | Pass |
| AC-9 | SCR-APP-052, SCR-OPS-003/004, banner, NFR-09 | `e2e/tests/support-access.e2e.ts` in GitHub CI (Chromium, Firefox, WebKit): grant with re-auth, banner, operator step-up, conversation and facts reads under the support banner, "Viewing now", revoke, the ended state; axe at 1440 and 375 × 5000 | Pass (CI) |

## Changed existing tests (reviewed, not weakened)

- `rls.int.test.ts`, FEAT-070 "app_operator cannot read %s": `conversations`, `messages` and `facts` were removed from the list. They are now SELECT-granted to `app_operator` behind the restrictive `support_read` policy, so a SELECT returns rows-or-nothing instead of `permission denied`. These cases prove they return nothing without a live, named support session (all with the tenant context set):
  - "every content table returns 0 rows without an open support session" (no session, operator only, a random session, malformed settings);
  - the new verify case "with a live grant and an open session in place, reads still need that session named". It closes the one gap in the build's tests: their 0-row case ran only when no grant or session existed at all.
  - "a session that is ended / idle / revoked / expired / … reads nothing".
  - Writes stay `permission denied`.

  The guard is stronger for these tables, not weaker. The other seven tables stay in the FEAT-070 list.
- A catalogue sweep on a migrated database (run here, not committed) confirmed what `app_operator` can reach:
  - Every relation it can SELECT is either an operator table, `support_grants`/`support_sessions`, `tenants` (column grants), or one of the 9 content tables. Each of those has the RESTRICTIVE `support_read` policy.
  - It belongs to no other role, and no view is granted to it.
  - The SECURITY DEFINER functions it can execute are `support_access_open`, `ops_support_state`, `ops_open_support_sessions`, FEAT-070's `ops_tenant*` and `audit_head_lock`.

## Corrected tests

- `e2e/tests/support-access.e2e.ts:202`: `getByLabel('4 hours')` → `getByLabel('4 hours', { exact: true })`. The substring match also hit "24 hours" (CI run 158). Same step, same assertion.
- Added cases (not corrections): the RLS case for a live but unnamed session, and the suspended-session API case.

## Independent execution

Local results (cloud session: no Docker, so integration tests ran through `scripts/test-env.sh`):

- `scripts/check-summary.sh`: `pnpm format:check`, `pnpm lint` (ESLint, dependency-cruiser, RTM), `pnpm typecheck` and `pnpm test` all PASS.
- Coverage: `@kaki/identity` (13 files, 139 tests), `@kaki/db` (5 files, 286 tests), `@kaki/kb` (31 files, 376 tests) PASS.
- Integration: `@kaki/api` (50 files, 463 tests, `uploads.int` excluded), `@kaki/inbox` (9 files, 97 tests), `@kaki/governance` (33 files, 205 tests, `anchors.int` excluded) PASS; `@kaki/contracts` coverage PASS; `@kaki/operator` (42 tests) and `@kaki/dashboard` (383 tests) unit PASS.
- `@kaki/governance` `anchors.int.test.ts` and `@kaki/api` `uploads.int.test.ts` need LocalStack (Docker) and ran in GitHub CI.

## Direct verification

- Migration 0064 read in full:
  - `support_access_open` is SECURITY DEFINER, owned by NOLOGIN `kaki_support_check`, with `search_path` pinned and EXECUTE for `app_operator` only.
  - It reads only the columns it needs. Malformed or missing settings return false.
  - It checks: session, tenant, operator, open, not idle (30 min); console session live; grant live, bound to the operator and covering the area.
  - Each content table has a RESTRICTIVE `support_read` policy `FOR SELECT TO app_operator`, with the tenant equality inside it. The operator zone has SELECT only on content tables and column-level writes on the two support tables.
- `withSupport` UUID-checks both IDs and sets them with `set_config(…, true)` (transaction-local). They come only from the verified operator session and the server-side session row.
- `support-ops.ts` runs every read in this order:
  1. the session check (`support_ended`), now after the suspension check;
  2. the area check;
  3. the read and its audit in one `withSupport` transaction, so RLS is the backstop.

  There is no write route under `support/`.
- `startSupportSession` takes the grant row `FOR UPDATE` and binds with a conditional update (D2). Step-up is required to start. `GET /support-access` and grant/revoke are Owner-only (`support.manage`), and granting requires re-auth.
- The tenant chain payloads carry only `auditId`/`auditCode` values and the hours number. Notes and search text are absent.
- A disabled operator's console sessions are revoked (FEAT-070 `disableOperator`), so `support_access_open` is false for them at once.

## Findings

1. **Fixed (D17):** an open session kept serving reads after its tenant was suspended. Fix in `apps/api/src/support-ops.ts` `openSession`; test "an open session reads nothing once its tenant is suspended (D4)"; the operator console's `endedOf` closes the view with "Not available while the account is suspended." (unit test).
2. **Follow-up (not blocking):** the suspension check is in the API, not in `support_access_open`. The grant still bounds such a session by its expiry (at most 24 h), and the session idles out after 30 minutes.
3. **Follow-up (not blocking):** an operator's support sessions left open by a disabled operator or an expired console session stay open in the table until `supportSessionState` or sign-out closes them. They read nothing meanwhile (the database check). The Owner's page shows such a session as live for up to 30 minutes after its last request, then as ended `idle` (D13's derived reason).

## RTM

Test ref appended to DSH-06, AUTH-03 and GOV-01 (each partial, as the design's `> Implements:` line; DSH-06 is complete with FEAT-070's report).

`node scripts/check-rtm.mjs FEAT-063 --stage verify`: `RTM check passed (FEAT-063).`

## CI

- **Run 158** at `06d2ff4` (code head with the D17 fix): every job green except `support-access.e2e.ts` in Chromium, Firefox and WebKit (112 other specs passed in each). `grant.getByLabel('4 hours')` also matched "24 hours" (a Playwright strict-mode violation). It was fixed in the spec with `{ exact: true }` (`24248c1`); the assertion itself is unchanged.
- **Run 159** at `2256ead` (code `24248c1` plus docs), 2026-12-01: **all green on attempt 1**: format, lint, typecheck, unit and contrast, integration (Testcontainers, LocalStack suites included) and coverage, build and widget budget, AI eval (fast), Terraform, dependency scanning, workflow lint, and E2E in Chromium, Firefox and WebKit (axe at 1440 and 375 × 5000 on SCR-APP-052, SCR-OPS-003/004).
