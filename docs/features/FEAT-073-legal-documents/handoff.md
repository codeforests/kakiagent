# Handoff: FEAT-073 — Legal documents, versions, re-acceptance and sub-processor notices
Branch: feat/FEAT-073-legal-documents · PR: https://github.com/codeforests/kakiagent/pull/93 (draft) · Updated: 2026-12-24 by build (UI)
Stage done: build (T1–T10 of 10), status developer-done
Next: verify — kickoff: "Verify FEAT-073 on branch feat/FEAT-073-legal-documents. Read docs/build/STATE.md, then run .claude/skills/feature-stage/SKILL.md, stage verify."

## What the next stage needs
- Console (SCR-OPS-009): `apps/operator/src/pages/legal.tsx` (`/legal`) and `legal-version.tsx` (`/legal/versions/:id`), texts/rules in `lib/legal.ts` (unit-tested), nav "Legal documents". `OpsApiError.extra` now carries the body's extras (`earliest`, `char`). `useFocusAfterCommit` moved from `incident.tsx` to `parts/use-focus-after-commit.ts` (no behaviour change).
- Dashboard: `lib/terms.ts` (`useTerms` `['terms']`, gate/banner rules, audit texts, unit-tested), `pages/terms-parts.tsx` (`AcceptTermsForm` shared by the Privacy dialog and the gate), Privacy `TermsSection`/`DocumentsSection` upcoming alert, banner 5 in `shell/banners.tsx`, `shell/terms-gate.tsx` in `AppShell` (replaces banners + outlet), `/legal/:document?version=` reads the public API.
- Deviations from ui-design: (1) the Publish dialog's recipients line says "every business" instead of a number (the overview has no tenant count; the withdraw dialog uses the scheduled version's `notices.sent`); (2) the terms badge is a `chip` with a "!" glyph, as the old Privacy terms row; (3) the Privacy Terms section reads `useTerms()` (falls back to the settings response) so accepting updates it without a settings refetch.
- Stubbed-API renders run here (global Playwright, `dist` served through `page.route`): console list, both version kinds, Publish/Withdraw dialogs at 1440 and 375 (scrollWidth 375, Cancel focused on Withdraw, errors only on submit, `min` moves to the notice date when material); dashboard gate at 1440/375 (h1 focused, "Tick the box to accept.", gate gone after accept), banner text, `/legal/tos` upcoming alert. Not rendered here: the Privacy page with real settings (E2E covers it with axe).
- E2E `e2e/tests/legal-documents.e2e.ts` (T9) is written and type-checked but not run (no stack here). It withdraws a leftover scheduled ToS version first (an earlier failed run would block publish with `version_scheduled`), labels are letters-only per run, and the banner check assumes no two higher-priority banners on the bakery (AI paused, plan) at once.

## Left to CI or later
- E2E and screen renders in the verify stage's GitHub CI. Governance `anchors`/`tenant-purge` int suites need S3 (CI only). Live email at MD.

## Pending for Ken
- Non-blocking review: D3 (30 days also for material terms), D4 (Owner gate, service unaffected), D5 (no operator alert on failed notices); decision-log rows 128–134. Legal review of the text before pilot is already in pending actions.
