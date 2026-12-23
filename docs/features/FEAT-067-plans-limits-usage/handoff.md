# Handoff: FEAT-067 — Plan stubs, limits, trial, downgrade preview, usage meter
Branch: feat/FEAT-067-plans-limits-usage · PR: none · Updated: 2026-12-23 by build (backend)
Stage done: build (T1–T5 of 9)
Next: build (UI, T6–T9) — kickoff: "Build FEAT-067 (UI) on branch feat/FEAT-067-plans-limits-usage. Read docs/build/STATE.md, then run .claude/skills/feature-stage/SKILL.md, stage build."

## What the UI session needs
- Dashboard routes (`apps/api/src/plan.ts`): `GET /api/v1/plan` → `PlanView` (Owner and Admin; `canChoose` true only for the Owner), `GET /plan/downgrade` → `DowngradePreview`, `PUT /plan/downgrade` (`DowngradeSelectionBody`) → `DowngradePreview`, `POST /plan/downgrade/apply` (`DowngradeApplyBody`) → `PlanView`, `POST /plan/resume` (`ResumeBody`) → `PlanView`. Contracts are in `@kaki/contracts` "Plans and usage" (`PLAN_ERRORS`, `PlanLimitError`, `OverLimitError`, ...).
- Errors: `plan_limit` 409 {metric, limit, used, plan} on uploads, sources, retry, go-live and resume; `over_limit` 422 {metric, limit, keep}; `state_changed` 409; `no_pending_downgrade` 404 (also when nothing is pending); `invalid_selection` 400; `not_paused` 404; `source_paused` / `channel_paused` 409.
- `file_limit_reached` is gone: `add-files.tsx:116` and `add-chat.tsx:117` must switch to `plan_limit` (the files list's `fileLimit` now comes from the plan: 200 on Growth).
- `/me`: `tenant.plan` = {tier, state, trialEndsAt, pending: {to, effectiveAt} | null} (null on a new workspace until refetch; `welcome.tsx` sets it null) for banner 2.
- Operator: `PUT /ops/v1/tenants/:id/plan` now returns `PlanChangeResult` {applied, pending, detail}, so `apps/operator/src/lib/api.ts:134` must parse that (T7); `GET /tenants/:id/plan-preview?plan=` → `OpsPlanPreview`; `DELETE /tenants/:id/plan/pending` needs step-up; `OpsTenantDetail.pendingDowngrade`; operator audit `tenant.plan_changed` may carry `pending: true`.
- Chain events for `lib/audit.ts` texts: `plan.downgrade_scheduled`, `plan.downgrade_cancelled`, `plan.downgrade_choice_saved`, `plan.downgrade_applied`, `plan.source_resumed`, `plan.channel_resumed` (codes and counts only). Notification kinds `plan_usage`, `plan_downgrade_scheduled`, `plan_downgrade_applied` link to `/settings/plan`.
- API test setup for E2E ideas: `apps/api/test/plan.int.test.ts` (fresh tenant, 52 files, 2 live channels; schedule via `changePlan`). Names in `chosenBy.name` fall back to the email's local part.
- Deviations: limits live only in tenancy (`PLAN_LIMITS`); kb gets them through a `PlanGate` port (kb is below tenancy); the default selection skips sources that don't fit rather than stopping; `applyDue` reads without a row lock (the outbox zone can't lock). Paused items don't count toward usage.

## Left to CI or later
- Docker-only: `uploads.int` S3 presigner block (LocalStack), governance `anchors.int` and `tenant-purge.int` (purge catalogue). E2E `plan-usage.e2e.ts` and axe run in verify's GitHub CI.
- Full `pnpm lint` and `pnpm typecheck` pass at 2026-12-23 (after T5).

## Pending for Ken
- Non-blocking: D1, D2, D4 for his next decision-log review (pending-actions.md).
