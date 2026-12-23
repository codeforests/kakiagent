# Handoff: FEAT-071 — Abuse protection and spend alerts
Branch: feat/FEAT-071-abuse-protection · PR: https://github.com/codeforests/kakiagent/pull/91 · Updated: 2026-12-23 by verify
Stage done: verify (accepted)
Next: merge PR #91 (M5 autonomous run), then FEAT-072 design — kickoff: "Design FEAT-072. Branch feat/FEAT-072-incidents (create it from main). Read docs/build/STATE.md, then run .claude/skills/feature-stage/SKILL.md, stage design."

## What the next stage needs
- FEAT-072's design adds the FEAT-071 merge row to `docs/build/m5-decision-log.md`.
- Verify added one test (`abuse-spend.int`: US$1 floor, 10-day baseline); no production code changed.

## Left to CI or later
- Live WAF rules and SES alert email at MD; Bot Control with `profile = "full"`.
- governance `anchors`/`tenant-purge` and api `uploads.int` need containers; run in CI.

## Pending for Ken
- Non-blocking review: D3, D4, D6 and the T8 deviations (decision-log rows 116–121; pending-actions.md).
