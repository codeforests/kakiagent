# Handoff: FEAT-062 — Tenant data export
Branch: feat/FEAT-062-tenant-data-export · PR: none · Updated: 2026-11-30 by design
Stage done: design
Next: build (backend, T1–T5) — kickoff: "Build FEAT-062 (backend) on branch feat/FEAT-062-tenant-data-export. Read docs/build/STATE.md, then run .claude/skills/feature-stage/SKILL.md, stage build."

## What the next stage needs
- Decisions D1–D14 were taken without Ken (M5 run) and logged as rows 36–44 of `docs/build/m5-decision-log.md`.
- New trust zone `export` (role `app_export`): touches `db/src/client.ts` `TrustZone`, `db/scripts/setup.ts`, `db/src/testing.ts`, `scripts/gen-local-env.mjs` (keeps old .env files and adds new vars), prod `main.tf` secrets/env, and CI env if `ci.yml` lists zone URLs. Grep `app_ingest`/`INGEST_DATABASE_URL` for every place a zone is wired.
- Migration is `0062_tenant_export.sql` (0061 is FEAT-059's). `tenant_exports` must also go into `DSR_STORES` and `RETENTION_STORES` (`keep`), or their tests fail.
- The builder reuses FEAT-060's `csvCell`/`AUDIT_CSV_HEADER` for `audit/audit-log.csv` and FEAT-061's `governance/test/dsr-seed.ts` (`seedSubject`) for fixtures.
- `fflate` 0.8.3 (same pin as `@kaki/kb`) goes into governance's package.json; check its streaming `Zip` + `ZipDeflate`/`ZipPassThrough` API there. No `@aws-sdk/lib-storage`: multipart via `@aws-sdk/client-s3` commands in the ingest-worker's `s3-exports.ts`.
- `QueueMessage.extendVisibility` is new in `platform/queue.ts` (needs the SQS receipt handle carried into the message object).
- Notification kinds `export_ready`/`export_failed`: append to `schema.NOTIFICATION_KINDS` and re-create `notifications_kind_ck` (see 0060 for the pattern), plus `templates.ts`, `links.ts`, `muteEvent`.

## Left to CI or later
- E2E (`e2e/export.e2e.ts`), screen renders and axe run in the verify stage's GitHub CI (no Docker here). `terraform validate`/`test` in CI if the registry is unreachable.
- AC-9's scale test duration is recorded by verify.

## Pending for Ken
- Nothing blocks the build. Review rows 36–44 of the M5 decision log (D4 and D5 are the customer-visible ones). `/mnt/project-files` was missing in this session, so token notes are below instead of in `reviews/feat-062-token-use.md`.

## Token use (design session, 2026-11-30)
- About 40 tool calls; new context roughly 95k on top of the ~85k start (code-map read whole once by mistake: ~11k; FEAT-059 design and ui-design by section: ~12k). Output ~14k (the four documents and mockup). Modern Web Guidance: skill listed, but the pinned `pnpx` search was refused by the sandbox, so no guide was read (0 tokens).
- Would save more: read only the code-map sections by `sed -n` range instead of `cat`; FEAT-059's design was a close enough template that one section would have sufficed.
