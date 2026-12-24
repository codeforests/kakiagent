# Acceptance report: FEAT-073 — Legal documents, versions, re-acceptance and sub-processor notices

> Verified: 2026-12-24 · Verifier: an independent verify session that didn't write the code · PR #93
>
> - **Branch:** `feat/FEAT-073-legal-documents`, build head `b65644b` plus the verify commit (this report, RTM, STATE, handoff). `origin/main` had not moved since the design branched (`e7993fc`).
> - **M5 autonomous run:** design decisions are in `docs/build/m5-decision-log.md`, rows 128–134. Verify took none.

## Verdict summary

**Accepted.** All 11 ACs met: AC-1 to AC-8 and AC-11 by integration and unit tests run fresh here; AC-9 and AC-10 by `e2e/tests/legal-documents.e2e.ts` in GitHub CI (see CI). One older E2E selector corrected for the renamed Terms section (Corrected tests).

## Audit standard

Derived from technical-design §6 against AUTH-08 (versions recorded at sign-up; material changes require Owner re-acceptance; no go-live without the current versions), GOV-07 (in-app data-intermediary documents; sub-processor changes notified at least 30 days before) and GOV-11 (transfers documented), UC-01 (accept the current versions) and UC-34 (operator administration). Each FR maps to at least one AC; the criteria encode the statements faithfully. D3 extends the 30-day notice to material terms (stricter than GOV-07), D4 keeps service running while the Owner is gated (AUTH-08's "require" is met by the gate plus failed go-live readiness).

## Audit table

| AC | Requirement | Test (file) | Result |
|---|---|---|---|
| AC-1 seeded versions, `/auth/options`, `createWorkspace`, `terms_outdated`, seed current | AUTH-08, UC-01 | `apps/api/test/legal.int.test.ts` "versions in effect (AC-1)"; `packages/identity/test/identity.int.test.ts` "reads the versions in effect at `now`", "outdated terms create nothing" | Pass |
| AC-2 step-up, 201 scheduled/current, `version_exists`, `version_scheduled`, `no_changes`, `unsupported_characters`, immutable rows | GOV-07, D1, D6 | `apps/api/test/operator-legal.int.test.ts` "publishing" (4 cases incl. "nothing but withdrawal changes a version (any role, the table owner too)"); `packages/db/test/rls.int.test.ts` legal cases | Pass |
| AC-3 `effective_too_soon` + `earliest`; non-material current at once; `snapshotDiff` cases | GOV-07 30 days, D3 | operator-legal "needs step-up; a material version waits 30 days…", "a new sub-processor waits 30 days…"; `packages/governance/src/legal/legal.test.ts` (added, removed, wording, location, data at rest, transfers) | Pass |
| AC-4 fan-out per non-deleting tenant; Owner only (terms) / Owner + Admins (sub-processors); not Agents, removed members, other tenants; frozen text; one codes-only `legal.notified`; never twice; backoff, fail after 24 h; withdrawal cancels and re-notifies | GOV-07, D5 | `packages/governance/test/legal-send.int.test.ts` (4 cases, explicit `now`); `apps/scheduler-worker/src/legal-notices.test.ts` | Pass |
| AC-5 `due`/`required`/`ok`; Owner accepts + `terms.accepted`; Admin/Agent 403; `terms_changed`; early acceptance stays ok; tenant isolation | AUTH-08 | legal.int "re-acceptance (AC-5)" (2 cases) | Pass |
| AC-6 readiness `terms` false while `required`; go-live refused | AUTH-08 | `packages/tenancy/test/readiness.int.test.ts` "terms fail while a material version in effect is not accepted" | Pass |
| AC-7 Privacy page, data-flow PDF, DPA PDF and hosted notice from the versions in effect; upcoming with diff; new list after the date | GOV-07, GOV-11 | legal.int "Privacy and data from the versions in effect (AC-7)" (2 cases); `packages/governance/src/documents.test.ts` (PDF text) | Pass |
| AC-8 per-tenant acceptance and notice progress; counts match | UC-34 | operator-legal "tracks acceptance per business (AC-8)" | Pass |
| AC-9 Legal documents page, publish through step-up, earliest date in form, diff, withdraw, version page, states, axe 1440 and 375 × 5000 | SCR-OPS-009 | `e2e/tests/legal-documents.e2e.ts`; `apps/operator/src/lib/legal.test.ts` | CI |
| AC-10 `due` banner and early acceptance from Privacy; gate for `required` (Owner only); `/legal/:document`; axe | SCR-APP-047, AUTH-08 | E2E above (`due`); `apps/dashboard/src/lib/terms.test.ts` (gate/banner rules); gate via API tests + build-stage stubbed render (D9) | CI |
| AC-11 dashboard texts `legal.notified`, `terms.accepted`; console `legal.published`/`legal.withdrawn` | GOV-01 texts | `apps/dashboard/src/lib/terms.test.ts`, `apps/operator/src/lib/legal.test.ts` | Pass |

## Changed existing tests (reviewed, not weakened)

- `packages/identity/src/identity.test.ts`: the two `CURRENT_TERMS` unit tests were removed with the constant (versions now live in `legal_documents`); their checks moved to DB-backed tests (identity int "reads the versions in effect at `now`", api legal.int "the dev seed is current").
- `apps/api/test/privacy.int.test.ts`, `packages/governance/src/documents.test.ts`, contracts tests, `rls.int.test.ts` operator-audit list: reshaped for the new `terms` object, the PDF source argument and the two new `legal.*` actions; same assertions.

## Corrected tests

- `e2e/tests/privacy.e2e.ts:178` (FEAT-058 spec) still looked for the region "Terms you accepted"; ui-design renamed the Privacy section heading to "Terms" (`id="terms"` for the banner link). CI run 176 failed it in WebKit. Corrected to `getByRole('region', { name: 'Terms', exact: true })`: same assertion (the section is visible), current name. Commit `FEAT-073 acceptance: correct privacy.e2e for the renamed Terms section`.

## Independent execution

Fresh, 2026-12-24, through `scripts/test-env.sh scripts/check-summary.sh`:

- `pnpm format:check`, `pnpm lint` (incl. dependency-cruiser and check-rtm), `pnpm typecheck`: PASS.
- `pnpm test`: PASS, 232 files, 2,302 tests.
- Integration: `@kaki/identity` 103, `@kaki/tenancy` 53, `@kaki/db` 314 tests PASS; `@kaki/api` 58 of 59 files PASS and `@kaki/governance` 20 of 22 PASS, the remaining three (`uploads`, `anchors`, `tenant-purge`) need an S3 container (no Docker here) and run in CI.

## Direct verification

- Migration 0071: `legal_documents`/`legal_notices` are platform tables (no tenant zone write, no FK to tenants), like FEAT-072's incidents; withdrawal is the only allowed update (column grant + trigger), delete refused; fan-out, recipients and result functions are `SECURITY DEFINER` owned by NOLOGIN `kaki_legal` with column grants only. `legal_notices` stores counts, not addresses (ADR-015).
- Chain entry `legal.notified` carries codes only (asserted in legal-send).
- Gate affects only the Owner; send gate and channels untouched (D4), consistent with ADR-013.

## Findings

None blocking. Build deviations (Publish dialog says "every business", terms badge as chip, Privacy reads `useTerms()`) are cosmetic and within ui-design's intent. Ken's non-blocking review of D3, D4, D5 (rows 128–134) stays open.

## RTM

AUTH-08, GOV-07 and GOV-11 Test refs appended (partial: full legal text after legal review; live email at MD; GOV-11 transfers part). Design and Plan refs were already present.

```
$ node scripts/check-rtm.mjs FEAT-073 --stage verify
RTM check passed (FEAT-073).
```

## CI

- **Run 177** at `aec6950` (verify head), 2026-12-24/25: all jobs green on attempt 2. All three E2E browsers (incl. `legal-documents.e2e.ts`, AC-9/AC-10, and the corrected `privacy.e2e.ts`) and every other job green on attempt 1; attempt 1's only failure was `apps/api` `search-volume.int` 2-char Chinese timing (2,039 ms vs 2,000), known CI noise; the re-run of that job passed.
- **Run 176** at `b65644b` (build head): only `privacy.e2e.ts:178` failed in all three browsers (old section name; see Corrected tests); `legal-documents.e2e.ts` passed in all three.
