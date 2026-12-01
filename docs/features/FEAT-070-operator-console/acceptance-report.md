# Acceptance report: FEAT-070 — Operator console

> Verified: 2026-12-01 · Verifier: independent verify session (did not write the code) · Branch `feat/FEAT-070-operator-console` at code head `3e7af4d` (build head `bd39df9` plus three verify fixes, below) · origin/main `ec5122d` (#82) already contained, no merge needed · PR #83 · M5 autonomous run (decisions in `docs/build/m5-decision-log.md`, row 64 added here)

## Verdict summary

**Accepted.** Tests cover every acceptance criterion from AC-1 to AC-10. They were re-run here (unit and integration) or in GitHub CI (E2E in three browsers, axe at 1440 and 375 px, the LocalStack suites, Terraform). The security review found no defects in trust zones, RLS, grants, cookies, step-up or audit. CI on the build head found three problems outside the feature's own tests, and this session fixed all three (Corrected tests and Findings). No test was weakened. Three observations are follow-ups, not blockers.

## Audit standard

The audit standard is:
- Design `technical-design.md` §6 (AC-1..AC-10) and D1–D19.
- `ui-design.md` (SCR-OPS-001/002/003/008, SCR-APP-059).
- The `AGENTS.md` invariants:
  - application roles own nothing and have no BYPASSRLS;
  - forced RLS and `withTenant` for tenant writes;
  - cross-tenant reads only through NOLOGIN-owned SECURITY DEFINER functions (ADR-005);
  - tenant audit chain entries carry codes only (ADR-014);
  - the send gate fails closed (ADR-013);
  - five runtime roles (ADR-001);
  - no new dependency in the repository.

The `agentic-sdlc-kit:acceptance-verification` skill is not installed in this environment. The report follows FEAT-062's format.

## Audit table

| AC | Requirement | Evidence | Result |
|---|---|---|---|
| AC-1 | AUTH-03 (operators), DSH-06, UC-34 1 | `packages/identity/test/operators.int.test.ts`: enrol → 10 codes → `ok` with fresh step-up; TOTP challenge, replayed step refused; recovery code once; 5 wrong codes lock 15 min, a right TOTP refused until then, a recovery code clears the lock; disable and two-step reset revoke sessions. `apps/api/test/operator.int.test.ts`: full sign-in through the fake mailer, `two_step_required` on every non-auth route while pending | Pass |
| AC-2 | AUTH-01 rules on the operator link | `operators.int`: link only for an active operator, single use, 15-minute expiry, a disabled operator can't use an earlier link; `operator.int`: 202 alike for unknown/disabled with no mail, 429 on the sixth request per address, used link `link_invalid` | Pass |
| AC-3 | AUTH-02 (operators), ADR-020 | `operators.int`: 30 min idle and 8 h absolute (`now` passed), sign-out and sign-out everywhere end sessions at once; `operator.int`: cookie Path=/ops/v1, HttpOnly, SameSite=Strict; `kaki_ops` refused on `/api/v1` and the tenant cookie refused on `/ops/v1`; revoked session → `expired` and the cookie cleared; foreign Origin 403 on writes | Pass |
| AC-4 | DSH-06, UC-34 2 | `packages/db/test/rls.int.test.ts` "operator zone (FEAT-070)": `ops_tenants` counts and sums match the seeded rows, each filter, sort and 50-a-page paging; `ops_tenant` Owners, members, usage and channels; `tenancy/test/admin.int.test.ts` list/detail mapping; `operator.int` list, search, 400 on a bad plan, detail | Pass |
| AC-5 | DSH-06 separation, ADR-005 | `rls.int`: `app_operator` SELECT denied on conversations, messages, contacts, leads, facts, usage_events, users (and more); UPDATE of an unlisted `tenants` column denied; `operator_audit` UPDATE/DELETE refused, and the trigger refuses the owner too (TRUNCATE included); other zones have no grant on the operator tables or functions; `ops_tenant` returns no content column. Migration reviewed: `app_operator` owns nothing, no BYPASSRLS (role test now lists seven roles), column-level grants only, the functions `SET search_path`, `REVOKE ALL FROM PUBLIC` | Pass |
| AC-6 | DSH-04 (p), DSH-06, UC-34 3–4 | `admin.int`: plan change writes columns + `plan.changed` (actor operator, `{from,to}`) + `tenant.plan_changed` in one transaction, all rolled back on a forced operator-audit failure; `same_plan`; `operator.int`: 403 `step_up_required` with an aged step-up, then 200; `plans.test.ts` `planState` day 13/14/15 and assigned; `PLAN_FAIR_USE` equals the SQL `CASE` | Pass |
| AC-7 | DSH-06, UC-34 3–4, D8 | `operator.int`: suspend needs step-up, publishes `tenant_suspended`, a member's tenant route 403 `tenant_suspended` while `/api/v1/me` is 200 with the status, widget config refused, the other tenant untouched, unsuspend restores, 409s; `admin.int`: note absent from the tenant chain, `visitorTenantState().suspended`; `agent` `gate.test.ts` suspended with `aiPaused` false is closed; `turn.int` suspended → no model call; `agent-worker` `email-receive.int` stores inbound mail for a suspended tenant; `realtime` `ws-gate.test.ts` 4403 refusal and close on the event | Pass |
| AC-8 | DSH-06 (audit) | `operators.int`: each action writes exactly one `operator_audit` row of §5.3's shape (sign-in, failure, lock, enrol, recovery use, step-up, sign-outs, CLI add/disable/reset); `audit.test.ts` detail-shape check; `operator.int` "operator audit": newest first, filters by tenant, action and operator, cursor paging; `tenant.viewed` on detail; `admin.int` `verifyChain` ok after a plan change and a suspension | Pass |
| AC-9 | SCR-OPS-001/002/003/008, SCR-APP-059, NFR-09 | `e2e/tests/operator-console.e2e.ts`: emailed link via Mailpit, enrolment with a computed TOTP, recovery codes, search, plan change through step-up, suspend (member sees the suspended page with Sign out, widget refused), unsuspend, operator audit filtered by tenant; axe at 1440 and 375 × 5000 on each screen; passed in chromium, firefox and webkit (CI runs 156 and 157). Operator unit tests (38), dashboard `suspended.test.ts`, `audit.test.ts` | Pass (CI) |
| AC-10 | UC-34 pattern, infra | `profiles.tftest.hcl` asserts `/ops/v1/*` in `api_paths`/`alb_paths` and the operator secrets and console URL on the api (CI Terraform job green); the dev seed operator signs in through Mailpit in the E2E spec | Pass (CI) |

## Changed existing tests (reviewed, not weakened)

- `rls.int.test.ts`: the role list and owner check gain `app_operator`. The `users` grant row gains `kaki_ops_read`. The suspended-tenant case sets a reason (new `tenants_suspension_ck`). Every existing assertion is kept.
- `identity.int.test.ts`, `privacy.int.test.ts`: suspensions now set the required reason. The auth context fixture gains `tenantStatus`.
- `gate.test.ts`: the import adds `tenantOpen`, with a new case.
- `e2e/tests/support.ts`: `magicLinkFor` also accepts `'verify'`.

## Corrected tests

- `e2e/tests/harbour-v2.e2e.ts` (FEAT-076) still expected the old static operator shell. It looked for a "Tenants" heading and nav item with no sign-in, and failed in all three browsers in CI run 156. Signed-out visitors now land on `/sign-in`, so the test checks that screen:
  - Inter weight 500, which the heading renders (the 600 check matched the old shell);
  - the console's font files come from its own origin (a new assertion, stricter than before);
  - axe.

  The signed-in shell and the Tenants screen are axe-checked by `operator-console.e2e.ts` at both widths. The new assertions were checked against the real console dev server, with `/ops/v1` stubbed to 401: redirect to `/sign-in`, `check('500 14px Inter')` true, three `.woff2` files from :5174.

## Independent execution

Local results (cloud session: no Docker, so integration tests ran through `scripts/test-env.sh`):

- `scripts/check-summary.sh`: `pnpm format:check`, `pnpm lint` (ESLint, dependency-cruiser, RTM), `pnpm typecheck` and `pnpm test` all PASS (201 files, 2096 tests).
- `test:coverage` (unit + integration, thresholds):
  - PASS: db (273 tests), identity (127), tenancy (75), agent (581).
  - governance: 205 tests passed. The only failing file is `anchors.int` (LocalStack S3, no container runtime here).
  - api: 512 tests passed. The only failing file is `uploads.int` (LocalStack). Both LocalStack suites passed in CI.
- `test:integration` PASS: realtime (8), agent-worker (25).
- Unit tests PASS: operator (38), dashboard (375).
- After the verify fixes: format, lint, dashboard and operator typecheck, test and build PASS; `pnpm audit --prod --audit-level=high` clean.

## Direct verification

I reviewed the migration, `apps/api/src/operator.ts`, `identity/src/operators/*`, `tenancy/src/admin/*`, `sessionFrom`, realtime and the gate line by line:

- The tenant `tenant_isolation` policy has no `TO` clause, so it covers `app_operator`. Tenant writes run under `withTenant` with UUID-checked IDs.
- The step-up check is server-side (`step_up_at` within 10 minutes) and runs before every tenant change and before recovery-code regeneration.
- Code checks lock the operator row (`FOR UPDATE`), so concurrent guesses can't pass the 5-failure lock.
- The link is an HMAC under `OPERATOR_LINK_SECRET` with its own domain prefix, and only its hash is stored.
- `visitor_tenant_state()` keeps its grants (`app_agent_visitor`, `app_dashboard`).
- The operator note never reaches the tenant chain.

## Findings

Fixed in this session:

1. **Missing `packages/identity/.env.example`** (CI run 155). `gen-local-env.mjs` now writes `packages/identity/.env` from it, so every E2E job failed at setup. Added the file (AGENTS.md: every variable listed in the unit's `.env.example`).
2. **`react-router` < 7.18.5 tripped `pnpm audit --audit-level=high`** (CI run 155). These are two new advisories against the dashboard's existing pin, which the operator app shares. Both apps are now pinned to 7.18.5 (2026-10-27), decision log row 64.
3. **Stale FEAT-076 E2E** (CI run 156), corrected above.

Follow-ups, not blockers:

- The `tenant_suspended` realtime publish goes out directly after the commit, not through the outbox. The same pattern is used for `session_ended`. A lost publish leaves an open dashboard socket receiving inbox events until it reconnects; every request is refused anyway.
- A suspended tenant's background model work is not gated by suspension (memory folds on inbound messages, KB suggestions, crawls). The send gate stops AI turns and sends as D8 requires. Consider skipping these jobs for suspended tenants with FEAT-067/071.
- `/api/v1/approval-links/open` (authFrom, not sessionFrom) still opens for a suspended tenant's member. It returns only IDs, and the decision route is refused.
- Known flake: Firefox `account.e2e.ts` stuck on "Check your email" after sign-out (CI run 156; STATE.md run 147 saw the same in `two-step.e2e.ts`). It is unrelated to this diff.

## RTM

Test ref appended to DSH-06, DSH-04, AUTH-03, AUTH-02 and NFR-05 (each partial, as the design's `> Implements:` line).

`node scripts/check-rtm.mjs FEAT-070 --stage verify`: `RTM check passed (FEAT-070).`

## CI

GitHub CI run 157 (`workflow_dispatch`, attempt 1) at `3e7af4d`, 2026-12-01: all 11 jobs green. Every E2E browser (chromium, firefox, webkit) passed 112 tests, including `operator-console.e2e.ts`. The run also covers the integration suites with coverage (LocalStack included), dependency scanning, Terraform validate/test/tflint, the build and widget budget, and the fast eval. Earlier runs: 155 at `bd39df9` (Findings 1–2) and 156 at `84cf8bb` (Finding 3, plus the known Firefox flake).
