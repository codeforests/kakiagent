# Handoff: FEAT-063 — Support access grants
Branch: feat/FEAT-063-support-access · PR: https://github.com/codeforests/kakiagent/pull/84 · Updated: 2026-12-01 by verify
Stage done: verify (accepted), status accepted
Next: orchestrating session squash-merges PR #84; then design FEAT-010 — kickoff: "Design FEAT-010. Branch feat/FEAT-010-<slug> (create it from main). Read docs/build/STATE.md, then run .claude/skills/feature-stage/SKILL.md, stage design."

## What the next stage needs
- Verify fix D17 (decision row 77): a suspended tenant answers 409 `tenant_suspended` to every `support/*` read and the session read (`support-ops.ts` `openSession`); the operator console closes the view.
- A table added to a support area needs both the SELECT grant to `app_operator` and a RESTRICTIVE `support_read` policy (0064), never the grant alone.
- Report: `acceptance-report.md` (findings 2–3 are non-blocking follow-ups).

## Left to CI or later
- Nothing: E2E, axe and the LocalStack suites ran in GitHub CI (see the report's CI section).

## Pending for Ken
- M5 log review: D1, D2, D5 (design), D13–D16 (build), D17 (verify, row 77); mockup unreviewed (D10).

## Token use (build UI, 2026-12-01; `/mnt/project-files` absent, so recorded here)
- ~70 tool calls; context from ~85k to ~200k (≈115k new): STATE + skill (~12k), code-map Dashboard (~5k), dashboard export page and parts read as the pattern (~8k), contracts by range (~10k), operator tenant page + dialogs + api read whole (~12k), the FEAT-070 E2E read as the template (~6k), own writes (~45k: two pages, two libs + tests, E2E, CSS), one stubbed-API Playwright run (~4k, caught a tab bug).
- Compared with backend build (≈130k) and design (≈80k): smaller than backend, as expected; the operator console's lack of shared CSS (tabs, banner) cost a copy.
- Saves next time: a code-map line for the operator console's step-up dialog pattern (`useTenantAction` in `tenant-dialogs.tsx`) and for the E2E operator sign-in helpers (now duplicated in two specs; a shared helper in `e2e/tests/support.ts` would save ~3k).
- Modern Web Guidance: skill listed (y); the pinned CLI search was refused by the permission classifier; 0 searches, 0 guides, no changes; ~0.5k tokens.

## Token use (verify, 2026-12-01; `/mnt/project-files` absent, so recorded here)
- ~55 tool calls; context from ~85k to ~165k (≈80k new): STATE + skill (~12k), design (~7k), migration 0064 (~6k), RLS test diff (~8k), sessions/support-ops/grants/API reads (~15k), the catalogue sweep (~2k), check logs (~3k), own writes (report, fix, tests ~15k).
- Compared with build backend (≈130k), build UI (≈115k) and design (≈80k): about as much as design; FEAT-070 verify was similar.
- Saves next time: run the long local checks as two background batches from the start (the first batch hit the 10-minute background limit).
