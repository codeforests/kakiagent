# Handoff: FEAT-072 — Security incident register and tenant notifications
Branch: feat/FEAT-072-security-incidents · PR: https://github.com/codeforests/kakiagent/pull/92 · Updated: 2026-12-24 by verify (re-verify R1)
Stage done: verify (accepted after rework R1)
Next: merge (M5 autonomous run: squash once CI is green), then design FEAT-073 — kickoff: "Design FEAT-073 on branch feat/FEAT-073-<slug>. Read docs/build/STATE.md, then run .claude/skills/feature-stage/SKILL.md, stage design."

## What the next stage needs
- R1's `useFocusAfterCommit()` in `apps/operator/src/pages/incident.tsx` is the pattern for returning focus after a state change that mounts the target (not a bare rAF).
- FEAT-073 design adds the FEAT-072 merge row to `docs/build/m5-decision-log.md`.

## Left to CI or later
- CI run 174 at `7171f31`: everything this PR touches is green. Three date-dependent tests (business-profile E2E, language-hours.int, escalation.int) fail on any SG public holiday; their failed jobs are re-run after 26 Dec 00:00 SGT. Live SES delivery and alarm wiring at MD.

## Pending for Ken
- Non-blocking review: decision-log rows 123–127 (D2 email only, D3/D8 12-hour alert, D6 no retention purge).
- Tabletop test of the incident runbook before pilot go-live (GOV-10 stays partial until recorded).
- Holiday-safe dates in the three tests above (pending actions; now blocks every CI run on a public holiday).
