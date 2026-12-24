# Handoff: FEAT-073 — Legal documents, versions, re-acceptance and sub-processor notices
Branch: feat/FEAT-073-legal-documents · PR: none · Updated: 2026-12-24 by build (backend)
Stage done: build (T1–T5 of 10)
Next: build (UI, T6–T10) — kickoff: "Build FEAT-073 (UI) on branch feat/FEAT-073-legal-documents. Read docs/build/STATE.md, then run .claude/skills/feature-stage/SKILL.md, stage build."

## What the next stage needs
- Routes (contracts section "Legal documents" in `@kaki/contracts`): public `GET /api/v1/legal/:document?version=` → `LegalDocumentView`; `GET /api/v1/terms` → `TermsStatus` (any member; `canAccept` = Owner); `POST /api/v1/terms/accept` `TermsAcceptBody` → `TermsStatus` (403 non-Owner, 409 `terms_changed`). Console: `GET /ops/v1/legal` → `OpsLegalOverview`, `GET /ops/v1/legal/versions/:id` → `OpsLegalVersion`, `POST /ops/v1/legal/versions` `OpsLegalPublish` (step-up) → 201 `OpsLegalVersion`, `POST /ops/v1/legal/versions/:id/withdraw` (step-up). Errors in `OPS_ERRORS` (`effective_too_soon` carries `earliest`, `unsupported_characters` carries `char`).
- `PrivacySettingsResponse.terms` is now `TermsStatus` and `documents` has `version`, `effectiveOn` (was `updatedOn`), `upcoming {version, effectiveOn, diff, subProcessors, transfers} | null`. T3 only remapped `TermsSection`/`DocumentsSection` in `privacy-parts.tsx` to compile (marked "FEAT-073 backend"); T8 replaces them.
- Operator audit texts: T5 added placeholder `legal.published`/`legal.withdrawn` texts and a "Legal documents" filter group in `apps/operator/src/lib/audit.ts` so the console compiles; T6 may refine. Detail is `{ versionId, document, version, material, notices }`.
- Dashboard audit texts still to add (T8): `legal.notified` (payload `{ document, version, kind: notice|withdrawn }`, subject `legal_document`) and `terms.accepted` with `reason: 'reaccept'`.
- Deviations from the design: (1) the operator audit is written by the api route in the publish/withdraw transaction (governance can't import identity's `operatorAudit`); (2) `legal_notice_fanout(version, kind, now)` takes `now`; (3) the withdrawal email subject is `Cancelled: <notice subject>`, derived in `legal_notices_due`; (4) api `Deps.now` (tests only) is the clock of the legal, terms, privacy, auth-options and console legal routes; `goLiveReadiness`/`goLive` take an optional `now`; `createWorkspace` takes `now` (default now). (5) jsonb reorders keys, so stored snapshots go through `normalizeSnapshot` before compare/show.
- Tests that add a sub-processor push onto `SUB_PROCESSORS` and pop in `finally` (the registry is the only source, D2).
- Stubbed-API render for the `required` gate (D9): `GET /api/v1/terms` with a `required` document and `canAccept: true`.

## Left to CI or later
- E2E (`legal-documents.e2e.ts`, T9) and screen renders in the verify stage's GitHub CI. Governance `anchors`/`tenant-purge` int suites need S3 containers (CI only). Full api integration suite not run here (14 related api suites, db, identity, tenancy, governance legal suites passed).
- Live email at MD.

## Pending for Ken
- Non-blocking review: D3 (30 days also for material terms), D4 (Owner gate, service unaffected), D5 (no operator alert on failed notices); decision-log rows 128–134. Legal review of the text before pilot is already in pending actions.
