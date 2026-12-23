# Handoff: FEAT-071 — Abuse protection and spend alerts
Branch: feat/FEAT-071-abuse-protection · PR: https://github.com/codeforests/kakiagent/pull/91 (draft) · Updated: 2026-12-23 by build (rework R1)
Stage done: build (rework R1: F4 fixed)
Next: verify (re-verify R1) — kickoff: "Verify FEAT-071 (re-verify R1) on branch feat/FEAT-071-abuse-protection. Read docs/build/STATE.md, then run .claude/skills/feature-stage/SKILL.md, stage verify."

## What the next stage needs
- R1 DONE (tasks.md R1 evidence): scrollWidth 596 → 375 on the stubbed `/alerts` render; `/audit` 375. Original note: add `position: relative` to `.table-scroll` in `apps/operator/src/app.css` (~line 542). Cause: absolutely positioned `.sr-only` spans in table cells escape the scroll region, so the Alerts page is 590 px wide at 375 px (CI run 169, Chromium and WebKit; Firefox passed). Reproduced and fix confirmed with a stubbed-API render of the built console (scrollWidth 595 → 375).
- Check it the same way: build the console, render `/alerts` at 375 × 5000 with `/ops/v1/me` and `/ops/v1/alerts` stubbed (two open alerts), assert `scrollWidth` ≤ 375; also `/audit` still fine.
- Verify already corrected two test-only bugs (E2E setup column `target_tenant_id`; Valkey limiter int test `resetMs`/`peek`) and added an AC-6 test; all other checks pass. No other production change is needed.
- Then: re-verify (fresh verify thread) runs CI once; on green, sets `tasks.md` to accepted, flips the report verdict, updates STATE.md (still pre-verify on this branch) and merges under the M5 rule.

## Left to CI or later
- The E2E steps after `abuse-limits.e2e.ts:208` (filter, acknowledge, Acknowledged view, second axe) haven't run yet.
- Live WAF rules and SES alert email at MD.

## Pending for Ken
- Non-blocking review: D3, D4, D6 and the T8 deviations (decision-log rows 116–121; pending-actions.md).
