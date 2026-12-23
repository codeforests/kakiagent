# Handoff: FEAT-067 — Plan stubs, limits, trial, downgrade preview, usage meter
Branch: feat/FEAT-067-plans-limits-usage · PR: https://github.com/codeforests/kakiagent/pull/88 · Updated: 2026-12-23 by verify
Stage done: verify (accepted)
Next: merge (orchestrating session, M5 rule), then design FEAT-065 — kickoff: "Design FEAT-065 on branch feat/FEAT-065-<slug>. Read docs/build/STATE.md, then run .claude/skills/feature-stage/SKILL.md, stage design."

## What the next stage needs
- `GET /plan` (`PlanView`) is the source for FEAT-065's Home usage meter (D12); `Meter` is in `@kaki/ui`.
- Verify added two API tests (AC-2 seats, AC-5 trial via `/me`); no code changes.

## Left to CI or later
- E2E `plan-usage.e2e.ts` and axe; `operator-console.e2e.ts` and `files.e2e.ts` re-checked in the same run (acceptance-report.md, CI).

## Pending for Ken
- Non-blocking: D1, D2, D4 at his next decision-log review (pending-actions.md).
