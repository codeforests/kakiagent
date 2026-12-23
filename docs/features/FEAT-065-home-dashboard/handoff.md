# Handoff: FEAT-065 — Home dashboard: KPIs, "Needs you", KB health
Branch: feat/FEAT-065-home-dashboard · PR: https://github.com/codeforests/kakiagent/pull/89 · Updated: 2026-12-23 by verify
Stage done: verify (accepted)
Next: design FEAT-066 — kickoff: "Design FEAT-066 on branch feat/FEAT-066-analytics. Read docs/build/STATE.md, then run .claude/skills/feature-stage/SKILL.md, stage design."

## What the next stage needs
- Acceptance report: `acceptance-report.md` (AC-1..AC-10 pass; one E2E correction for unlimited meters, `14f4a68`).
- FEAT-066 may move Home's live counts onto its rollups (design D1, §8); `homeMetrics` in `@kaki/analytics` returns raw counts for reuse.
- AGT-15 must write `thumbs_down` corrections for the AI-resolution clause.

## Left to CI or later
- Nothing: GitHub CI run 166 at `14f4a68` all green.

## Pending for Ken
- Non-blocking: D1, D3, D6 at his next decision-log review (rows 102–107; pending-actions.md).
