# Retention purge (GOV-06; FEAT-059)

How long a business keeps chat data and enquiries, and what the daily purge deletes. Design: `docs/features/FEAT-059-retention-purge/technical-design.md`.

## The periods

An Owner or Admin chooses them on **Settings → Privacy and data → How long we keep data**, from a fixed list: 6, 12, 18, 24, 36, 60, 84 or 120 months (D5). Both default to **24 months** until someone saves. Shortening a period needs a fresh sign-in check and shows how much the next run would delete (D6); lengthening saves directly. Changes apply from the next run. The hosted privacy notice states the periods in force (D10).

- **Conversations** (with their attachments) age from their **last message** (D2).
- **Leads** age from their last activity: created, updated, status changed, or the newest message of any conversation the contact (or a contact merged into it) still has (D2).
- **Contacts** left with no conversation and no lead are deleted once untouched for the **longer** of the two periods (D3).

## The run

The scheduler ticks hourly (`RETENTION_SWEEP_MS`). From **03:00 Singapore time** each tenant gets one run per day (`retention_claim_due()`); tenants without settings get a default row then. A run deletes in batches of `RETENTION_BATCH` (200) rows per stage, each batch one transaction through `retention_purge_batch()`, owned by the NOLOGIN role `kaki_retention_purge`:

1. Conversations past the period, children first (the order of FEAT-061's `dsr_erase()`): coaching replays and the corrections raised from them, approvals and their link nonces, escalations, takeover rows, memory, handoff links, suggestions, email attachments (their S3 keys collected), deliveries, email headers and threads, contact-less consents, messages, the conversations. A contact's consent stays, without the conversation link; a lead loses its conversation link.
2. Leads past the period. A surviving lead superseded by a deleted one becomes unsuperseded.
3. Contact clusters left with nothing: identities, merges, Telegram chat links, handoff links, consents, audit personal data (`audit_pii`) and the contacts.

Each batch that deletes anything appends a `retention.purged` audit entry with counts only (conversations, messages, attachments, leads, contacts), and a `retention_objects` job per 1,000 attachment keys, in the same transaction (D7). The agent-worker deletes those files from S3 and appends `retention.objects_removed` with the count; a redelivered job deletes and audits again. A tenant whose run reaches `RETENTION_MAX_BATCHES` (25) batches stays incomplete and the next tick continues it. Runs that delete nothing are not audited (D12); the settings card shows the last run from `retention_settings`.

Which store does what is listed in `RETENTION_STORES` (`packages/governance/src/retention/stores.ts`); its test fails when a new tenant table isn't classified.

## Holds

Data of a person with a live data-subject request (open or verified) is not purged: contacts whose email, phone or Telegram ID (or a stored identity) exactly matches the request, or that the request names, with their whole merge cluster, plus the request's own conversation. Once the request is completed or closed, the next run deletes what is due (D4).

## What is kept, and why

- **The audit log.** Entries are IDs, codes and counts only, kept for the life of the tenant plus 12 months (D7 of the SRS); no entry of a live tenant is ever due, so the chain is not pruned and still verifies after a purge (FEAT-059 D1). Personal data referenced from it (`audit_pii`) goes with its contact.
- **Data-request records** (FEAT-061 D3), as evidence, with the requester masked once erased.
- **IDs-only rows** (usage events, notifications, outbox): they keep IDs that no longer resolve.
- **The knowledge base**: the business's own content; chat-export facts are redacted before mining (D9).
- **Tracking rows** have their own, shorter purge (FEAT-029: events 180 days, choices 13 months).

## Outside the purge

- **Backups**: deleted rows stay in database snapshots until they age out, **35 days** (NFR-08, `BACKUP_RETENTION_DAYS`), as for data-subject deletions.
- Copies outside the system: CSV exports, webhook deliveries, emails already sent.

## Reading a run

In the dashboard's Audit log, filter by `retention.purged` (one entry per batch, counts only) and `retention.objects_removed`. `retention_settings.last_run_on`, `last_counts` and `run_complete` hold the day's totals; the scheduler logs counts per tenant (`retention purge`).
