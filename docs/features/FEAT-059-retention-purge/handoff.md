# Handoff: FEAT-059 — Retention settings and purge job
Branch: feat/FEAT-059-retention-purge · PR: none · Updated: 2026-11-30 by build (backend)
Stage done: build (T1–T5 of 7)
Next: build (UI) — kickoff: "Build FEAT-059 (UI) on branch feat/FEAT-059-retention-purge. Read docs/build/STATE.md, then run .claude/skills/feature-stage/SKILL.md, stage build."

## What the next stage needs
- Routes (session auth, `settings.manage`): `GET /api/v1/settings/privacy/retention` → `RetentionSettings`; `GET …/retention/preview?conversationMonths=&leadMonths=` → `RetentionPreview` (`{ conversations, leads, capped }`, cap `RETENTION_PREVIEW_CAP` 10,000); `PUT …/retention` `RetentionBody` `{ version, conversationMonths, leadMonths }` → `RetentionSettings`. Errors: 400 `invalid_period`, 409 `state_changed` ("These settings were changed by someone else"), 403 `reauth_required` (`ReauthRequired`) only when a period gets shorter, 403 `forbidden` for Agents.
- Contracts (`@kaki/contracts`): `RETENTION_MONTHS`, `RETENTION_DEFAULT_MONTHS`, `RetentionMonths`, `RetentionCounts`, `RetentionSettings` (`version` 0 = never saved → "Default" chip; `lastRun: { on, at, counts, complete } | null`; `nextRunAt` = now while today's run is unfinished after 03:00 SGT, else next 03:00 SGT).
- Governance exports for texts: `periodText(months)` ("6 months", "1 year", "2 years"…) is what the hosted notice uses; reuse it or match it in `lib/retention.ts` `periodLabel`.
- Audit events for `lib/audit.ts`: `retention.updated` (actor user, subject `tenant`; payload `conversationMonths, leadMonths, previousConversationMonths, previousLeadMonths`), `retention.purged` (actor system; payload `conversations, messages, attachments, leads, contacts`, one per batch), `retention.objects_removed` (actor system; `count`).
- Save flow per ui-design.md: compare with the loaded values (`isShorter`), fetch the preview for the confirm dialog, then `useReauthGuard().guard` around the PUT when shorter.
- Backend deviations (implementation only) are listed in tasks.md "Backend notes".

## Left to CI or later
- E2E (`e2e/retention.e2e.ts`), screen renders and axe: verify stage's GitHub CI (no Docker/local stack here).
- Governance `anchors.int.test.ts` (needs S3) and terraform fmt/validate: CI.

## Pending for Ken
- None blocking (design decisions D1–D12 in the M5 decision log).

## Token use (build, backend; /mnt/project-files missing, so noted here)
- About 75 tool calls. New context roughly 150k beyond the start: `dsr_erase()` and its grants (~15k), schema/FK lookups (~12k), writing the migration and the three integration suites (~45k), four debug rounds on the purge test (composite SET NULL FK, `app_outbox` lacking outbox INSERT, seeding twice; ~25k), API/notice (~20k).
- Compared with FEAT-061's backend build: similar size; the reused fixture saved most of the seeding work, the FK surprise cost the most. Saving more: grep for `ON DELETE set null` on composite keys before writing delete functions.
