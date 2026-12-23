# Handoff: FEAT-067 — Plan stubs, limits, trial, downgrade preview, usage meter
Branch: feat/FEAT-067-plans-limits-usage · PR: https://github.com/codeforests/kakiagent/pull/88 (draft) · Updated: 2026-12-23 by build (UI)
Stage done: build (T1–T9 of 9), developer-done
Next: verify — kickoff: "Verify FEAT-067 on branch feat/FEAT-067-plans-limits-usage. Read docs/build/STATE.md, then run .claude/skills/feature-stage/SKILL.md, stage verify."

## What the next stage needs
- UI: SCR-APP-046 `pages/plan.tsx` (`/settings/plan`), `lib/plan.ts`, `pages/plan-limit-prompt.tsx` (`PlanLimitPrompt`, `PausedChip`), banner 2 in `shell/banners.tsx` (hidden on `/settings/plan` itself, where card 4 says the same), `Meter` in `@kaki/ui` (operator `FairUseMeter` wraps it). Operator: `ChangePlanDialog` preview, `PlanCard` pending items + `CancelPlanChangeDialog`.
- Deviations: (1) contracts gained `PLAN_CATALOGUE` (all three plans for the comparison card; the dashboard can't import tenancy); tenancy `plans.test.ts` fails if it drifts from `PLAN_LIMITS`/`PLAN_FEATURES`/`PLAN_FAIR_USE`. (2) Cancel plan change is one step-up `ActionDialog`, not `ConfirmDialog` then step-up. (3) "Apply now…" saves an unsaved choice first, then applies. (4) The prompt shows before the action when `GET /plan` is at the limit (button disabled with the prompt as its description) and as `role="alert"` after a 409. (5) Settings hides a group with no visible rows (Agents no longer see an empty "Plan and usage" card). (6) `eventText(code, payload)` words the plan events' counts; `@kaki/ui` has no test script, so `meterLevel` is tested from `apps/dashboard/src/lib/plan.test.ts`.
- Paused chips come from `PlanView.paused` (Source and ChannelItem have no paused field), so only Owners/Admins see them.
- Stubbed-API Playwright run of SCR-APP-046 (Owner, pending + paused) at 1440 and 375 × 5000: axe clean; banner, live totals, over text and disabled Save checked. The operator dialog and the real flow were not rendered here.

## Left to CI or later
- E2E `e2e/tests/plan-usage.e2e.ts` (new; drives the operator console, inserts 52 own file sources on the second tenant, restores in `afterEach`) and its axe checks: never run (no stack here). Also re-check `operator-console.e2e.ts` (Change plan dialog now shows a preview) and `files.e2e.ts` (Add files texts).
- Docker-only from backend: `uploads.int` S3 presigner block, governance `anchors.int`, `tenant-purge.int`.
- Local full checks passed 2026-12-23: format:check, lint, typecheck, test (211 files, 2,175 tests); `check-rtm FEAT-067` passed.

## Pending for Ken
- Non-blocking: D1, D2, D4 for his next decision-log review (pending-actions.md).
