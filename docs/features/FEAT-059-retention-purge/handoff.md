# Handoff: FEAT-059 — Retention settings and purge job
Branch: feat/FEAT-059-retention-purge · PR: none · Updated: 2026-11-30 by design
Stage done: design
Next: build (backend) — kickoff: "Build FEAT-059 (backend) on branch feat/FEAT-059-retention-purge. Read docs/build/STATE.md, then run .claude/skills/feature-stage/SKILL.md, stage build."

## What the next stage needs
- Backend is T1–T5, UI is T6–T7 (`## Build session 2 (UI)` in tasks.md).
- The delete order to copy is FEAT-061's `dsr_erase()` in `packages/db/drizzle/0060_data_subject_requests.sql` (lines ~113–238) and its `kaki_dsr_erase` grants (~78–112). Don't change that function (D8); write `retention_purge_batch()` beside it in `0061_retention.sql`.
- Integration fixtures: governance `test/dsr-seed.ts` (`seedSubject`, `rowsLeft`). Age the seeded rows with an owner-client `UPDATE … SET last_message_at = now() - interval '25 months'` (and `updated_at`/`created_at` on leads and contacts) rather than passing a fake clock into SQL; pass `now` only to `nextRunAt`/the 03:00 check on the TS side, or make `retention_claim_due(at timestamptz)` take the time so tests can choose before/after 03:00 SGT.
- The scheduler's role `app_outbox` already inserts `audit_entries` (0034); set `app.tenant_id` per batch transaction as `queueDsrDueAlerts` does (`governance/src/dsr/workers.ts`).
- S3 deletion reuses the agent-worker's `dsrObjects` client (`apps/agent-worker/src/dsr-objects.ts`); no new IAM.
- Audit payloads: months and counts only (`retention.updated`, `retention.purged`, `retention.objects_removed`).
- Re-auth only when a period gets shorter (D6): read current settings, `wouldShorten`, then `requireReauth(s)`, then save.
- Decisions D1–D12 are in technical-design §7 and the M5 decision log rows 23–33.

## Left to CI or later
- E2E (`e2e/retention.e2e.ts`) and screen renders run in the verify stage's GitHub CI (no Docker or local stack in cloud sessions).
- Terraform validate/test in CI if the provider registry is unreachable here.

## Pending for Ken
- None blocking. Review log rows 23–33 (D1 answers the audit checkpoint FEAT-002/060 left here; D3 and D6 change data or add friction). Mockup not reviewed (D11).

## Token use (design; /mnt/project-files missing, so noted here)
- About 30 tool calls. New context roughly 75k beyond the start: STATE.md and the skill (~12k), FEAT-061's design and `dsr_erase()` (~15k), code-map (~10k), schema/contract/notice greps (~8k), writing the four documents (~20k).
- Modern Web Guidance: skill listed, but `pnpx modern-web-guidance@1.0.1 search` was refused by the command sandbox (as in FEAT-061's UI build); no guides read, nothing changed by them.
- Compared with FEAT-061's design, smaller: the delete path and fixtures already existed. Reading `dsr_erase()` once by range was the main saving.
