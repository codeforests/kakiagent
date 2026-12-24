# Technical design: FEAT-073 — Legal documents, versions, re-acceptance and sub-processor notices

> Implements: AUTH-08 (versions, Owner re-acceptance, go-live against current versions; partial: the full legal text awaits legal review, SRS §8 item 3), GOV-07 (published document versions and the 30-day sub-processor notice; partial: full DPA text after legal review, live email at MD), GOV-11 (partial: transfers published and versioned with the sub-processor list) · Realizes: UC-01 (step: accept the current versions), UC-34 (operator administration) · Screens: SCR-OPS-009 (Legal documents, new), SCR-APP-047 (re-acceptance state, upcoming changes), SCR-APP-003 and `/legal/:document` (versions from the database) (see [ui-design.md](ui-design.md)) · ADRs: ADR-005, ADR-012, ADR-014, ADR-019, ADR-020
> Status: designed · 2026-12-24 (M5 run: decisions D1–D11 taken under the M5 rule, logged in `docs/build/m5-decision-log.md` rows 129–134)

## 1. Intent

Today the Terms of Service, Acceptable Use Policy and DPA versions are constants in `@kaki/identity` (`CURRENT_TERMS`, FEAT-005 D9) and the sub-processor list is a code registry in `@kaki/governance` (FEAT-058 D5). AUTH-08 needs material changes to be re-accepted by the Owner and go-live to check the *current* versions; GOV-07 needs tenants told 30 days before a sub-processor is added. This feature:

1. Moves the documents into a versioned platform table, `legal_documents`, published by an operator from the console (SCR-OPS-009): ToS, AUP, DPA (with an optional plain text body, a change summary and a material flag) and the sub-processor list (a snapshot of the code registry, with its transfers).
2. Schedules versions: a material terms version, or a sub-processor version that adds a sub-processor or moves processing, takes effect no sooner than 30 days after publishing, and every affected tenant is emailed at publish (Owner for terms; Owner and Admins for sub-processors). Other versions take effect from the chosen day without email or re-acceptance.
3. Tracks acceptance: the Owner accepts a material version from Privacy and data (early, during the notice period) or, once it is in effect, from a sign-in gate; the operator sees who has accepted. Go-live readiness checks the versions in effect.
4. Renders the Privacy page lists, the data-flow and DPA PDFs and the hosted privacy notice from the versions in effect, and shows upcoming changes.

## 2. Codebase context

- **Terms today:** `packages/identity/src/terms.ts` (`CURRENT_TERMS`, `termsAreCurrent`, `termsAccepted(tx, tenantId)` used by tenancy `goLiveReadiness` item `terms`); `createWorkspace` (identity zone) inserts one `terms_acceptances` row per document and audits `terms.accepted`; `GET /api/v1/auth/options` returns the versions to SCR-APP-003; dashboard `pages/legal.tsx` shows title and version only. `terms_acceptances (tenant_id, id, user_id, document ∈ tos|aup|dpa, version text, accepted_at)`, forced RLS, `app_identity` INSERT, `app_dashboard` SELECT. Dev seed accepts `SEED_TERMS_VERSION = '2026-10-20'`.
- **Privacy (FEAT-058):** governance `registry.ts` (`SUB_PROCESSORS`, `TRANSFERS`, `DOCUMENTS_UPDATED_ON`), `documents.ts` (`dataFlowPdf()`, `dpaPdf({ dpaVersion })`, pdf-lib, WinAnsi, deterministic), `notice-template.ts`; `apps/api/src/privacy.ts` (`GET /api/v1/settings/privacy` with `documents` and `terms`, PDFs cached per process); dashboard `pages/privacy-parts.tsx` `DocumentsSection`, `TermsSection` (read-only, "You'll be asked to accept it the next time you sign in").
- **Operator console (FEAT-070–072):** `/ops/v1` scope in `operator.ts` (`opFrom`, `requireStepUp`, `OPS_ERRORS`), zone `operator`, platform tables with `target_tenant_id` and no FK, `ops_tenant_names()`, `operatorAudit`. FEAT-072's notice pipeline is the pattern for emails: rows written in the operator transaction, NOLOGIN functions for the scheduler (`*_due` claim with `skip locked`, `*_recipients`, `*_result` with backoff), a codes-only tenant chain entry on success.
- **Dependencies:** identity depends on governance; tenancy on both. So the legal domain lives in governance and identity's `terms.ts` calls it.
- **Config:** api `SUPPORT_EMAIL` (optional), `PUBLIC_APP_URL` (the dashboard origin).

## 3. API contracts (`packages/contracts/src/index.ts`, new section `// ---- Legal documents (AUTH-08, GOV-07; FEAT-073 §3)`)

- Enums: `LEGAL_DOCUMENTS = ['tos', 'aup', 'dpa', 'subprocessors']` (the existing `TermsDocument` stays `tos|aup|dpa`); `LEGAL_VERSION_STATUSES = ['current', 'scheduled', 'superseded', 'withdrawn']`; `TERMS_STATES = ['ok', 'due', 'required']`.
- `LegalVersionLabel = z.string().trim().regex(/^[0-9A-Za-z][0-9A-Za-z.-]{0,31}$/)`; `LegalSummary = z.string().trim().min(1).max(2000)`; `LegalBody = z.string().max(200000)` (plain text; paragraphs split on blank lines).
- `SubProcessorSnapshot = { subProcessors: SubProcessor[], transfers: Transfer[] }` (the FEAT-058 item shapes, moved here and reused by `PrivacyDocuments`); `SnapshotDiff = { added: string[], removed: string[], changed: { name, fields: ('service'|'purpose'|'location'|'dataAtRest')[] }[], transfersChanged: boolean, needsNotice: boolean }` (sub-processors keyed by `name`; `needsNotice` = any added, any `location`/`dataAtRest` change, or a transfer added or its `to` changed).
- **Public:** `GET /api/v1/legal/:document?version=` (tos|aup|dpa; no session) → `LegalDocumentView = { document, title, version, effectiveOn: 'YYYY-MM-DD', summary, body: string | null, upcoming: { version, effectiveOn } | null }` (without `version`: the one in effect; with it: any published, non-withdrawn version; 404 otherwise). `GET /api/v1/auth/options` keeps its shape, filled from the versions in effect.
- **Dashboard:**
  - `GET /api/v1/terms` (any member) → `TermsStatus = { documents: { document, title, state, accepted: { version, acceptedAt } | null, current: { version, effectiveOn }, toAccept: { version, effectiveOn, summary } | null }[], subProcessorChange: { version, effectiveOn, added: string[], changed: string[] } | null, canAccept: boolean }`. `state`: `required` when the latest material version in effect isn't accepted (by it or a later version), `due` when a scheduled material version isn't accepted, else `ok`; `toAccept` is the newest non-withdrawn material version not yet accepted.
  - `POST /api/v1/terms/accept` (capability `terms.accept`, Owner only; no re-auth, D11) body `TermsAcceptBody = { versions: { document, version }[1..3] }` → `TermsStatus`; the list must equal the server's `toAccept` set (409 `terms_changed`); one `terms_acceptances` row per document, audit `terms.accepted` (existing action, payload `{ tos?, aup?, dpa? }` version codes, `reason: 'reaccept'`).
  - `PrivacySettingsResponse`: `documents` gains `version`, `effectiveOn` (replacing `updatedOn`), `upcoming: { version, effectiveOn, diff: SnapshotDiff, subProcessors, transfers } | null`; `dpaVersion` is the DPA in effect; `terms` becomes `TermsStatus`.
- **Operator** (all `opFrom`; writes step-up and audited):
  - `OpsLegalVersionSummary = { id, document, version, summary, material, publishedAt, publishedBy: { id, name } | null, effectiveAt, withdrawnAt: datetime | null, status, acceptance: { accepted, total } | null (material terms only), notices: { total, sent, failed, pending } | null }`.
  - `GET /ops/v1/legal` → `{ documents: { document, title, current: OpsLegalVersionSummary, scheduled: OpsLegalVersionSummary | null, history: OpsLegalVersionSummary[] (newest first, ≤ 50) }[], registry: { snapshot: SubProcessorSnapshot, diff: SnapshotDiff } (code registry vs the newest non-withdrawn list), earliest: { notice: 'YYYY-MM-DD', immediate: 'YYYY-MM-DD' } (SGT) }`.
  - `GET /ops/v1/legal/versions/:id` → `OpsLegalVersion = OpsLegalVersionSummary & { title, body, snapshot: SubProcessorSnapshot | null, diff: SnapshotDiff | null, noticeText: string | null, businesses: { tenant: { id, name }, acceptedAt: datetime | null, notice: { sentAt, failedAt, attempts, recipients } | null }[] }` (businesses: every non-deleting tenant for material terms; notice rows only for sub-processors).
  - `POST /ops/v1/legal/versions` **step-up** body `OpsLegalPublish = { document, version, summary, effectiveOn, material?: boolean (terms only, required), body?: LegalBody (terms only) }` → 201 `OpsLegalVersion`. Sub-processor versions take the code registry snapshot on the server (no body). Errors: 409 `version_exists`, 409 `version_scheduled` (one scheduled per document), 409 `no_changes` (sub-processors equal to the newest list), 400 `effective_too_soon` (`{ earliest }`), 400 `effective_in_past`, 400 `unsupported_characters` (DPA body outside WinAnsi, `{ char }`), 409 `no_support_email` when a notice is needed and `SUPPORT_EMAIL` is unset.
  - `POST /ops/v1/legal/versions/:id/withdraw` **step-up** → `OpsLegalVersion`; 409 `not_scheduled`.
  - Operator audit actions `legal.published`, `legal.withdrawn` (detail `{ versionId, document, version: auditCode, material, notices: count }`).
- Tenant audit action `legal.notified` (subject `legal_document`, payload `{ document, version, kind: 'notice' | 'withdrawn' }`), dashboard texts in ui-design.

## 4. Schema changes (`0071_legal_documents.sql`, then `pnpm db:generate`)

Platform tables (not tenant-scoped; not in `TENANT_SCOPED_TABLES`, the store registries, `tenant_purge()` or the export), like FEAT-072's.

- `legal_documents`: `id uuid pk`, `document` check (4 kinds), `seq int` (per document, from `max+1` under a per-document advisory lock), `version text` (unique per document), `title text`, `summary text`, `body text` null, `snapshot jsonb` null (check: `snapshot is not null` iff `document = 'subprocessors'`; `body` null for sub-processors), `material bool` (false for sub-processors), `needs_notice bool`, `notice_subject text` null, `notice_body text` null, `withdrawal_body text` null (frozen texts), `published_at`, `published_by uuid references operators` null (seed rows), `effective_at timestamptz`, `withdrawn_at`, `withdrawn_by`. Unique partial index: one scheduled (`withdrawn_at is null`, effective in the future can't be indexed, so the publish function checks under the advisory lock). Trigger: UPDATE may only set `withdrawn_at`/`withdrawn_by`, once, before `effective_at`; DELETE refused (every role).
- Seed rows: `tos`, `aup`, `dpa` version `2026-10-20`, effective `2026-10-20 00:00 +08`, material, summary "First version."; `subprocessors` version `2026-10-27` with the FEAT-058 registry as JSON (copied into the migration).
- `legal_notices`: `id uuid pk`, `version_id` FK, `target_tenant_id` (no FK), `kind` check (`notice`, `withdrawn`), `roles text[]` (`{owner}` or `{owner,admin}`), `queued_at`, `next_attempt_at`, `attempts`, `sent_at`, `recipients int`, `failed_at`, `cancelled_at`; unique `(version_id, target_tenant_id, kind)`; index on `next_attempt_at` where unsent, not failed, not cancelled.
- Grants: SELECT on `legal_documents` to `app_dashboard`, `app_identity`, `app_visitor`, `app_operator`, `app_outbox` (published legal text is public); INSERT and UPDATE (`withdrawn_at`, `withdrawn_by`) to `app_operator`; `legal_notices` SELECT to `app_operator` only, written through functions. `terms_acceptances`: INSERT to `app_dashboard` (RLS `WITH CHECK` already tenant-bound).
- Functions (SECURITY DEFINER, `search_path` pinned, NOLOGIN owner `kaki_legal`):
  - `legal_notice_fanout(p_version, p_kind)` (EXECUTE `app_operator`): `notice` → one row per tenant not `deleting` (roles from the document); `withdrawn` → cancels unsent `notice` rows and adds a `withdrawn` row for each tenant whose notice was sent. Returns the count.
  - `ops_legal_acceptance(p_version)` (EXECUTE `app_operator`): per non-deleting tenant, `accepted_at` of its earliest acceptance of this version or a later one (by `seq`).
  - `legal_notices_due(p_now, p_limit)`, `legal_notice_recipients(p_tenant, p_roles)` (active members with those roles, user active), `legal_notice_result(p_id, p_ok, p_recipients, p_now)` (EXECUTE `app_outbox`): as FEAT-072's incident trio (claim pushes `next_attempt_at` 10 min; backoff 1, 5, 15, 30, 60 min then hourly; after 24 h `failed_at`); a cancelled or withdrawn version's notice is never claimed.

## 5. Component design

### 5.1 Legal domain (`@kaki/governance` `legal/`)

- `versions.ts`: `legalVersions(tx, now)` → per document the version in effect (newest non-withdrawn with `effective_at ≤ now`), the scheduled one, and the history; `versionByLabel`; `effectiveSnapshot(tx, now)` (snapshot + version + effectiveOn), `effectiveDpa(tx, now)`.
- `diff.ts` (pure): `snapshotDiff(prev, next)`; `registrySnapshot()` from `SUB_PROCESSORS`/`TRANSFERS` (the code registry stays where changes are proposed, D2).
- `rules.ts` (pure): `earliestEffective(now, needsNotice)` (SGT date; notice → publish date + 30 days), `effectiveAtOf(date, now)` (today → `now`, later → 00:00 SGT that day), `needsNotice(document, material, diff)`.
- `notice.ts` (pure): `renderLegalNotice({ document, title, version, effectiveOn, summary, diff, appUrl, supportEmail })` → `{ subject, text }` and `renderLegalWithdrawal(...)`; plain text, English, no tenant data. Terms: "We're updating our {title}. Version {v} takes effect on {d MMM yyyy}. What's changing: {summary}. Read it: {appUrl}/legal/{doc}?version={v}. Your business's Owner needs to accept it in Settings → Privacy and data. Your assistant keeps working either way." Sub-processors: the added names with service, purpose and location, changed locations, "If you object, reply to {supportEmail} before {date}."
- `publish.ts`: `publishLegalVersion(opTx, input, { now, supportEmail, appUrl })` — validates (§3 errors), takes the advisory lock, inserts with the frozen notice text, calls `legal_notice_fanout` when `needs_notice`, audits. `withdrawLegalVersion(opTx, id, now)`. Typed errors mapped in `OPS_ERRORS`.
- `status.ts`: `termsStatus(tx, tenantId, now)` (dashboard zone) and `acceptTerms(tx, { tenantId, userId, versions, now })`.
- `send.ts`: `sendLegalNotices(outboxDb, mailer, now)` (FEAT-072 `send.ts` shape; on success `legal.notified` in the tenant chain under `withTenant`).
- `documents.ts`/`notice-template.ts` take the snapshot and DPA version (and DPA body) as input instead of reading the registry; PDFs are cached in the api by version id.

### 5.2 Identity and readiness

- `terms.ts`: `CURRENT_TERMS` removed; `currentTerms(tx, now)` (the three in effect, with titles), `termsAreCurrent(tx, accepted, now)`, `termsAccepted(tx, tenantId, now)` = `termsStatus` has no `required` document. `createWorkspace` and `/auth/options` read the versions in effect; tenancy `goLiveReadiness` passes `now`. Capability `terms.accept` (Owner).

### 5.3 API

- `apps/api/src/legal.ts` `registerLegalRoutes`: public `GET /api/v1/legal/:document`, dashboard `GET /api/v1/terms`, `POST /api/v1/terms/accept`. `privacy.ts` builds `documents`/`terms` from §5.1 and the hosted notice from the snapshot in effect.
- `apps/api/src/operator-legal.ts` `registerLegalOpsRoutes` (called from `operator.ts`'s scope), as FEAT-072.

### 5.4 Scheduler

`apps/scheduler-worker/src/legal-notices.ts` (`LEGAL_SWEEP_MS`, default 60 000) calls `sendLegalNotices`; `.env.example` updated.

### 5.5 UI (session 2; ui-design.md)

Console `/legal` and `/legal/versions/:id`; dashboard Terms section with Review and accept, upcoming sub-processor change, the Owner banner (`due`) and the sign-in gate (`required`), `/legal/:document` with text and upcoming version; audit texts.

## 6. Acceptance criteria

- **AC-1** (AUTH-08 version recorded) The migration seeds the three terms at `2026-10-20` and the sub-processor list; `/auth/options` and `createWorkspace` use the versions in effect; signing up with an outdated version → 409 `terms_outdated` (existing code); the dev seed's acceptances stay current (identity + api integration).
- **AC-2** (GOV-07 publish; D1, D6) Publishing needs step-up (403 `step_up_required` without); a new label → 201 with status `scheduled` or `current`; a duplicate label → 409 `version_exists`; a second scheduled version → 409 `version_scheduled`; an unchanged sub-processor list → 409 `no_changes`; a DPA body with a non-WinAnsi character → 400 `unsupported_characters`; versions can't be updated except withdrawal and never deleted, by any role (api + db integration).
- **AC-3** (GOV-07 "30 days before"; D3) A material terms version or a sub-processor version whose diff adds a sub-processor or changes a location effective sooner than publish date + 30 SGT days → 400 `effective_too_soon` with `earliest`; a non-material version effective today is `current` at once; `snapshotDiff` unit tests cover added, removed, wording-only (no notice), location and data-at-rest changes and transfers.
- **AC-4** (GOV-07 notification; D5) Publishing a notice version queues one notice per non-deleting tenant; the sweep emails material terms to the Owner only and sub-processor notices to the Owner and Admins (not Agents, not removed members, not other tenants: fake mailer) with the frozen text, records `sent_at`/`recipients`, writes one `legal.notified` chain entry with codes only, never sends twice, retries with backoff and fails after 24 h; withdrawing cancels unsent notices and emails a withdrawal to tenants already notified; explicit `now` (governance integration).
- **AC-5** (AUTH-08 re-acceptance) `GET /terms` is `due` for a scheduled material version, `required` once it is in effect, `ok` after acceptance or for a non-material version; `POST /terms/accept` by the Owner records the versions and audits `terms.accepted`; by an Admin or Agent → 403; a stale list → 409 `terms_changed`; accepting early during the notice period keeps the state `ok` after the effective date; tenant B's acceptance never changes tenant A's state (api integration).
- **AC-6** (AUTH-08 "no tenant can go live without the current versions") `goLiveReadiness` `terms` is false while any document is `required` and true after acceptance; go-live is refused meanwhile (tenancy integration).
- **AC-7** (GOV-07, GOV-11 in-app documents) Privacy and data, the data-flow PDF, the DPA PDF and the hosted notice show the sub-processor list and DPA version in effect, and the upcoming change with its date and diff; after the effective date the new list is shown (api integration with `now`; PDF text checked as in FEAT-058).
- **AC-8** (operator tracking) `GET /ops/v1/legal/versions/:id` lists every non-deleting tenant with its acceptance time for material terms, and notice progress for sub-processors; counts in the summary match (api integration).
- **AC-9** (SCR-OPS-009) The Legal documents page lists the four documents with version in effect, scheduled version and history, publishes through step-up with the earliest date enforced in the form, shows the registry diff for sub-processors, withdraws a scheduled version, and the version page tracks acceptance and notices; empty, loading and error states; axe passes at 1440 and 375 × 5000 (E2E).
- **AC-10** (SCR-APP-047, gate, banner, legal page) The Owner sees the `due` banner and accepts from Privacy and data; the Owner with a `required` document sees the gate and can accept or sign out, while Admins and Agents use the dashboard normally; `/legal/:document` shows the version, effective date, text and upcoming version; axe passes (E2E for `due`; stubbed-API render for `required`, D9).
- **AC-11** (audit texts) Dashboard text for `legal.notified` and the re-acceptance `terms.accepted`; console texts for `legal.published`/`legal.withdrawn` (unit tests on the maps).

## 7. Decisions

- **D1** Documents are immutable rows in a platform table `legal_documents`; one scheduled version per document; a scheduled version can be withdrawn before it takes effect, never edited. Rejected: editable drafts (the record must show what tenants were told).
- **D2** The sub-processor list version is a snapshot of the code registry (with its transfers), published from the console. A new sub-processor still arrives by PR (ADR-007/ADR-019 gate); the runbook rule is not to enable it in production before its version takes effect. Rejected: entering sub-processors in the console (the code would drift from what is published).
- **D3** Notice rule: material terms versions and sub-processor versions that add a sub-processor, change a location or start storing data at rest take effect no sooner than publish date + 30 SGT days and email every tenant at publish; other versions take effect from the chosen day (today = at once) with no email and no re-acceptance.
- **D4** Re-acceptance: only the Owner accepts (`terms.accept`), early from Privacy and data during the notice; once a material version is in effect and not accepted, the Owner's dashboard shows a gate until they accept or sign out, and go-live readiness fails. Admins, Agents, visitors and the AI are unaffected. Rejected: closing the send gate or taking live channels offline (stops a business's service for a paperwork lapse); a banner only (would not "require" re-acceptance).
- **D5** Emails go to the Owner for terms and to the Owner and Admins for sub-processor changes, skipping deleting tenants; retries for 24 h, then failed rows show on the version page (no operator alert); a codes-only `legal.notified` chain entry per sent notice; withdrawal emails tenants already told and cancels the rest.
- **D6** Publishing and withdrawing need step-up (they email every tenant and change what binds them).
- **D7** Text: an optional plain-text body per terms version, shown on `/legal/:document` and in the DPA PDF (WinAnsi only, the PDF font); until legal review supplies it (SRS §8 item 3), the existing "full text before the pilot" note shows. English only.
- **D8** The Privacy page, PDFs and hosted notice render from the versions in effect; PDFs cached per version id.
- **D9** E2E publishes only a scheduled material ToS version (banner, email, early acceptance, tracking) and withdraws it, so shared dev tenants never reach the gate; the gate is covered by API integration and a stubbed-API render.
- **D10** UI code-native from ui-design.md, no mockup.
- **D11** Accepting terms is not on the AUTH-03 re-auth list, so no re-auth; the session is enough.

## 8. Escalations and open items

- Ken's review (non-blocking): D3 (30 days also for material terms), D4 (Owner gate, service unaffected), D5 (no operator alert on failed notices).
- Legal review of ToS, AUP, DPA text before pilot (existing pending action); publishing the reviewed text is an operator step after MD.
- Live email at MD (no SES yet).

## 9. Self-check

Every AC traces to AUTH-08, GOV-07, GOV-11, UC-01 or UC-34. Tenant IDs come from the session (dashboard) or `ops_tenant`-checked operator selections; no tenant-scoped table is added (the platform tables hold no personal data: counts only). Emails are sent by the scheduler from rows written in the operator transaction (ADR-012 pattern as FEAT-072). Chain entries carry codes only (ADR-014). No model, widget or channel change.
