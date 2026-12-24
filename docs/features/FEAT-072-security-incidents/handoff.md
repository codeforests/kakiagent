# Handoff: FEAT-072 — Security incident register and tenant notifications
Branch: feat/FEAT-072-security-incidents · PR: https://github.com/codeforests/kakiagent/pull/92 · Updated: 2026-12-24 by verify
Stage done: verify (rework R1)
Next: build (R1) — kickoff: "Build FEAT-072 (rework R1) on branch feat/FEAT-072-security-incidents. Read docs/build/STATE.md, then run .claude/skills/feature-stage/SKILL.md, stage build."

## What the next stage needs
- Only task: R1 at the end of `tasks.md`. `incident.tsx` focuses with `requestAnimationFrame` right after `setEditing(false)`; the frame can beat React's commit, so `editRef.current` is null (Firefox, CI run 173, `incidents.e2e.ts:180`). Move focus into an effect that runs after the commit (e.g. a `returnFocus` ref set in `onSuccess`/`stopEdit`, consumed in `useEffect(..., [editing])`). Same pattern at ~240 (title) and ~296 (businesses).
- Don't change the E2E spec's focus assertions; they are AC-12.
- Verify already added: one api test (AC-3/5/8 clauses) and a 90 s mail wait in `incidents.e2e.ts` (`emailWithSubject(..., tries)`).
- After R1, re-verify (fresh session) runs one CI run; also watch `retention.e2e.ts:125` in WebKit (failed once in run 173, untouched by this PR, passed in 172).

## Left to CI or later
- Live SES delivery and alarm wiring at MD.

## Pending for Ken
- Non-blocking review: decision-log rows 123–127 (D2 email only, D3/D8 12-hour alert, D6 no retention purge).
- Tabletop test of the incident runbook before pilot go-live (GOV-10 stays partial until recorded).
