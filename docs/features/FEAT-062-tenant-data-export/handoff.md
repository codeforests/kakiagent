# Handoff: FEAT-062 — Tenant data export
Branch: feat/FEAT-062-tenant-data-export · PR: see the draft PR for this branch · Updated: 2026-12-01 by build (UI)
Stage done: build (T1–T7 of 7), status developer-done
Next: verify — kickoff: "Verify FEAT-062 on branch feat/FEAT-062-tenant-data-export. Read docs/build/STATE.md, then run .claude/skills/feature-stage/SKILL.md, stage verify."

## What the next stage needs
- Page: `apps/dashboard/src/pages/export.tsx` (`/settings/export`, router entry, Settings row `managers: true`), helpers and the polling query in `lib/export.ts` (+ `export.test.ts`), API calls `exportOverview`/`requestExport`/`downloadExport` in `lib/api.ts`, audit texts and subject `export` in `lib/audit.ts`, CSS block "FEAT-062" at the end of `app.css`.
- Request and download go through `useReauthGuard().guard`; 409/410/429/404 reload the card (`reloadsOn`); 409 `export_running` also shows "Someone on your team already started an export."; other download errors show the danger alert.
- Build decision D16 (decision log row 46): `export.completed` reads "Data export ready" (no file count; `eventText` takes the code only); the progress bar is the existing `.progress` `role=progressbar`.
- A stubbed-API Playwright run against `vite preview` covered idle → request → polled progress → ready (focus to "Download ZIP") → failed with 0 left, 375 px no scroll, Agent no-access (tasks.md T6).
- E2E `e2e/tests/export.e2e.ts` deletes the bakery tenant's `tenant_exports` rows before each test and after the spec (each CI browser gets its 3 requests). The happy path waits up to 180 s for the ingest-worker to make the export ready; the download is a navigation to the LocalStack signed URL (`attachment` disposition), so Playwright sees a `download` event.

## Left to CI or later
- E2E (3 browsers) and axe at 1440/375 run only in GitHub CI (no Docker here). Also from the backend build: `terraform validate`/`test`, LocalStack suites (`governance/anchors.int`, `api/uploads.int`).
- Full local checks passed here: format, lint (incl. RTM), typecheck, test (190 files / 2042 tests).

## Pending for Ken
- Nothing blocks. Decision log rows 36–46 to review. `/mnt/project-files` is missing, so token notes are below.

## Token use (UI build session, 2026-12-01)
- About 45 tool calls, 2 tasks. Context went mostly on the neighbouring page patterns (audit, retention, data requests), the contracts section, and the stubbed Playwright run. Modern Web Guidance: skill listed (y), but `pnpx modern-web-guidance@1.0.1 search` was refused by the sandbox, so no guides; 0 tokens added. Would save more: a code-map line for the newest settings-page skeleton (breadcrumb + header + section card + no-access) to copy from.
