# Handoff: FEAT-065 — Home dashboard: KPIs, "Needs you", KB health
Branch: feat/FEAT-065-home-dashboard · PR: none · Updated: 2026-12-23 by design
Stage done: design
Next: build (backend, T1–T3) — kickoff: "Build FEAT-065 (backend) on branch feat/FEAT-065-home-dashboard. Read docs/build/STATE.md, then run .claude/skills/feature-stage/SKILL.md, stage build."

## What the next stage needs
- One new read endpoint `GET /api/v1/home` (`HomeView`, design §3) computed live in `@kaki/analytics` `metrics.ts` (D1); migration 0067 is indexes only, so no registry (RLS/purge/DSR/retention/export) work.
- KB health reuses kb `reviewSummary` and the usage meter reuses `GET /plan` + `usePlan` + `Meter`; don't recompute either (AC-5, AC-8).
- analytics gains a `@kaki/tenancy` dependency (for `visitorTenantState`/`openStatus`, D6); check dependency-cruiser after adding it.
- A takeover is found in `audit_entries` (`conversation.state_changed`, `payload->>'to' = 'human'`, `subject_refs @> conversation:<id>`), as inbox `threadEvents` reads it (D4).
- Pass `now` into every dated query and test (STATE.md lesson).
- UI session: KPI look from FEAT-076's mockup Home frame; no `role="status"` on Home; skeletons without `aria-label`.

## Left to CI or later
- E2E `home.e2e.ts` and axe run in the verify stage's GitHub CI (no local stack).

## Pending for Ken
- Non-blocking: D1 (live counts), D3 (Agent view), D6 (after-hours by current hours) at his next decision-log review (rows 102–107; pending-actions.md).
