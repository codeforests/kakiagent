# Handoff: FEAT-070 — Operator console
Branch: feat/FEAT-070-operator-console · PR: none · Updated: 2026-12-01 by build (backend)
Stage done: build (T1–T5 of 9; backend complete)
Next: build (UI, T6–T9) — kickoff: "Build FEAT-070 (UI) on branch feat/FEAT-070-operator-console. Read docs/build/STATE.md, then run .claude/skills/feature-stage/SKILL.md, stage build."

## What the next stage needs
- Routes: `/ops/v1/*` exactly as design §3 (`apps/api/src/operator.ts`). Contracts in `@kaki/contracts` section "Operator API": `OperatorMe`, `OpsVerifyResult`, `OpsEnrolStart`, `OpsRecoveryCodes`, `OpsChallengeResult`, `OpsStepUpResult`, `OpsTenantPage`/`OpsTenantRow`/`OpsTenantDetail`/`OpsTenantQuery`, `OpsPlanBody`, `OpsSuspendBody`, `OpsUnsuspendBody`, `OpsAuditPage`/`OpsAuditQuery`, `OpsOperatorList`, `OpsErrorBody`, `OPS_ERRORS`, `OPS_AUDIT_ACTIONS`, `SUSPEND_REASONS`, `PLAN_TIERS`, `PLAN_STATES`.
- Error statuses: 400 `bad_request`/`link_invalid`/`code_invalid` (`attemptsLeft`), 401 `unauthenticated` (no cookie) / `expired` (cookie cleared), 403 `two_step_required`/`step_up_required`, 409 `wrong_state`/`same_plan`/`already_suspended`/`not_suspended`, 423 `locked` (`until`), 429 `rate_limited`, 404 `not_found`. A foreign `Origin` on a write gets 403 `forbidden`.
- `/auth/link` always answers 202 `{}`; `/auth/verify` sets `kaki_ops` (Path=/ops/v1, SameSite=Strict) and returns `{ state: 'enrol' | 'challenge' }`. Every write route returns the fresh `OpsTenantDetail`.
- Dashboard (T8): tenant routes answer 403 `{ error: 'tenant_suspended' }`; `/api/v1/me` still answers with `tenant.status`. Realtime closes with code `TENANT_SUSPENDED_CLOSE` (4403), reason `tenant_suspended` (contracts), on connect and when an operator suspends. Tenant chain events: `plan.changed` `{ from, to }`, `tenant.suspended` `{ reason }`, `tenant.unsuspended` `{}`, actor type `operator` (actorRef = operator ID, not a user: show "KakiAgent").
- Dev operator `operator@kakiagent.test` (seeded by `db:setup`, enrols on first sign-in); the link arrives in Mailpit and opens `OPERATOR_CONSOLE_URL/verify#token=…` (default http://localhost:5174). The TOTP issuer is "KakiAgent operators".
- Local env: rerun `node scripts/gen-local-env.mjs` (adds `OPERATOR_LINK_SECRET`, `OPERATOR_CONSOLE_URL`, `OPERATOR_DATABASE_URL` to `apps/api/.env`).
- Deviation: `ops_tenant_names(uuid[])` added to 0063 for the audit page's tenant names (see tasks T5 notes).

## Left to CI or later
- `terraform validate`/`terraform test` (registry unreachable here; fmt passes). `uploads.int.test.ts` S3 presigner needs LocalStack (CI).
- E2E `operator-console.e2e.ts` and axe (T9, verify stage's GitHub CI).
- MD (Ken): the console's own hostname (prod `OPERATOR_CONSOLE_URL` = public URL until then) and any WAF IP allow-list for `/ops/v1` (design §8).

## Pending for Ken
- Decision log rows 50–60 (FEAT-070 D1–D16) for review; none blocks the build. Mockup not reviewed (D14).

## Token use (build backend session 2, T4–T5, 2026-12-01)
- About 75 tool calls. New context mostly on reading 0063 + contracts' operator section (~12k), auth/app/realtime/gate/identity sessions (~14k), test setups (~6k), writing read/write/operator.ts and three test files (~25k output). One full api integration run (~4 min wall time).
- Would save more: a code-map line saying publishes go after commit through `deps.publisher` (searched for it), and that `withTenant` RLS on `tenants` has no role list (checked 0001).
