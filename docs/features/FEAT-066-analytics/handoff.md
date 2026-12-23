# Handoff: FEAT-066 — Insights: analytics with date range and CSV; approval analytics
Branch: feat/FEAT-066-analytics · PR: https://github.com/codeforests/kakiagent/pull/90 · Updated: 2026-12-24 by build (UI)
Stage done: build (T1–T7 of 7), developer-done
Next: verify — kickoff: "Verify FEAT-066 on branch feat/FEAT-066-analytics. Read docs/build/STATE.md, then run .claude/skills/feature-stage/SKILL.md, stage verify."

## What the next stage needs
- API, contracts and null rules: see technical-design.md §3, §5 (unchanged from the backend build). Approval rate is computed in the UI (`approvalRate` in `lib/insights.ts`).
- UI: `pages/insights.tsx` (range in the URL; invalid or 400 `invalid_range` → last 30 days with `replace`), parts in `pages/insights-parts.tsx`, helpers in `lib/insights.ts`, CSS block "FEAT-066" at the end of `app.css`.
- The page's full empty state shows when `trend.total = 0` and no approval requests; a fresh dev tenant's Agent hits it, so the E2E Agent test replies in a new conversation first.
- `RangeBar` keeps a `chosen` radio until the URL catches up (react-router navigates in a transition; a controlled radio otherwise flicks back and Playwright `check()` fails). E2E uses `click()` + `toBeChecked()`.
- "Removed fact" rows are detected by the server's label text (no link).
- `placeholder.tsx` removed: Insights was the last placeholder.
- Deviation (backend, kept): `approvalStats` takes `range: { start, end }` to avoid an import cycle.

## Left to CI or later
- E2E `insights.e2e.ts` (4 tests incl. axe at 1440 and 375 × 5000) has not run against a real stack; a stubbed-API render passed axe at all four views.

## Pending for Ken
- Non-blocking: D1 (no rollups), D5 (top questions by fact), D8 (aggregate-only CSV) at his next decision-log review (rows 108–114).
