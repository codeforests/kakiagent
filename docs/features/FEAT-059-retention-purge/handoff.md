# Handoff: FEAT-059 — Retention settings and purge job
Branch: feat/FEAT-059-retention-purge · PR: https://github.com/codeforests/kakiagent/pull/80 (draft) · Updated: 2026-11-30 by build (UI)
Stage done: build (T1–T7 of 7)
Next: verify — kickoff: "Verify FEAT-059 on branch feat/FEAT-059-retention-purge. Read docs/build/STATE.md, then run .claude/skills/feature-stage/SKILL.md, stage verify."

## What the next stage needs
- UI: `apps/dashboard/src/pages/retention-parts.tsx` `RetentionCard` (between Data requests and Documents on `/settings/privacy`, `id="retention"`), `lib/retention.ts` (+ test), API methods `retentionSettings`/`retentionPreview`/`saveRetention` in `lib/api.ts`, audit words in `lib/audit.ts`, CSS block "FEAT-059" in `app.css`.
- Save flow: equal/longer → PUT; shorter → `ConfirmDialog` with preview counts → `useReauthGuard().guard(PUT)`. 409 `state_changed` → "Someone else changed this" + Reload; other errors → "We couldn't save…". Re-auth cancelled → nothing shown.
- Backend: routes, contracts and audit events as in the design §3; backend deviations in tasks.md "Backend notes"; UI details in "UI notes".
- Full local checks passed at the T7 commit (format, lint incl. RTM, typecheck, test 2011/2011). `node scripts/check-rtm.mjs FEAT-059` passes.

## Left to CI or later
- E2E `e2e/tests/retention.e2e.ts` (defaults, lengthen, shorten with confirm + re-auth, hosted notice periods, audit row, Agent no-access; axe 1440 and 375 × 5000): never run locally (no stack). First CI run may need selector fixes.
- Governance `anchors.int.test.ts` (S3) and terraform fmt/validate: CI.
- Coverage runs (`pnpm --filter <pkg> test:coverage`) for db, governance, api, scheduler-worker, agent-worker, dashboard: verify stage.

## Pending for Ken
- None blocking (D1–D12 in the M5 decision log; the mockup was not reviewed, D11).

## Token use (/mnt/project-files missing, so noted here)
- Build (backend): ~75 tool calls, ~150k new context (details in git history of this file).
- Build (UI): ~40 tool calls, roughly 70k new context: reading the privacy page, DSR card and `ConfirmDialog`/reauth patterns (~20k), the E2E patterns from `data-requests.e2e.ts`/`privacy.e2e.ts` (~12k), writing card, lib, tests and spec (~20k), checks (~5k). One fix round (draft type `RetentionMonths`; design-tokens needed a build in a fresh clone). Smaller than FEAT-061's UI build (one card, no new pages). Modern Web Guidance: skill listed, but the pinned `pnpx` search was refused by the command sandbox; no guides read, ~0 tokens.
