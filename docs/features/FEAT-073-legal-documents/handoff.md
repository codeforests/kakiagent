# Handoff: FEAT-073 — Legal documents, versions, re-acceptance and sub-processor notices
Branch: feat/FEAT-073-legal-documents · PR: none · Updated: 2026-12-24 by design
Stage done: design
Next: build (backend, T1–T5) — kickoff: "Build FEAT-073 (backend) on branch feat/FEAT-073-legal-documents. Read docs/build/STATE.md, then run .claude/skills/feature-stage/SKILL.md, stage build."

## What the next stage needs
- Pattern to copy for emails: FEAT-072's incident notices (0070 functions, governance `incidents/send.ts`, scheduler `incident-notices.ts`). Legal notices are the same shape with roles per row and a `withdrawn` kind.
- The legal domain lives in governance `legal/` because identity already depends on governance; identity `terms.ts` loses `CURRENT_TERMS` and reads the database with `now`. Callers to update: `auth.ts` (`/auth/options`), `privacy.ts`, `workspaces.ts`, tenancy `readiness.ts`, their tests.
- Migration `0071` copies the FEAT-058 registry (`SUB_PROCESSORS`, `TRANSFERS`) into the seed `subprocessors` row as JSON, version `2026-10-27`. Terms seed `2026-10-20` matches the dev seed's `SEED_TERMS_VERSION`.
- Dates: effective dates are SGT days; "today" means effective at once (`now`), later days at 00:00 SGT. Pass `now` to every query and route helper (STATE.md lesson).
- `PrivacySettingsResponse.terms` becomes `TermsStatus` and `documents.updatedOn` becomes `effectiveOn`: the dashboard's privacy parts will not type-check until the UI session; keep the dashboard compiling in backend T3 with the smallest edit (map the new fields in `TermsSection`/`DocumentsSection`), and leave the new UI to T8.
- Decisions D1–D11 are in technical-design §7 and decision-log rows 129–134.

## Left to CI or later
- E2E (`legal-documents.e2e.ts`) and screen renders run in the verify stage's GitHub CI.
- Live email at MD.

## Pending for Ken
- Non-blocking review: D3 (30 days also for material terms), D4 (Owner gate, service unaffected), D5 (no operator alert on failed notices); decision-log rows 128–134. Legal review of the text before pilot is already in pending actions.
