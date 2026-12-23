# Tasks: FEAT-065 — Home dashboard: KPIs, "Needs you", KB health

> Executes: [technical-design.md](technical-design.md) (screens: [ui-design.md](ui-design.md))
> Status: designed · Last updated: 2026-12-23 (design)

- [x] T1 — Schema and contracts: `0067_home_metrics.sql` (the three indexes, design §4) + Drizzle `index(...)` entries; contracts section "Home dashboard" (`KpiCount`, `KpiRate`, `NeedsYouItem`, `HomeView`, design §3) (AC-1)
      Done when: `scripts/test-env.sh pnpm --filter @kaki/db test:integration` passes (migration applies; RLS suite unchanged); `pnpm --filter @kaki/contracts typecheck` passes.
- [ ] T2 — Metrics: `packages/analytics/src/metrics.ts` `homeMetrics` and `windowsOf` (design §5.1), exported from `@kaki/analytics`; add `@kaki/tenancy` to analytics deps (dependency-cruiser stays clean) (AC-1–AC-4, AC-6, AC-7)
      Done when: unit test for `windowsOf` boundaries; `packages/analytics/test/metrics.int.test.ts` (helpers from `code-map.md` Tests) covers: both windows and the boundary row (AC-1), every not-resolved reason and the decided-before-close approval (AC-2), superseded leads excluded and after-hours with and without hours set (AC-3), pending/overdue approvals and `canApprove` false (AC-4), Agent own scope (AC-6), needs-you order, caps and totals, resolved/decided excluded (AC-7), a second tenant's rows never counted; all with an explicit `now`.
- [ ] T3 — API: `apps/api/src/home.ts` `registerHomeRoutes` wired in `app.ts`; `api.home()` in the dashboard's `lib/api.ts` (design §5.2) (AC-4, AC-5, AC-6)
      Done when: `apps/api/test/home.int.test.ts`: Owner gets `scope: 'business'` with `kbHealth` equal to `GET /kb/review/summary`'s four counts (AC-5) and `pendingApprovals.value` equal to `GET /approvals?view=pending`'s `pendingCount` (AC-4); an Agent without approval rights gets `scope: 'own'`, null `aiResolution`, `leads`, `kbHealth`, `pendingApprovals` (AC-6); an Agent with rights gets `pendingApprovals`; no session → 401; `Cache-Control: no-store`.

## Build session 2 (UI)

- [ ] T4 — Dashboard: `lib/home.ts` (`useHome`, `deltaOf`, `rateOf`, `rateDelta`, `needsYouText`, `kpiLinks`) with `lib/home.test.ts`; `['home']` invalidation in `lib/realtime.ts`; `pages/home.tsx` + `pages/home-parts.tsx` (`KpiTiles`, `NeedsYou`, `KbHealth`, `UsageCard`) per ui-design.md; CSS in `app.css` (FEAT-065 block, tokens only) (AC-8–AC-10)
      Done when: `pnpm --filter @kaki/dashboard test` passes (delta rules: percent vs absolute, neutral < 2 %, danger for escalations up; rate "—" at 0 closed; needs-you texts); `pnpm --filter @kaki/dashboard typecheck` and build pass.
- [ ] T5 — E2E `e2e/tests/home.e2e.ts`: Owner sees five tiles, KB health and usage meters (figures equal to Plan and usage); a widget message that escalates while Home is open appears in "Needs you" without reload (AC-9); tiles link to the right filtered lists (AC-10); the Agent sees the own-stats view without AI resolution, leads, KB health or usage (AC-6); axe at 1440 and 375 × 5000 for both (wait for no `main [aria-busy="true"]`) (AC-10)
      Done when: the spec type-checks; it runs in the verify stage's GitHub CI (no local stack).
      Note: E2E inputs must not depend on the time of day (STATE.md, run 153): trigger the escalation with an explicit "talk to a person" request and assert the row, not urgency or after-hours.
- [ ] T6 — Verify: full `pnpm lint`, `pnpm typecheck`, `pnpm test`; `node scripts/check-rtm.mjs FEAT-065`; `code-map.md` entries (Schema 0067, Domain analytics `metrics.ts`, API `home.ts`, Dashboard Home parts); status `developer-done`

## Verification evidence

- (filled by the build and verify stages, one bullet per AC)
