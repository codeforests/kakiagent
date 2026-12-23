# Handoff: FEAT-065 — Home dashboard: KPIs, "Needs you", KB health
Branch: feat/FEAT-065-home-dashboard · PR: none · Updated: 2026-12-23 by build (backend)
Stage done: build (T1–T3 of 6)
Next: build (UI, T4–T6) — kickoff: "Build FEAT-065 (UI) on branch feat/FEAT-065-home-dashboard. Read docs/build/STATE.md, then run .claude/skills/feature-stage/SKILL.md, stage build."

## What the next stage needs
- Route: `GET /api/v1/home` → `HomeView` (contracts section "Home dashboard": `KpiCount`, `KpiRate`, `NeedsYouItem`, `HomeView`); client `api.home()` in `apps/dashboard/src/lib/api.ts`. `Cache-Control: no-store`.
- Scope: `owner`/`admin` → `scope: 'business'`; `agent` → `'own'` with `aiResolution`, `leads`, `kbHealth` null; `pendingApprovals` null and no approval items unless `canApprove`. `kbHealth` is null without `kb.manage`.
- `needsYou.items`: escalations first (urgent, then oldest), then approvals (earliest SLA); approval `urgent` = SLA within 30 min or past (same as the Approvals queue; deviation note in tasks.md). Totals `needsYou.escalations`/`approvals` count all, for "View all".
- `leads.afterHours` null = no opening hours set: show no highlight. `aiResolution.closed = 0` → tile shows "—".
- Usage card: keep `usePlan` + `Meter` (Owner/Admin only); Home's API doesn't carry usage (D9).
- Metrics live in `packages/analytics/src/metrics.ts` (`homeMetrics`, `windowsOf`); analytics now depends on `@kaki/tenancy` and `@kaki/contracts` (dev: `@kaki/governance`). Boundaries clean.
- UI rules from design: KPI look from FEAT-076's mockup Home frame; no `role="status"` on Home; skeletons without `aria-label`; follow STATE.md "Modern Web Guidance trial".
- T6 still owes `code-map.md` entries (Schema 0067, Domain analytics `metrics.ts`, API `home.ts`, Dashboard Home parts).

## Left to CI or later
- E2E `home.e2e.ts` and axe run in the verify stage's GitHub CI (no local stack).

## Pending for Ken
- Non-blocking: D1 (live counts), D3 (Agent view), D6 (after-hours by current hours) at his next decision-log review (rows 102–107; pending-actions.md).
