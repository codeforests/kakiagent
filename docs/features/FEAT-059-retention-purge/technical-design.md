# Technical design: FEAT-059 — Retention settings and purge job

> Implements: GOV-06 · Realizes: UC-35 (all steps) · Screens: SCR-APP-047 (p: "How long we keep data" card) (see [ui-design.md](ui-design.md)) · ADRs: ADR-005, ADR-009, ADR-012, ADR-014, ADR-015
> Status: designed · 2026-11-30 (M5 autonomous run: decisions D1–D12 taken without Ken, logged in `docs/build/m5-decision-log.md`)

## 1. Intent

An Owner or Admin sets how long the business keeps chat conversations with their attachments (default 24 months after the last message) and leads (default 24 months after last activity), choosing from a fixed list of periods on Privacy and data. Every day from 03:00 Singapore time the scheduler deletes, per tenant, the conversations, attachments and leads past those periods, and then the contacts left with nothing, through one NOLOGIN-owned SQL function; each batch is recorded in the audit log with counts only, and the chain still verifies. Data of a person with a live data-subject request is held until the request closes. Shortening a period shows how much the next run will delete and needs re-authentication. The hosted privacy notice states the periods in force.

## 2. Codebase context

- **The delete order already exists** in FEAT-061's `dsr_erase()` (`0060`, children before parents, `kaki_dsr_erase` column grants). This feature writes a sibling function with the same order rather than refactoring that one (D8). FEAT-061's `DSR_STORES` registry and its integration fixtures (`governance/test/dsr-seed.ts`: `seedSubject` seeds one subject across every store, `rowsLeft` counts what is left) are reused.
- **Cross-tenant scheduler jobs** call a SECURITY DEFINER function owned by a NOLOGIN role and granted to `app_outbox` (`visitor_events_purge()` 0058, `dsr_queue_due_alerts()` 0060). `app_outbox` may INSERT `audit_entries` (0034); per-tenant writes set `app.tenant_id` with `set_config` in the transaction (`queueDsrDueAlerts`).
- **S3 attachment files** are deleted by the agent-worker (`dsr-objects.ts` client, `s3:DeleteObject` on `attachments/email/*` from FEAT-061's terraform); the scheduler has no S3 access.
- **Privacy and data** (`apps/api/src/privacy.ts` `registerPrivacyRoutes`, capability `settings.manage` = Owner, Admin; governance `privacy.ts`; hosted notice built by `noticeSections` in `notice-template.ts`, rendered live per request, whose "How long we keep it" section is generic until now).
- **Existing purges stay:** tracking rows (`visitor_events_purge()`: events 180 days, choices 13 months), handoff links (`handoff_links_purge()`), invitations and email changes (identity sweeps).
- **Audit retention** (D7: life of the tenant plus 12 months, at least 24 months): nothing in a live tenant's chain is ever old enough to remove (D1).

## 3. API contracts (`packages/contracts/src/index.ts`, new section `// ---- Dashboard API: retention (GOV-06; FEAT-059 §3)`)

Routes under `/api/v1/settings/privacy/retention`, session auth, capability `settings.manage` (Owner, Admin; Agent 403). Tenant from the session only.

- `RETENTION_MONTHS = [6, 12, 18, 24, 36, 60, 84, 120] as const` (D5); `RETENTION_DEFAULT_MONTHS = 24`.
- `RetentionCounts` `{ conversations, messages, attachments, leads, contacts }` (non-negative integers).
- `RetentionSettings` `{ version: int ≥ 0 (0 = never saved, defaults in force), conversationMonths, leadMonths, lastRun: { on: 'YYYY-MM-DD' (SGT), at, counts: RetentionCounts, complete: boolean } | null, nextRunAt: iso datetime (next 03:00 SGT, or "now" when today's run is unfinished) }`.
- `GET /` → `RetentionSettings`.
- `GET /preview?conversationMonths&leadMonths` (both from the list, else 400 `invalid_period`) → `RetentionPreview` `{ conversations: number, leads: number, capped: boolean }`: what the next run would delete under those periods, today, holds applied (D4), each count capped at 10,000 (`capped`). Contacts are not counted (they depend on the run order; the dialog says "and contacts left with no conversations or leads").
- `PUT /` `{ version, conversationMonths, leadMonths }` → `RetentionSettings`. 409 `state_changed` when `version` is stale; when either value is shorter than the one in force, `requireReauth(s)` first (403 `reauth_required`, D6). Audit `retention.updated` `{ conversationMonths, leadMonths, previousConversationMonths, previousLeadMonths }` (numbers only).
- `RetentionError` codes: `state_changed` 409, `invalid_period` 400.
- **Job contract (outbox, not HTTP):** `RetentionObjectsJob` `{ kind: 'retention_objects', tenantId, keys: string[] (1..1000) }` on `conversation-turns`, group `retention:<tenantId>`.

## 4. Schema changes (`0061_retention.sql`, then `pnpm db:generate` for the Drizzle part)

- **`retention_settings`** (tenant-scoped; PK `tenant_id` → `tenants` cascade; forced RLS, policy `tenant_id = app_current_tenant()`, in `TENANT_SCOPED_TABLES`, RLS case): `conversation_months int not null default 24`, `lead_months int not null default 24` (both checked `IN (6,12,18,24,36,60,84,120)`), `version int not null default 0` (0 = never saved by a person), `updated_by uuid null`, `updated_at`, run state `last_run_on date`, `last_run_at`, `last_counts jsonb`, `run_complete boolean not null default false`. Grants: `app_dashboard` SELECT, INSERT, UPDATE (`conversation_months`, `lead_months`, `version`, `updated_by`, `updated_at`). The run columns are written only by the functions below.
- **`retention_claim_due() RETURNS TABLE(tenant_id uuid, conversation_months int, lead_months int)`**, cross-tenant, SECURITY DEFINER, owned by NOLOGIN **`kaki_retention_timer`**, `GRANT EXECUTE TO app_outbox`. When the SGT clock is at or past 03:00: inserts a default row for every tenant without one (`ON CONFLICT DO NOTHING`), then returns tenants whose `last_run_on` is before today (SGT) or whose today's run is not `run_complete`, oldest `last_run_at` first.
- **`retention_purge_batch(t uuid, max_rows int) RETURNS jsonb`**, SECURITY DEFINER, owned by NOLOGIN **`kaki_retention_purge`**, `SET search_path = public, pg_temp`, `GRANT EXECUTE TO app_outbox`. Takes `pg_advisory_xact_lock(hashtext('retention:' || t))`; reads the periods from `retention_settings`; computes the **hold set** (D4): contacts (and their merge clusters) whose `contacts.email/phone/telegram_id` or `contact_identities.value` equals an identifier of a `dsr_requests` row in `open|verified`, plus those requests' `conversation_id`s. Then, in order, each stage taking up to `max_rows` parents:
  1. **Conversations** with `last_message_at < now() - make_interval(months => conversation_months)`, not held: deletes exactly as `dsr_erase()` does for a conversation set (coaching replays and the corrections raised from them, approvals with their nonces, escalations, owners, summaries, handoff links, suggestions, email attachments (keys collected), deliveries, email messages and threads, consents linked to them that have no contact (a contact's consent keeps its row with `conversation_id = NULL`), messages, the conversations). Tracking rows are left to their own purge (D9).
  2. **Leads** whose last activity — the latest of `created_at`, `updated_at`, `status_changed_at` and the newest `last_message_at` of any surviving conversation of the same contact cluster — is older than `lead_months`, not held (D2); a surviving lead superseded by a deleted one becomes unsuperseded (as `dsr_erase()`).
  3. **Contacts** (D3): merge-cluster roots (`merged_into IS NULL`) whose cluster has no conversation and no lead left, whose newest `updated_at` is older than the longer of the two periods, not held: the cluster with its identities, merges, Telegram chats, handoff links, consents, `audit_pii` rows and the contacts.
  Returns `{ counts: RetentionCounts + per-table counts, objectKeys: text[], more: boolean }` (`more` = any stage hit `max_rows`). Column-scoped grants to `kaki_retention_purge`: SELECT of the keys it reads and DELETE on exactly the tables it deletes from (the same list as `kaki_dsr_erase` minus `facts`, `fact_versions`, `kb_chunks`, `kb_staged_facts`, `visitor_events`, `visitor_tracking_choices`), SELECT on `dsr_requests` (identifier columns, `status`, `conversation_id`), UPDATE `leads (superseded_by)`, `consents (conversation_id)`, `retention_settings` run columns.
- **`retention_finish_run(t uuid, counts jsonb, complete boolean)`** (same owner, `app_outbox`): sets `last_run_on` (SGT today), `last_run_at`, adds `counts` to today's `last_counts` (reset on a new day), `run_complete`.
- **`retention_preview(conversation_months int, lead_months int, cap int) RETURNS jsonb`** (owner `kaki_retention_purge`, `GRANT EXECUTE TO app_dashboard`), tenant from `app_current_tenant()`: the same stage 1 and 2 predicates (stage 2 ignoring stage 1's deletions, so it can only under-count), `count(*)` over `LIMIT cap + 1` subqueries. The predicates live in two SQL helper functions (`retention_due_conversations(t, months, hold)`, `retention_due_leads(t, months, hold)`, same owner, not granted) so purge and preview can't drift.

## 5. Component design

### 5.1 Settings (`packages/governance/src/retention/settings.ts`)

`retentionSettings(tx, tenantId)` (defaults when no row: version 0, 24/24); `saveRetention(tx, tenantId, { version, conversationMonths, leadMonths }, actor)`: upsert as compare-and-set on `version` (0 inserts, else `WHERE version = $v`), `version + 1`, throws `RetentionStale`; returns `{ settings, shortened: boolean }` computed before the write, so the API can ask for re-auth first via a `wouldShorten(current, body)` pure helper; audit `retention.updated` (actor user). `previewRetention(tx, months…)` calls `retention_preview(…, 10000)`. `nextRunAt(now, lastRun)` is pure (SGT 03:00; "now" when today's run is unfinished) in `retention/schedule.ts`.

### 5.2 Store registry (`retention/stores.ts`)

`RETENTION_STORES: Record<table, 'conversation' | 'lead' | 'contact' | 'own-purge' | 'keep'>` with a `why`; a unit test fails when `TENANT_SCOPED_TABLES` has a table not classified (the `DSR_STORES` pattern), and another when a `DSR_STORES` `find+erase`/`erase` table is `keep` here without a reason listed in D9 (KB tables, `dsr_requests`, tracking `own-purge`).

### 5.3 Purge runner (`retention/purge.ts`)

`runRetentionPurge(outboxDb, { batch = 200, maxBatches = 25, now })`: `retention_claim_due()` in its own transaction; for each tenant, up to `maxBatches` transactions, each: `set_config('app.tenant_id', t, true)`, `SELECT retention_purge_batch(t, batch)`, and when any count is non-zero, `audit.append('retention.purged', { counts })` (actor system, subject `tenant`) and, per 1,000 object keys, `enqueue(tx, RetentionObjectsJob)` — all in the batch's transaction, so a deletion is never committed without its audit entry and file job (D7). Stops a tenant when `more` is false (then `retention_finish_run(t, total, true)`) or at `maxBatches` (`complete = false`; the next hourly tick claims it again). One tenant's failure is logged and doesn't stop the others. Returns per-tenant totals.

`removeRetentionObjects(store, zdb, job)` (`retention/objects.ts`): deletes the keys through the `DsrObjectStore` port (a missing key is success), then audits `retention.objects_removed { count }` in the visitor zone; a redelivered job deletes again and audits again (counts only; acceptable duplication, documented).

### 5.4 Workers

- **scheduler** `retention-purge.ts` (`RETENTION_SWEEP_MS`, default hourly; `RETENTION_BATCH` 200; `RETENTION_MAX_BATCHES` 25): calls `runRetentionPurge(outboxDb, …)`, never throws, logs totals per tenant (counts only).
- **agent-worker** `conversation-turns` branch `retention_objects` → `removeRetentionObjects(dsrObjects, visitorDb, job)`.
- **Infra:** scheduler env vars in terraform and `.env.example`; no new IAM (the agent-worker already deletes `attachments/email/*`).

### 5.5 API (`apps/api/src/privacy.ts`)

`GET/PUT /api/v1/settings/privacy/retention`, `GET …/retention/preview` in `registerPrivacyRoutes` (§3). `PUT` checks the capability, parses, reads the current settings, calls `requireReauth(s)` when `wouldShorten`, then saves. The hosted notice (`GET /privacy/:key`) passes the periods to `noticeSections` (D10): "How long we keep it" gains "We delete chat conversations and their attachments {N months|N years} after the last message, and enquiry details {…} after your last contact with us, unless the law requires us to keep them longer." before the existing paragraph.

### 5.6 Dashboard (UI session; ui-design.md)

`RetentionCard` in `pages/retention-parts.tsx` on `/settings/privacy` between "Data requests" and "Documents"; `lib/retention.ts` (`periodLabel`, `lastRunText`, `nextRunText`, `isShorter`); save through `useReauthGuard().guard` when shorter, after a `ConfirmDialog` with the preview. `lib/audit.ts` texts for `retention.updated`, `retention.purged`, `retention.objects_removed`.

### 5.7 Documentation

`docs/operations/retention.md` (new, short): what each store does at the purge (from `RETENTION_STORES`), the hold rule, the run window and batching, what is kept and why (audit chain per D7, IDs-only rows, data-request records, KB), backups age out within 35 days (NFR-08), and how to read a run in the audit log.

## 6. Acceptance criteria

- **AC-1** (GOV-06 tenant-configurable) An Owner or Admin reads the periods (defaults 24/24 when never saved) and saves values from the list; another value → 400 `invalid_period`; stale `version` → 409; Agent 403 on every route; tenant B never sees or changes tenant A's settings; `retention.updated` records old and new months, numbers only.
- **AC-2** (D6) Saving a shorter period without fresh re-auth → 403 `reauth_required`; a longer or equal one saves without re-auth; the preview counts conversations and leads the next run would delete under the proposed periods, holds applied.
- **AC-3** (GOV-06 conversations and attachments; UC-35 1–2) A run on or after 03:00 SGT deletes every conversation whose last message is older than the period, with every row in each `conversation` store of `RETENTION_STORES` (integration test on `seedSubject` data aged past the period: zero rows left per store), and enqueues its attachment keys; the agent-worker job removes them; a conversation with a recent message and tenant B's data are untouched.
- **AC-4** (GOV-06 leads) A lead with no activity for longer than the lead period is deleted; one whose contact has a conversation with a recent message is kept; a surviving lead superseded by a deleted one is unsuperseded.
- **AC-5** (D3) A contact cluster left with no conversation and no lead, untouched for the longer period, is deleted with its identities, consents, Telegram chats, handoff links and `audit_pii`; a contact with a surviving conversation or lead is kept.
- **AC-6** (D4) Data of a contact matching a live (open or verified) data request, and that request's conversation, is not deleted; after the request closes, the next run deletes it.
- **AC-7** (GOV-06 "Purge is recorded in the audit log"; UC-35 3; GOV-01) Each batch that deletes anything appends `retention.purged` with counts only, in the same transaction; `verifyChain` passes after a run; no audit entry is deleted (D1).
- **AC-8** (ADR-012) The run is once per SGT day per tenant, resumable: a run capped at `maxBatches` is completed by the next tick; a second run the same day deletes nothing and appends nothing; two concurrent batches for one tenant serialise on the advisory lock.
- **AC-9** (registry) The `RETENTION_STORES` test fails for a tenant table with no classification.
- **AC-10** (D10) The hosted privacy notice states the periods in force and changes when they are saved.
- **AC-11** (SCR-APP-047 p; NFR-09) The card per ui-design.md at 1440 and 375 px, axe clean (E2E in CI): view, save longer, save shorter through confirm with counts and re-auth, last run text.

## 7. Decisions

- **D1 — The audit log is not purged, so no checkpoint is built now.** D7 keeps entries for the life of the tenant plus 12 months (at least 24 months), so no entry of a live tenant is ever due; after tenant deletion, OI-5/Q5 keeps the chain 12 months in the locked archive and then removes it whole (FEAT-010). ADR-014 decision 7's checkpoint (FEAT-002 §8, FEAT-060 §8 expected it here) would be unused code touching the immutability trigger. Rejected: building the checkpoint and the verifier change now. Revisit: moderate (a migration and `verifyChain`), only if D7 changes to a fixed period.
- **D2 — Conversations age from their last message; leads from their last activity, including the contact's newest conversation.** Rejected: age from creation (would cut a long-running thread); lead age from `created_at` only (a customer still chatting loses their enquiry).
- **D3 — Contacts left with no conversation and no lead, untouched for the longer period, are deleted** with everything keyed to them (identities, consents, merges, Telegram chat, handoff links, audit personal data). Rejected: keeping contacts indefinitely (PDPA retention limitation; plan row "all contact-keyed tables"). Revisit: costly (deleted data can't return).
- **D4 — Data of a person with a live data-subject request is held** (exact identifier match on the request, plus the request's conversation) until the request is completed or closed. Rejected: purging regardless (could delete what an access request must export); pausing the tenant's whole purge while any request is open (one stale request would stop retention).
- **D5 — Periods are a fixed list, 6 months to 10 years (6, 12, 18, 24, 36, 60, 84, 120 months), default 24; no "keep forever".** A select, so there is no invalid input. Rejected: free number of months (typos like 2 instead of 24 delete data); no lower bound; an unlimited option (GOV-06 requires an automatic purge).
- **D6 — Shortening a period needs a confirm dialog with the preview counts and re-authentication; lengthening saves directly; changes apply from the next run.** AUTH-03 doesn't list retention, but shortening is a mass deletion like PDPA deletion. Rejected: no re-auth; a 7-day delay before a shorter period applies (more states, and a deliberate change would wait a week).
- **D7 — The scheduler runs the purge in the outbox zone, per tenant, in batches of 200 through `retention_purge_batch()`, with the audit entry and the file job in each batch's transaction; a capped run resumes on the next hourly tick. Files go through a `retention_objects` job on the agent-worker.** Rejected: fan-out jobs on the agent-worker (would grant the visitor zone a mass-delete function, ADR-009); one audit entry per run (a crash would leave committed deletions unrecorded).
- **D8 — A sibling function, not a refactor of `dsr_erase()`.** FEAT-061's function and tests stay untouched; the `RETENTION_STORES` registry test and a shared-fixture integration test (`seedSubject`, `rowsLeft`) catch drift. Rejected: extracting a shared delete core from `dsr_erase()` (re-verifying FEAT-061 for no user-visible gain). Revisit: moderate.
- **D9 — Left to others:** tracking rows (FEAT-029's own purge: events 180 days, choices 13 months, shorter than or close to the minimum period), data-request records (FEAT-061 D3, evidence, requester masked when erased), IDs-only rows (audit, usage, notifications, outbox), the KB (the business's own content; chat-export facts are redacted before mining). Corrections raised from purged conversations and their coaching replays are deleted (FEAT-061 D16's reasoning); accepted fact changes stay.
- **D10 — The hosted privacy notice states the periods in force**, rendered live, so it always matches what the purge does. Rejected: keeping the generic sentence (visitors can't tell how long).
- **D11 — Mockup not reviewed by Ken** (autonomous run); committed at `mockup/retention-mockup.html`; the UI build follows ui-design.md.
- **D12 — Runs that delete nothing are not audited; the card shows the last run from `retention_settings`.** Rejected: an audit entry every day per tenant (noise in the Audit log; the run state already proves the job ran).

## 8. Escalations and open items

- Copies outside the system (CSV exports, webhooks from FEAT-053, emails already sent) are outside the purge; the operations doc says so.
- Backups keep purged rows up to 35 days (NFR-08), as for DSR deletion (FEAT-061 D12).
- `usage_events` and `notifications` keep IDs of purged conversations that no longer resolve (as FEAT-061 §8).
- Ken's review: D1 (no audit purge) answers what FEAT-002 and FEAT-060 left for this feature; D3 and D6 are the ones that change data or friction.

## 9. Self-check

Every AC traces to GOV-06, UC-35 or GOV-01, or to a decision. Tenant ID from the session (API) or from the scheduler's own claim query (trusted source, ADR-005). New table: forced RLS, policy, `TENANT_SCOPED_TABLES`, RLS case, classified in `DSR_STORES` (`keep`: configuration) and `RETENTION_STORES`. Deletes only through a NOLOGIN-owned SECURITY DEFINER function; side effects (S3) through the outbox. Audit payloads are counts and months only. Governance imports nothing above it. IDs checked: GOV-06, GOV-01, UC-35, SCR-APP-047, ADR-005/009/012/014/015, NFR-08, NFR-09, D7, OI-5.
