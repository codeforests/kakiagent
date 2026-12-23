# Handoff: FEAT-071 — Abuse protection and spend alerts
Branch: feat/FEAT-071-abuse-protection · PR: none · Updated: 2026-12-23 by build (backend)
Stage done: build (T1–T6 of 10)
Next: build (UI, T7–T10) — kickoff: "Build FEAT-071 (UI) on branch feat/FEAT-071-abuse-protection. Read docs/build/STATE.md, then run .claude/skills/feature-stage/SKILL.md, stage build."

## What the next stage needs
- Routes: `GET /ops/v1/alerts?state=open|acknowledged|all&kind&tenant&cursor` → `OpsAlertList` (`alerts`, `nextCursor` opaque string, `openCount` = all open alerts, for the nav count); `POST /ops/v1/alerts/:id/acknowledge` → `OpsAlert` (idempotent, no step-up; 404 `not_found`). `OpsAlert.detail` carries `kind` too (discriminated union); spend `ratio` is null for tenants under 7 days (`baselineDays` < 7).
- Console: `lib/audit.ts` already has `alert.acknowledged` ("Acknowledged alert", placeholder) and an "Alerts" filter group (the unit test needs every action in a group); reword as you like. `OpsAuditDetail` drops `alertId`/`kind` (like support details), so the audit page shows no detail for it.
- Widget: 429 body `RateLimited` `{ error: 'rate_limited', message, retryAfterSeconds }` plus `Retry-After`, on `POST /widget/v1/conversations` and `…/messages`. Signals: `import { formatSignals, WIDGET_SIGNALS_HEADER } from '@kaki/contracts/signals'` (Zod-free; `v1;w<0|1>;i<0|1>;t<ms>`); the api reads it on create only; CORS preflight allows it. Notice kind `rate_limited` exists in `Message.noticeKind` (the turn limit stores it on email/Telegram; a widget chat never trips it in practice).
- Limits: per visitor 20 messages/min (`WIDGET_MESSAGES_PER_MIN`), per tenant 30 conversations/min (`gen-local-env` writes 600 for the local stack and E2E). Abuse flags: `conversation_limit` from the first refusal in the SGT hour, `message_limit` from **10** refused messages per tenant per hour (`ABUSE_MESSAGE_REFUSALS_PER_HOUR`), `automation_suspect` from 20 suspects. So T9's E2E must send at least 10 refused messages (or seed the alert) before it looks for a `message_limit` alert; one refusal raises none. Alerts dedupe per tenant per kind per SGT hour, so a retried run finds the earlier alert (updated, possibly already acknowledged): find it under All, or acknowledge whichever open one is listed.
- `RateLimiter` gained `resetMs` and `peek`; test stubs that build their own limiter need `peek`.
- Agent-worker: `TURN_MESSAGES_PER_MIN` (20) on every channel; the 20 api messages of T9's E2E also run 20 turns, which is within the limit.

## Left to CI or later
- E2E (T9), screen renders and axe run in the verify stage's GitHub CI. Live WAF and SES at MD.
- governance `anchors` and `tenant-purge` integration suites need an S3 container (no Docker here); not touched by this feature.
- `terraform test` ran locally (4/4) with providers from a filesystem mirror; CI runs it again.

## Pending for Ken
- Non-blocking review: D3 (flag, don't block, until Bot Control), D4 (thresholds), D6 (fail open). Already in pending-actions.md.
