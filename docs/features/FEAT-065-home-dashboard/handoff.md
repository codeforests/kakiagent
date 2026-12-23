# Handoff: FEAT-065 — Home dashboard: KPIs, "Needs you", KB health
Branch: feat/FEAT-065-home-dashboard · PR: https://github.com/codeforests/kakiagent/pull/89 (draft) · Updated: 2026-12-23 by build (UI)
Stage done: build (T1–T6 of 6), status developer-done
Next: verify — kickoff: "Verify FEAT-065 on branch feat/FEAT-065-home-dashboard. Read docs/build/STATE.md, then run .claude/skills/feature-stage/SKILL.md, stage verify."

## What the next stage needs
- UI: `pages/home.tsx` + `pages/home-parts.tsx`, display rules in `lib/home.ts` (unit 12/12), `['home']` invalidated in `lib/realtime.ts` (conversation, approval, reconnect); CSS block "FEAT-065" at the end of `app.css`.
- Approval kind labels reuse `headingOf`/`KIND_LABEL` ("Promise" for commitment, as the Approvals queue), not ui-design's "Commitment".
- "Needs you" count pill = escalations + approvals totals + review counts (facts to review, conflicts, open corrections).
- New tenant: when conversations are 0 in both windows every count tile's caption is "No conversations yet".
- Approval urgency = SLA within 30 min or past (backend deviation, tasks.md).
- Old Home empty state ("Your assistant is running locally") is gone; no E2E referenced it.
- Full local checks passed at the build head (format, lint, typecheck, unit 2189); integration from the backend session (tasks.md evidence).

## Left to CI or later
- `e2e/tests/home.e2e.ts` (3 tests) and its axe runs are unrun: first run is verify's GitHub CI. Watch: AC-9 relies on "Talk to a person" in the widget creating an escalation (as escalation.e2e.ts) and the Escalations tile rising by 1 within 30 s; tile clicks assume the inbox keeps `?view=closed|escalated` in the URL.

## Pending for Ken
- Non-blocking: D1, D3, D6 at his next decision-log review (rows 102–107; pending-actions.md).
