# Tasks: FEAT-063 — Support access grants

> Executes: [technical-design.md](technical-design.md) (screens: [ui-design.md](ui-design.md))
> Status: designed · Last updated: 2026-12-01 (design)

- [x] T1 — Schema: `0064_support_access.sql` + Drizzle (`support_grants`, `support_sessions` with checks and indexes, forced RLS + `tenant_isolation`, `TENANT_SCOPED_TABLES`); dashboard and operator grants of §4; NOLOGIN `kaki_support_check` with `support_access_open(tenant, area)`; RESTRICTIVE `support_read` policies on the area tables; `ops_support_state(tenant, operator)` owned by `kaki_ops_read`; `operator_audit_action_ck` with the three new actions; `withSupport` in `packages/db/src/client.ts` (design §4, §5.2; AC-3, AC-8)
      Done when: `scripts/test-env.sh pnpm --filter @kaki/db test:integration` passes with the two tables in the RLS suite and a new `support access (FEAT-063)` block: as `app_operator` with the tenant set, each content table returns 0 rows with no session, rows of the granted area only with an open session, 0 rows for another tenant, another operator's session, an ended / idle (last_seen 31 min ago) / revoked / expired grant, a revoked operator session, and an ungranted area; INSERT/UPDATE/DELETE on a content table is refused; `app_dashboard` cannot EXECUTE `support_access_open`.
- [x] T2 — Contracts: section "Support access" (§3: constants, `SupportGrant`, `SupportAccessView`, `SupportSession`, bodies, error codes, `Me.supportAccess`, `OpsTenantDetail.support`, `OPS_AUDIT_ACTIONS` additions) (design §3; AC-8)
      Done when: `pnpm --filter @kaki/contracts test` passes (body round-trips, hours/areas/note limits, `OPS_AUDIT_ACTIONS` equals the check list read from 0064).
- [x] T3 — Grants and sessions: `packages/identity/src/support/` (`grants.ts`, `sessions.ts`) exported as `@kaki/identity/support`; operator sign-out and sign-out everywhere close open support sessions; kb `supportKb` context and the widened `listFacts`/`listSources` parameter (design §5.1, §5.3; AC-1, AC-2, AC-5, AC-6)
      Done when: `scripts/test-env.sh pnpm --filter @kaki/identity test:integration` passes with cases for create (lock, `grant_exists`, chain entry without the note), revoke (sessions ended, `not_active`), start (bind, `grant_in_use`, `no_grant`, `tenant_suspended`, reuse of an open session), state (each end reason, audited once), sign-out closing sessions; `pnpm --filter @kaki/kb typecheck` passes.
- [x] T4 — Registries: `DSR_STORES`, `RETENTION_STORES`, `EXPORT_STORES` entries (design §4 Registries; AC-8)
      Done when: `pnpm --filter @kaki/governance test` and its export integration test pass (export CSVs without operator IDs).
- [ ] T5 — API: `apps/api/src/support-access.ts` (dashboard routes, `/me.supportAccess`, Owner check, `requireReauth`) and `apps/api/src/support-ops.ts` (operator session routes, `support/*` reads in `withSupport` with per-read audit); `GET /ops/v1/tenants/:id` adds `support` (design §5.3–§5.5; AC-1, AC-2, AC-4, AC-5, AC-6, AC-7)
      Done when: `scripts/test-env.sh pnpm --filter @kaki/api test:integration` passes with a support-access suite: grant with/without re-auth, Admin 403, revoke, `/me` for an Agent; operator start with/without step-up, list/thread/earlier messages/facts/sources, `area_not_granted`, `support_ended` after revoke, expiry and End session; one `operator_audit` row and one chain entry per read; `verifyChain` passes at the end.

## Build session 2 (UI)

- [ ] T6 — Dashboard: SCR-APP-052 `pages/support-access.tsx` + `lib/support-access.ts` at `/settings/support-access` (grant dialog with `useReauthGuard`, revoke confirm, history, sessions), Settings row (Owner), the support banner in `shell/banners.tsx`, `lib/audit.ts` texts for the five events (ui-design.md; AC-7, AC-9)
      Done when: `pnpm --filter @kaki/dashboard test` (unit: grant validation, state and end-reason texts, banner text) and `pnpm --filter @kaki/dashboard typecheck` pass.
- [ ] T7 — Operator console: SCR-OPS-003 Support access card (open session with step-up), SCR-OPS-004 `pages/support.tsx` (tabs Conversations and Knowledge, conversation read view, `parts/support-banner.tsx`, ended state) (ui-design.md; AC-4, AC-9)
      Done when: `pnpm --filter @kaki/operator test` and typecheck pass.
- [ ] T8 — E2E `e2e/support-access.e2e.ts`: Owner grants (re-auth) and sees the banner; operator (dev seed, through Mailpit and TOTP) opens a session, reads a conversation and facts; Owner revokes; operator sees "Support access ended"; axe at 1440 and 375 on SCR-APP-052 and SCR-OPS-004 (AC-9)
      Done when: the spec typechecks and lints. Note: runs in the verify stage's GitHub CI (no Docker here). Inputs must not depend on the time of day (STATE.md).
- [ ] T9 — Verify: full `pnpm lint`, `pnpm typecheck`, `pnpm test`; `node scripts/check-rtm.mjs FEAT-063`; status `developer-done`
      Done when: all pass; Verification evidence below has one bullet per AC.

## Verification evidence

- AC-1 … AC-9: (build fills in)
