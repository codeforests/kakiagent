# Tasks: FEAT-063 — Support access grants

> Executes: [technical-design.md](technical-design.md) (screens: [ui-design.md](ui-design.md))
> Status: developer-done · Last updated: 2026-12-01 (build, UI)

- [x] T1 — Schema: `0064_support_access.sql` + Drizzle (`support_grants`, `support_sessions` with checks and indexes, forced RLS + `tenant_isolation`, `TENANT_SCOPED_TABLES`); dashboard and operator grants of §4; NOLOGIN `kaki_support_check` with `support_access_open(tenant, area)`; RESTRICTIVE `support_read` policies on the area tables; `ops_support_state(tenant, operator)` owned by `kaki_ops_read`; `operator_audit_action_ck` with the three new actions; `withSupport` in `packages/db/src/client.ts` (design §4, §5.2; AC-3, AC-8)
      Done when: `scripts/test-env.sh pnpm --filter @kaki/db test:integration` passes with the two tables in the RLS suite and a new `support access (FEAT-063)` block: as `app_operator` with the tenant set, each content table returns 0 rows with no session, rows of the granted area only with an open session, 0 rows for another tenant, another operator's session, an ended / idle (last_seen 31 min ago) / revoked / expired grant, a revoked operator session, and an ungranted area; INSERT/UPDATE/DELETE on a content table is refused; `app_dashboard` cannot EXECUTE `support_access_open`.
- [x] T2 — Contracts: section "Support access" (§3: constants, `SupportGrant`, `SupportAccessView`, `SupportSession`, bodies, error codes, `Me.supportAccess`, `OpsTenantDetail.support`, `OPS_AUDIT_ACTIONS` additions) (design §3; AC-8)
      Done when: `pnpm --filter @kaki/contracts test` passes (body round-trips, hours/areas/note limits, `OPS_AUDIT_ACTIONS` equals the check list read from 0064).
- [x] T3 — Grants and sessions: `packages/identity/src/support/` (`grants.ts`, `sessions.ts`) exported as `@kaki/identity/support`; operator sign-out and sign-out everywhere close open support sessions; kb `supportKb` context and the widened `listFacts`/`listSources` parameter (design §5.1, §5.3; AC-1, AC-2, AC-5, AC-6)
      Done when: `scripts/test-env.sh pnpm --filter @kaki/identity test:integration` passes with cases for create (lock, `grant_exists`, chain entry without the note), revoke (sessions ended, `not_active`), start (bind, `grant_in_use`, `no_grant`, `tenant_suspended`, reuse of an open session), state (each end reason, audited once), sign-out closing sessions; `pnpm --filter @kaki/kb typecheck` passes.
- [x] T4 — Registries: `DSR_STORES`, `RETENTION_STORES`, `EXPORT_STORES` entries (design §4 Registries; AC-8)
      Done when: `pnpm --filter @kaki/governance test` and its export integration test pass (export CSVs without operator IDs).
- [x] T5 — API: `apps/api/src/support-access.ts` (dashboard routes, `/me.supportAccess`, Owner check, `requireReauth`) and `apps/api/src/support-ops.ts` (operator session routes, `support/*` reads in `withSupport` with per-read audit); `GET /ops/v1/tenants/:id` adds `support` (design §5.3–§5.5; AC-1, AC-2, AC-4, AC-5, AC-6, AC-7)
      Done when: `scripts/test-env.sh pnpm --filter @kaki/api test:integration` passes with a support-access suite: grant with/without re-auth, Admin 403, revoke, `/me` for an Agent; operator start with/without step-up, list/thread/earlier messages/facts/sources, `area_not_granted`, `support_ended` after revoke, expiry and End session; one `operator_audit` row and one chain entry per read; `verifyChain` passes at the end.

## Build session 2 (UI)

- [x] T6 — Dashboard: SCR-APP-052 `pages/support-access.tsx` + `lib/support-access.ts` at `/settings/support-access` (grant dialog with `useReauthGuard`, revoke confirm, history, sessions), Settings row (Owner), the support banner in `shell/banners.tsx`, `lib/audit.ts` texts for the five events (ui-design.md; AC-7, AC-9)
      Done when: `pnpm --filter @kaki/dashboard test` (unit: grant validation, state and end-reason texts, banner text) and `pnpm --filter @kaki/dashboard typecheck` pass.
- [x] T7 — Operator console: SCR-OPS-003 Support access card (open session with step-up), SCR-OPS-004 `pages/support.tsx` (tabs Conversations and Knowledge, conversation read view, `parts/support-banner.tsx`, ended state) (ui-design.md; AC-4, AC-9)
      Done when: `pnpm --filter @kaki/operator test` and typecheck pass.
- [x] T8 — E2E `e2e/support-access.e2e.ts`: Owner grants (re-auth) and sees the banner; operator (dev seed, through Mailpit and TOTP) opens a session, reads a conversation and facts; Owner revokes; operator sees "Support access ended"; axe at 1440 and 375 on SCR-APP-052 and SCR-OPS-004 (AC-9)
      Done when: the spec typechecks and lints. Note: runs in the verify stage's GitHub CI (no Docker here). Inputs must not depend on the time of day (STATE.md).
- [x] T9 — Verify: full `pnpm lint`, `pnpm typecheck`, `pnpm test`; `node scripts/check-rtm.mjs FEAT-063`; status `developer-done`
      Done when: all pass; Verification evidence below has one bullet per AC.

## Build notes (backend session, 2026-12-01)

- T1: the FEAT-070 test "app_operator cannot read %s" no longer lists `conversations`, `messages`, `facts`: they are now SELECT-granted behind the restrictive `support_read` policy, and the new `support access (FEAT-063)` block proves 0 rows without an open session (stronger than the old permission check for these tables, not weaker). D13/D14 recorded (decision log rows 73–74). `ops_open_support_sessions()` added for sign-out.
- T5: `apps/operator/src/lib/audit.ts` got texts and a "Support access" filter group for the three new `OPS_AUDIT_ACTIONS` (its test requires one per code); the UI session owns the final wording. `Me.supportAccess` defaults to null and `OpsTenantDetail.support` is optional in the contract (older fixtures parse); the api always sends both.
- Not run here: `governance` `anchors.int.test.ts` and `api` `uploads.int.test.ts` (need LocalStack S3 via Docker; unrelated). The rest of the api integration suite passed (50 of 51 files). E2E and renders: verify stage's CI.

## Build notes (UI session, 2026-12-01)

- T6: `pages/support-access.tsx` + `lib/support-access.ts` (unit tests `lib/support-access.test.ts`), Settings row (Owner only, `owner` flag), `useSupportBanner` (#4) in `shell/banners.tsx` from `/me.supportAccess` (Owner gets "Manage", not on the page itself), `.banner--info` in app.css, five `support.*` texts in `lib/audit.ts`. Grant: `useReauthGuard`; 409 `grant_exists` → info alert in the dialog + refresh; revoke 409 `not_active`/404 → toast "Access had already ended." Focus: h1 after grant/revoke, trigger on cancel.
- T7: `pages/tenant-support.tsx` (card; step-up dialog only when `stepUpFresh` is false or the server answers `step_up_required`; 409s inline), `pages/support.tsx` (layout + tabs + conversations + conversation + knowledge; ended state on any `support_ended`, session re-read every 30 s), `parts/support-banner.tsx`, `lib/support.ts` (+ tests), routes in `router.tsx`, banner/tabs/thread CSS copied into the console's app.css. D15, D16 (decision log rows 75–76).
- Stubbed-API Playwright (Chromium, operator console, not committed): SCR-OPS-004 list, conversation, knowledge and ended state axe-clean at 1440 and 375 × 5000, no horizontal scroll; it caught the Conversations tab not being current on a conversation page (fixed in T8's commit).
- Modern Web Guidance: `pnpx modern-web-guidance@1.0.1 search` was refused by the session's permission classifier (as in design); no guide used.
- T9: `pnpm format:check`, `pnpm lint`, `pnpm typecheck`, `pnpm test` (204 files, 2119 tests) and `node scripts/check-rtm.mjs FEAT-063` all pass. E2E `support-access.e2e.ts` and axe on SCR-APP-052 run in the verify stage's GitHub CI (no Docker here).

## Verification evidence

- AC-1: `apps/api/test/support-access.int.test.ts` "grants only with a fresh re-auth…" (403 `reauth_required`, nothing written; Admin/Agent 403; 400 shapes; 409 `grant_exists`; chain `{ areas, hours }` without the note); `packages/identity/test/support.int.test.ts` grants block (concurrent grants leave one live).
- AC-2: api "every member sees the banner state… revoke…" and "a revoked session answers support_ended…"; identity "ends a revoked/expired session once, in both logs".
- AC-3: `packages/db/test/rls.int.test.ts` `support access (FEAT-063)`: 0 rows without a session, granted area only, other tenant/operator, ended/idle/revoked/expired/revoked- or expired-console-session/bound-to-another all 0 rows, no INSERT/UPDATE/DELETE, functions executable by `app_operator` only.
- AC-4: api "needs step-up and a grant; binds to one operator; refuses a suspended tenant", "reads the granted areas…", "reads facts and sources under a knowledge grant…".
- AC-5: api "End session… sign-out…", the idle/expired/revoked cases; identity "sign-out closes this console session's support sessions; everywhere closes all".
- AC-6: api "reads the granted areas… each read audited once in both logs" (4 reads → +4 chain, +4 operator audit; no filter text) and `verifyChain` ok at the end of the End/sign-out case.
- AC-7: api `/me.supportAccess` (null → live → `inUse` → null) and `GET /support-access` history with the session ended `revoked` (D13). Audit texts: UI session (T6).
- AC-8: `TENANT_SCOPED_TABLES` + RLS suite (schema guard passes); governance registries unit tests; `export-build.int.test.ts` support CSVs without operator IDs; contracts test reads 0064 for `OPS_AUDIT_ACTIONS`, areas and end reasons.
- AC-7 (audit texts): `apps/dashboard/src/lib/audit.ts` `support.*`; E2E checks "Support access granted"/"revoked" on the Audit log.
- AC-9: `e2e/tests/support-access.e2e.ts` (CI): grant with validation + re-auth, banner, operator step-up and reads, "Viewing now", revoke, ended state; axe at 1440 and 375 × 5000 on SCR-APP-052 and SCR-OPS-003/004.
