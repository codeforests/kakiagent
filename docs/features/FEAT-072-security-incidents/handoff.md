# Handoff: FEAT-072 — Security incident register and tenant notifications
Branch: feat/FEAT-072-security-incidents · PR: https://github.com/codeforests/kakiagent/pull/92 · Updated: 2026-12-24 by build (R1)
Stage done: build (R1 of R1)
Next: verify — kickoff: "Verify FEAT-072 (re-verify after rework R1) on branch feat/FEAT-072-security-incidents. Read docs/build/STATE.md, then run .claude/skills/feature-stage/SKILL.md, stage verify."

## What the next stage needs
- R1 only touched `apps/operator/src/pages/incident.tsx`: new `useFocusAfterCommit()` hook replaces the four `requestAnimationFrame` focus calls (close dialog → title, notice queued → its notice button or Businesses heading, assessment save/cancel → Edit assessment). No spec changes.
- Operator typecheck, unit tests and eslint pass locally. One CI run on this head covers `incidents.e2e.ts` in all three browsers (R1's Done when).
- Also watch `retention.e2e.ts:125` in WebKit (failed once in run 173, untouched by this PR, passed in 172).
- Earlier verify work (api test for AC-3/5/8, 90 s mail wait) is already on the branch; the RTM Test ref is in place.

## Left to CI or later
- Live SES delivery and alarm wiring at MD.

## Pending for Ken
- Non-blocking review: decision-log rows 123–127 (D2 email only, D3/D8 12-hour alert, D6 no retention purge).
- Tabletop test of the incident runbook before pilot go-live (GOV-10 stays partial until recorded).
