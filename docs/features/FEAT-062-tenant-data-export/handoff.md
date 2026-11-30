# Handoff: FEAT-062 — Tenant data export
Branch: feat/FEAT-062-tenant-data-export · PR: none · Updated: 2026-11-30 by build (backend)
Stage done: build (T1–T5 of 7)
Next: build (UI, T6–T7) — kickoff: "Build FEAT-062 (UI) on branch feat/FEAT-062-tenant-data-export. Read docs/build/STATE.md, then run .claude/skills/feature-stage/SKILL.md, stage build."

## What the UI session needs
- Routes (session cookie, `settings.manage`: Owner/Admin; Agent 403): `GET /api/v1/exports` → `ExportOverview`; `POST /api/v1/exports` `{}` → 202 `TenantExport` (re-auth: 403 `reauth_required`); `POST /api/v1/exports/:id/download` `{}` → `{ url, fileName }` (re-auth). Errors `{ error, message[, nextRequestAt] }`: `export_running` 409, `too_many_exports` 429 (+`nextRequestAt`), `not_ready` 409, `expired` 410, `not_found` 404.
- Contracts in `@kaki/contracts` section "Dashboard API: tenant export": `EXPORT_STATUSES`, `EXPORT_STEPS`, `EXPORT_FAILURES`, `EXPORT_REQUESTS_PER_DAY` (3), `EXPORT_TTL_HOURS` (24), `TenantExport`, `ExportOverview`, `ExportDownload`, `ExportErrorBody`.
- `TenantExport.step`/`progress` are null unless queued/running; a ready row past `expiresAt` already comes back `expired` (the UI's `statusOf` should still handle the clock passing while the page is open). `requestedBy.name` is "Former member" when gone. `counts` and `bytes` are set when ready.
- Audit event codes for `lib/audit.ts`: `export.requested` (user), `export.downloaded` (user, `{ exportId }`), `export.completed` (system, counts + `bytes`), `export.failed` (system, `{ failure }`), `export.expired` (system). Subject type `export`.
- Alerts `export_ready`/`export_failed` link to `/settings/export` (the route the page must use).
- Local stack: rerun `node scripts/gen-local-env.mjs` (adds `APP_EXPORT_PASSWORD`, `EXPORT_DATABASE_URL`, `EXPORTS_BUCKET`) and `pnpm stack:reset && pnpm db:setup` (new login role, new LocalStack bucket `kaki-local-exports`). The ingest-worker builds the ZIP; E2E can wait for `ready` by polling the GET route.
- E2E "too many" state: insert 3 failed rows through the API path or the owner DB (the spec seeds its own data, STATE.md CI notes).

## Build notes (deviations, all recorded)
- D15 (design §7, decision log row 45): `export_team()` instead of a `users` grant; the sweep SQL queues the delete job; alerts only to still-active members. FEAT-005's identity-zone RLS test now lists `kaki_export_team` on `users`.
- `auditCsvRow` was factored out of FEAT-060's `auditCsv` (same output); `audit-read.ts` exports `toRecord`.
- Scale run here: 82,000 rows in 2.4 s (34,805 rows/s; A1 12-month estimate 0.5 min). See it with `vitest run --project integration test/export-scale.int.test.ts --silent=false --reporter=verbose` in governance.

## Left to CI or later
- `terraform validate`/`test` (registry unreachable here; `fmt -check` passes with 1.16.6). LocalStack suites (`governance/anchors.int`, `api/uploads.int` presigner) need Docker. E2E, renders and axe are T7/verify.

## Pending for Ken
- Nothing blocks. Review decision log rows 36–45 (D4, D5 customer-visible; D15 build). `/mnt/project-files` is missing, so token notes are below.

## Token use (backend build session, 2026-11-30)
- About 120 tool calls, 5 tasks. Most context went on reading the schema/migration patterns (T1), fflate/audit/DSR seed shapes (T3) and test failures fixed one at a time. Would save more: a one-shot query of every table's columns and policies at the start (I did it once, worth doing first), and running the new integration file alone before the full suite.
