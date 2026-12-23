# Handoff: FEAT-066 — Insights: analytics with date range and CSV; approval analytics
Branch: feat/FEAT-066-analytics · PR: none · Updated: 2026-12-23 by design
Stage done: design
Next: build (backend, T1–T4) — kickoff: "Build FEAT-066 (backend) on branch feat/FEAT-066-analytics. Read docs/build/STATE.md, then run .claude/skills/feature-stage/SKILL.md, stage build."

## What the next stage needs
- Route is `/insights` (nav "Insights" already exists; router has a FEAT-066 `Placeholder` to replace). API paths `GET /api/v1/analytics` and `GET /api/v1/analytics/export` (query `from`, `to` as SGT `YYYY-MM-DD`).
- No rollups (D1): live indexed queries, migration 0068 adds two indexes only; no registry changes. Home is unchanged.
- Analytics stays below kb/inbox/governance: it returns fact ids and gap correction ids; `apps/api/src/insights.ts` adds labels (kb `factLabel`, inbox `gapQuestions` as `apps/api/src/gaps.ts`) and the audit entry (`audit.append`, as leads `auditExport`).
- Reuse FEAT-065's `packages/analytics/test/metrics.int.test.ts` setup for `insights.int.test.ts`; pass `now` everywhere.
- CSV must contain no visitor question or reason text (D8); test with marker strings.
- Visitor feedback = `thumbs_down` corrections only (AGT-15/FEAT-031 not built).
- UI session: follow STATE.md "Modern Web Guidance trial"; dashboard text for `analytics.exported` in `lib/audit.ts`; tables become stacked lists below 768 px (design.md `table`).

## Left to CI or later
- E2E `insights.e2e.ts` and axe run in the verify stage's GitHub CI (no local stack).

## Pending for Ken
- Non-blocking: D1 (no rollups), D5 (top questions by fact), D8 (aggregate-only CSV) at his next decision-log review (rows 108–114).
