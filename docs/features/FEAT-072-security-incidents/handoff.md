# Handoff: FEAT-072 — Security incident register and tenant notifications
Branch: feat/FEAT-072-security-incidents · PR: https://github.com/codeforests/kakiagent/pull/92 · Updated: 2026-12-24 by verify
Stage done: verify (accepted locally; GitHub CI recorded in acceptance-report.md § CI)
Next: merge (orchestrating session, M5 rule), then "Design FEAT-073" — kickoff: "Design FEAT-073. Branch feat/FEAT-073-<slug> (create it from main). Read docs/build/STATE.md, then run .claude/skills/feature-stage/SKILL.md, stage design."

## What the next stage needs
- FEAT-073 design should add the FEAT-072 merge row to `docs/build/m5-decision-log.md`.
- Verify added one api test (AC-3 404, AC-5 possible → 409, AC-8 valid breach close); no production change.
- Observation, no rework: a notice is "sent" once any recipient accepts it; failed co-recipients aren't retried.

## Left to CI or later
- E2E `incidents.e2e.ts` (three browsers), terraform test, and the S3-container suites (anchors, tenant-purge, uploads): GitHub CI.
- Live SES delivery and alarm wiring at MD.

## Pending for Ken
- Non-blocking review: decision-log rows 123–127 (D2 email only, D3/D8 12-hour alert, D6 no retention purge).
- Tabletop test of the incident runbook before pilot go-live (GOV-10 stays partial until recorded).
