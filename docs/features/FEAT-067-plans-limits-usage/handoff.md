# Handoff: FEAT-067 — Plan stubs, limits, trial, downgrade preview, usage meter
Branch: feat/FEAT-067-plans-limits-usage · PR: none · Updated: 2026-12-23 by design
Stage done: design
Next: build (backend, T1–T5) — kickoff: "Build FEAT-067 (backend) on branch feat/FEAT-067-plans-limits-usage. Read docs/build/STATE.md, then run .claude/skills/feature-stage/SKILL.md, stage build."

## What the next stage needs
- Limits live in tenancy `admin/plans.ts` (`PLAN_LIMITS`, `PLAN_FEATURES`) next to FEAT-070's `PLAN_FAIR_USE`; SQL `plan_limit()` mirrors them with a test, as `ops_fair_use()` does.
- One usage function (`plan_usage_of()` → `planUsage`) feeds both enforcement (`assertRoom`) and the meter, so DSH-08's "figures match" holds by construction; keep it that way.
- Enforcement points: `uploads.ts` + `createFileSource` (replace `FILE_LIMIT`), `createWebsiteSource` (page ceiling = min(`CRAWL_PAGE_LIMIT`, room)), `retrySource`, `goLiveOne` (non-widget kinds). `file_limit_reached` → `plan_limit` (UI session updates add-files/add-chat).
- `visitor_facts` is re-created with a paused-source filter (0066); check `searchVisitorFacts` still joins through it (it does via `visitor_chunks` today).
- `changePlan` (operator) now branches: fits → immediate as today; over → pending row 7 days out. A pending row holds new additions to the lower limits.
- New tables `plan_downgrades`, `plan_usage_alerts` need every registry (TENANT_SCOPED_TABLES, RLS suite, DSR/RETENTION/EXPORT_STORES, `tenant_purge()` + DELETE grant); the catalogue tests fail otherwise.
- Decisions D1–D12 are in the design §7 and decision-log rows 92–99 (M5 rule).

## Left to CI or later
- E2E `plan-usage.e2e.ts` and axe renders run in the verify stage's GitHub CI.
- Home usage meter is FEAT-065's.

## Pending for Ken
- Non-blocking: D1, D2, D4 for his next decision-log review (pending-actions.md).
