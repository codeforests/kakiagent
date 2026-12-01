# Handoff: FEAT-010 — Ownership transfer and tenant deletion
Branch: feat/FEAT-010-ownership-transfer-tenant-deletion · PR: none · Updated: 2026-12-01 by design
Stage done: design (technical-design, tasks T1–T10, ui-design, mockup, manifest, RTM, plan §4)
Next: build (backend, T1–T6) — kickoff: "Build FEAT-010 (backend) on branch feat/FEAT-010-ownership-transfer-tenant-deletion. Read docs/build/STATE.md, then run .claude/skills/feature-stage/SKILL.md, stage build."

## What the next stage needs
- Migration is `0065_ownership_deletion.sql` (0064 is FEAT-063's). Three new NOLOGIN owners: `kaki_ownership`, `kaki_tenant_timer`, `kaki_tenant_purge` (design §4).
- Deleting = `tenants.delete_after IS NOT NULL` (status stays `active`); `authenticate` reports `tenant_status: 'deleting'`. `sessionFrom(req, { allowDeleting: true })` only on the deletion routes and the export routes (Owner only while deleting).
- The purge runs in the ingest-worker (it already has the data buckets); the scheduler only claims. `tenant_purge()` must delete every table with a `tenant_id` column: the catalogue test (§4, D14) is the safety net, so build it first in T5 and let it list what's missing.
- `audit_entries_immutable()` gets one exception: DELETE by `kaki_tenant_purge` on a claimed tenant only (AC-9). Don't widen it.
- Transfer swap order inside `ownership_swap()`: old Owner → admin first, then target → owner (the unique index).
- Telegram `deleteWebhook` and SES domain removal run after commit, best effort (like `disconnectTelegram`).
- The task list is 10 tasks; the backend session is T1–T6 and may stop at a task boundary (STATE.md) with a resume kickoff here.
- The E2E (T9) creates its own Admin by invitation; no dev-seed change. It must restore what it deletes and hand ownership back.

## Left to CI or later
- E2E and screen renders run in the verify stage's GitHub CI (no Docker in cloud sessions).
- Terraform changes are `terraform test` only (never applied before MD).

## Pending for Ken (none blocks the build; review in the M5 decision log rows 78–89)
- D5 dashboard closed during grace; D6 Telegram/email domain removed at scheduling; D13 anchors outlive the 12-month archive (hashes only); D15 staff accounts kept.
- /mnt/project-files is not mounted in this session: these items and the token notes are recorded here instead.

## Token use (design session, 2026-12-01)
- About 40 tool calls; the context grew by roughly 120k from the starting prompt (big reads: STATE.md, the skill, code-map, FEAT-063's design used as the pattern, schema/auth/channels excerpts).
- Modern Web Guidance: skill present (y); the pinned `pnpx modern-web-guidance@1.0.1 search` was refused by the session's permission check, so no guide was consulted; no change to ui-design.md from guides.
- Would save more: a code-map line for tenant-lifecycle code (suspension gate in `auth.ts`, `visitor_tenant_state`, object-key builders) — added by T10.
