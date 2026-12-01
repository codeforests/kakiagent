# Handoff: FEAT-063 — Support access grants
Branch: feat/FEAT-063-support-access · PR: https://github.com/codeforests/kakiagent/pull/84 (draft) · Updated: 2026-12-01 by build (UI)
Stage done: build (T1–T9 of 9), status developer-done
Next: verify — kickoff: "Verify FEAT-063 on branch feat/FEAT-063-support-access. Read docs/build/STATE.md, then run .claude/skills/feature-stage/SKILL.md, stage verify."

## What the next stage needs
- Dashboard: `/settings/support-access` (`pages/support-access.tsx`, `lib/support-access.ts`), Settings row for Owners only, banner #4 `useSupportBanner` in `shell/banners.tsx` (`data-testid="support-banner"`), five `support.*` audit texts.
- Operator: Support access card on SCR-OPS-003 (`pages/tenant-support.tsx`), SCR-OPS-004 under `/tenants/:id/support` (index = Conversations, `/knowledge`, `/conversations/:cid`; `pages/support.tsx`, `parts/support-banner.tsx`, `lib/support.ts`).
- UI build decisions D15 (Knowledge route; "Visitor"/subject as Contact) and D16 (one audit link; dashboard time style), decision log rows 75–76. Backend D13/D14 rows 73–74.
- E2E `e2e/tests/support-access.e2e.ts` creates its own conversation (SQL) and FAQ fact (API), revokes any live bakery grant before and after, enrols the dev operator afresh (like `operator-console.e2e.ts`, which it shares the operator with; workers = 1, so no overlap). It ages the operator step-up so the code dialog shows.
- Local checks at build end: format, lint, typecheck, test (204 files / 2119 tests), `check-rtm FEAT-063` all PASS.

## Left to CI or later
- E2E + axe for SCR-APP-052, banner and SCR-OPS-003/004 (no Docker here). SCR-OPS-004 was axe-checked with a stubbed API (clean at 1440 and 375 × 5000); the dashboard page was not rendered locally.
- `governance` `anchors.int.test.ts`, `api` `uploads.int.test.ts` (LocalStack; unrelated) not run in build.

## Pending for Ken
- None blocking. M5 log review: D1, D2, D5 (design), D13–D16 (build, rows 73–76); mockup unreviewed (D10).

## Token use (build UI, 2026-12-01; `/mnt/project-files` absent, so recorded here)
- ~70 tool calls; context from ~85k to ~200k (≈115k new): STATE + skill (~12k), code-map Dashboard (~5k), dashboard export page and parts read as the pattern (~8k), contracts by range (~10k), operator tenant page + dialogs + api read whole (~12k), the FEAT-070 E2E read as the template (~6k), own writes (~45k: two pages, two libs + tests, E2E, CSS), one stubbed-API Playwright run (~4k, caught a tab bug).
- Compared with backend build (≈130k) and design (≈80k): smaller than backend, as expected; the operator console's lack of shared CSS (tabs, banner) cost a copy.
- Saves next time: a code-map line for the operator console's step-up dialog pattern (`useTenantAction` in `tenant-dialogs.tsx`) and for the E2E operator sign-in helpers (now duplicated in two specs; a shared helper in `e2e/tests/support.ts` would save ~3k).
- Modern Web Guidance: skill listed (y); the pinned CLI search was refused by the permission classifier; 0 searches, 0 guides, no changes; ~0.5k tokens.
