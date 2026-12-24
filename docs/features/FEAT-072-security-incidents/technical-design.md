# Technical design: FEAT-072 — Security incident register and tenant notifications

> Implements: GOV-10 (partial: the runbook's tabletop test before pilot go-live is Ken's, D7) · Realizes: UC-38 (steps 1–4) · Screens: SCR-OPS-007 (Incidents, new: list and detail) (see [ui-design.md](ui-design.md)); dashboard Audit log text only · ADRs: ADR-005, ADR-012, ADR-014, ADR-015, ADR-020, ADR-021
> Status: designed · 2026-12-24 (M5 run: decisions D1–D10 taken under the M5 rule, logged in `docs/build/m5-decision-log.md` rows 123–127)

## 1. Intent

GOV-10 makes the platform, as the tenants' data intermediary, record suspected breaches, assess them, and notify each affected tenant within 24 hours of confirming that its data is affected, with the facts the tenant needs for its own PDPC notification; notifications and their timings are recorded, and a runbook exists and is tested once before pilot go-live. This feature builds:

1. **An incident register** in the operator console (SCR-OPS-007): record a suspected incident, assess it (what happened, when, cause, data categories, containment), list the tenants that may be affected and confirm or rule out each one, then close it as a breach or not a breach. Every change lands on the incident's timeline and in the operator audit.
2. **Tenant notices**: for each confirmed tenant the operator reviews a notice built from the assessment (plus the tenant's own count of affected people), confirms with step-up, and the scheduler emails it to the tenant's active Owner and Admins. The 24-hour clock runs from the tenant's confirmation; the console shows the due time, an operator alert fires at 12 hours if nothing has been sent, and every queue, send, retry and failure is recorded with its time. Updates can follow as further notices.
3. **The runbook** `docs/operations/incident-runbook.md`, linked from the console, from operator alert emails and from the AWS alarm descriptions.

PDPA background (PDPC, *Guide on Managing and Notifying Data Breaches*, checked 2026-12-24): an organisation assesses a suspected breach within 30 calendar days and, if notifiable, notifies PDPC within 3 calendar days of that assessment; a data intermediary notifies the organisation without undue delay. The notice carries the facts PDPC's form asks for (§5.3).

## 2. Codebase context

- **Operator console** (FEAT-070/071): `/ops/v1` scope in `apps/api/src/operator.ts` (`opFrom`, `requireStepUp` → 403 `step_up_required`, `OPS_ERRORS`, `ipOf`); zone `operator` (`app_operator`); platform tables with `target_tenant_id` and no FK (`operator_audit`, `operator_alerts`); tenant names through `ops_tenant_names()`; `operatorAudit` (identity `operators/audit.ts`) is the only `operator_audit` writer, with per-action detail shapes. Console app `apps/operator` (`NAV` in `shell.tsx`, `parts/action-dialog.tsx` + `use-step-up.ts`, `lib/format.ts` SGT texts, `lib/audit.ts`).
- **Operator alerts** (FEAT-071): `operator_alerts` written only through `kaki_ops_alerts` functions; the scheduler's `spend-alerts.ts` tick (`SPEND_SWEEP_MS`, hourly) sweeps then emails new alerts to active operators (`ops_alerts_to_email`, `ops_alert_recipients`).
- **Tenant audit chain**: `audit.append(tx, tenantId, { action, actorType, actorId, subjectType, subjectId, payload })` with codes only (`auditCode`); dashboard texts in `apps/dashboard/src/lib/audit.ts`.
- **PII masking**: `piiMask(text)` in `@kaki/platform` (NRIC, card, bank numbers; ADR-015).
- **Mailer**: the scheduler's `Mailer` (`@kaki/platform` `mailer.ts`), already used for operator alerts.
- **Member alerts** (FEAT-052 `notify`): fixed per-kind texts, mutable and quiet-hours aware, Telegram copies; not used here (D2).

## 3. API contracts (`packages/contracts/src/index.ts`, new section `// ---- Security incidents (GOV-10; FEAT-072 §3)`)

- Enums: `INCIDENT_STATUSES = ['suspected', 'assessing', 'confirmed', 'closed']`; `INCIDENT_OUTCOMES = ['breach', 'not_breach']`; `INCIDENT_SOURCES = ['operator_alert', 'tenant_report', 'sub_processor', 'staff', 'other']`; `INCIDENT_DATA_CATEGORIES = ['contact_details', 'conversation_content', 'uploaded_files', 'lead_details', 'staff_accounts', 'other']`; `INCIDENT_TENANT_STATES = ['possible', 'affected', 'not_affected']`; `INCIDENT_NOTICE_KINDS = ['initial', 'update']`.
- Text fields: `IncidentText = z.string().trim().min(1).max(4000)`; `title` max 120. All stored after `piiMask` (D6).
- `OpsIncidentSummary = { id, ref: 'INC-YYYY-NNN', title, status, outcome: null | outcome, detectedAt, tenants: { total, affected, notified, overdue }, nextDueAt: datetime | null }`.
- `OpsIncidentNotice = { id, kind, queuedAt, queuedBy: { id, name }, sentAt: null | datetime, recipients: int | null, attempts: int, failedAt: null | datetime }`.
- `OpsIncidentTenant = { tenant: { id, name }, state, addedAt, confirmedAt: null | datetime, dueAt: null | datetime (confirmedAt + 24 h), individuals: int | null, overdue: boolean, notices: OpsIncidentNotice[] }`.
- `OpsIncidentEvent = { id, at, kind: INCIDENT_EVENT_KINDS, operator: null | { id, name }, tenant: null | { id, name }, note: string | null }` with `INCIDENT_EVENT_KINDS = ['recorded', 'updated', 'status_changed', 'tenant_added', 'tenant_affected', 'tenant_not_affected', 'notice_queued', 'notice_sent', 'notice_failed', 'note', 'closed']`.
- `OpsIncident = OpsIncidentSummary & { source, detectedAt, occurredFrom: null | datetime, occurredTo: null | datetime, summary, cause: null | text, dataCategories: category[], harm: null | text, containment: null | text, tenantSteps: null | text, closedNote: null | text, version: int, tenants: OpsIncidentTenant[], events: OpsIncidentEvent[] }`.
- `OpsIncidentNoticePreview = { subject: string, text: string, recipients: int, missing: ('occurred' | 'cause' | 'harm' | 'containment' | 'individuals')[] }` (missing facts render as "Still being assessed"; the UI warns, it doesn't block).
- Bodies: `OpsIncidentCreate = { title, source, detectedAt (≤ now), summary }`; `OpsIncidentUpdate = { version, ...partial of title/source/detectedAt/occurredFrom/occurredTo/summary/cause/dataCategories/harm/containment/tenantSteps }`; `OpsIncidentStatusBody = { version, status: 'assessing' | 'confirmed' | 'closed', outcome? (required for closed), note? (required for closed) }`; `OpsIncidentTenantsBody = { tenantIds: uuid[1..200] }`; `OpsIncidentTenantBody = { state: 'affected' | 'not_affected', individuals?: int 0–10,000,000 | null, note? }`; `OpsIncidentNoticeBody = { kind }`; `OpsIncidentNoteBody = { note }`; `OpsIncidentQuery = { status?: 'open' | 'closed' | 'all' (default open), cursor? }`; `OpsIncidentList = { incidents: OpsIncidentSummary[], nextCursor, openCount }`.
- Routes (all `opFrom`; writes audited):
  - `GET /ops/v1/incidents` → `OpsIncidentList` (open first by `nextDueAt` then `detectedAt` desc; 50 per page).
  - `POST /ops/v1/incidents` → 201 `OpsIncident`. `GET /ops/v1/incidents/:id` → `OpsIncident`. `PATCH /ops/v1/incidents/:id` → `OpsIncident` (409 `stale` on version mismatch; 409 `incident_closed`).
  - `POST /ops/v1/incidents/:id/status` → `OpsIncident`. Moves only forward (`suspected → assessing → confirmed → closed`, `suspected|assessing → closed`); closing as `breach` needs every `affected` tenant to have a sent initial notice and no `possible` tenant (409 `tenants_pending`); closing as `not_breach` needs no `affected` tenant (409 `tenants_affected`).
  - `POST /ops/v1/incidents/:id/tenants` → `OpsIncident` (adds as `possible`; existing ones ignored; unknown or purged tenant → 404 `tenant_not_found`).
  - `PATCH /ops/v1/incidents/:id/tenants/:tenantId` → `OpsIncident`. `affected` sets `confirmed_at` once (never moved later; D3) and moves a `suspected|assessing` incident to `confirmed`; `affected → not_affected` is refused once a notice exists (409 `notice_sent`).
  - `GET /ops/v1/incidents/:id/tenants/:tenantId/notice-preview?kind=` → `OpsIncidentNoticePreview` (409 `not_affected` unless `affected`).
  - `POST /ops/v1/incidents/:id/tenants/:tenantId/notices` → 202 `OpsIncident`. **Step-up** (D4). One unsent notice per tenant at a time (409 `notice_pending`); `update` needs a sent `initial` (409 `no_initial`); no `SUPPORT_EMAIL` → 409 `no_support_email`.
  - `POST /ops/v1/incidents/:id/notes` → `OpsIncident`.
- Operator audit actions: `incident.recorded`, `incident.updated`, `incident.status_changed`, `incident.tenant_added`, `incident.tenant_assessed`, `incident.notice_queued`, `incident.noted` (detail: `{ incidentId, ref }` plus codes: `status`, `outcome`, `state`, `kind`; never text). Tenant-scoped ones carry the tenant.
- Operator alert kinds (FEAT-071 list) gain `incident_notice_due` (`detail { incidentId, ref, confirmedAt, dueAt }`) and `incident_notice_failed` (`{ incidentId, ref, attempts }`).
- Tenant audit action `incident.notified` (subject `incident`, payload `{ ref, kind }`), dashboard text "Security incident notice sent to the Owner and Admins".

## 4. Schema changes (`0070_security_incidents.sql`, then `pnpm db:generate`)

Platform tables, like `operator_alerts`: not tenant-scoped, not in `TENANT_SCOPED_TABLES`, the store registries, `tenant_purge()` or the export; no FK to `tenants`, so a purge leaves the register intact (it holds no personal data: D6).

- `incidents`: `id uuid pk`, `ref text unique` (`INC-<SGT year>-<3-digit seq>`, from `incident_next_ref()` on a per-year counter row under `for update`), `title`, `status` check, `outcome` check null, `source` check, `detected_at`, `occurred_from`, `occurred_to` (check from ≤ to), `summary`, `cause`, `data_categories text[]` (check ⊆ list), `harm`, `containment`, `tenant_steps`, `closed_note`, `closed_at`, `created_by uuid references operators`, `created_at`, `updated_at`, `version int`; check `(status = 'closed') = (outcome is not null and closed_at is not null)`. Index `(status, detected_at desc)`.
- `incident_tenants`: pk `(incident_id, target_tenant_id)`, `state` check, `added_at`, `added_by`, `confirmed_at`, `assessed_by`, `individuals int` (check ≥ 0).
- `incident_notices`: `id uuid pk`, `incident_id`, `target_tenant_id` (FK to `incident_tenants`), `kind` check, `subject text`, `body text` (the exact text sent, frozen at queue time), `queued_at`, `queued_by references operators`, `next_attempt_at`, `attempts int default 0`, `sent_at`, `recipients int`, `failed_at`; unique partial index one unsent (`sent_at is null and failed_at is null`) per `(incident_id, target_tenant_id)`; index `next_attempt_at where sent_at is null and failed_at is null`.
- `incident_events`: append-only timeline: `id`, `incident_id`, `at`, `kind` check, `operator_id` null, `target_tenant_id` null, `notice_id` null, `note text` null (masked).
- Grants: `app_operator` SELECT, INSERT on all four; UPDATE on `incidents` (all but `id`, `ref`, `created_*`), on `incident_tenants (state, confirmed_at, assessed_by, individuals)`; no UPDATE on `incident_notices` or `incident_events`; no DELETE anywhere. A trigger refuses UPDATE/DELETE on `incident_events` for every role (append-only). Tenant zones get nothing.
- Functions (SECURITY DEFINER, owned by a new NOLOGIN `kaki_incidents`, `search_path` pinned), EXECUTE to `app_outbox` (scheduler):
  - `incident_notices_due(p_now, p_limit)` → `{ id, incident_id, ref, target_tenant_id, subject, body, attempts }[]`, claiming with `for update skip locked` and pushing `next_attempt_at` 10 min ahead so a crashed run retries.
  - `incident_notice_recipients(p_tenant)` → active Owner and Admin emails of that tenant (membership `active`, user not disabled). Read in memory only; never stored (only the count is).
  - `incident_notice_result(p_id, p_ok, p_recipients, p_now)`: ok → `sent_at`, `recipients`, `notice_sent` event; not ok → `attempts + 1`, backoff (1, 5, 15, 30, 60 min, then hourly) and, once `p_now - queued_at ≥ 24 h`, `failed_at` + `notice_failed` event + an `incident_notice_failed` operator alert. Idempotent on an already-sent row.
  - `ops_incident_due_sweep(p_now)`: raises one `incident_notice_due` operator alert per affected tenant whose `confirmed_at ≤ now − 12 h` with no sent notice (dedupe `incident_due:<incident>:<tenant>`); returns the count. Owned by `kaki_ops_alerts` (it writes `operator_alerts`).
- `operator_alerts` kind check widened with the two kinds; `ops_alerts_to_email` unchanged (it emails any kind).
- `operator_audit` action check widened (`OPS_AUDIT_ACTIONS`).

## 5. Component design

### 5.1 Register (`@kaki/tenancy/admin` `incidents.ts`, routes in a new `apps/api/src/operator-incidents.ts` registered from `operator.ts`'s scope)

- `listIncidents`, `getIncident` (one read: incident, tenants with names via `ops_tenant_names()`, notices with operator names, events newest first), `recordIncident`, `updateIncident`, `setIncidentStatus`, `addIncidentTenants`, `assessIncidentTenant`, `queueIncidentNotice`, `noteIncident`. Each write is one transaction on the operator zone: the change, an `incident_events` row, and `operatorAudit(...)`; text through `piiMask` first. Errors as typed classes mapped in `OPS_ERRORS` (`stale`, `incident_closed`, `tenants_pending`, `tenants_affected`, `notice_sent`, `notice_pending`, `no_initial`, `not_affected`, `tenant_not_found`, `no_support_email`).
- Adding tenants checks each id with `ops_tenant()` (exists and not purged; deleting tenants are allowed: they are still the organisation).
- `affected` computes nothing about people; `individuals` is the operator's estimate, null = "still being assessed".

### 5.2 Notices (`@kaki/governance` `incidents/notice.ts`, pure)

- `renderIncidentNotice(input) → { subject, text, missing }`, input = incident fields + tenant name + individuals + kind + support email + runbook-free tenant guidance. Plain-text email (no HTML), English, no links that sign in. Subject: initial "Security incident notice {ref}: your business data was affected"; update "Update to security incident {ref}".
- `queueIncidentNotice` renders on the server (the preview route renders the same function), stores `subject` and `body` frozen, `next_attempt_at = now()`, writes `notice_queued`, and audits. Nothing is emailed in the request (ADR-012: the send is the scheduler's).

### 5.3 Notice content (the facts for the tenant's PDPC assessment)

Sections, each "Still being assessed" when empty: what happened (summary); when it happened (occurred from/to, SGT) and when we found it (detected); how we found it (source text); cause; the kinds of data involved (category texts); how many of your customers or staff are affected (individuals, "about N"); likely impact (harm); what we have done (containment); what you should do (tenant steps, then fixed text: "Under the PDPA you must assess within 30 days whether this breach is notifiable, and if it is, notify PDPC within 3 calendar days of that assessment and tell affected people where required. PDPC's guide: https://www.pdpc.gov.sg/report-data-breach."); who to contact (the platform support email: the api's `SUPPORT_EMAIL`, passed to the notice at queue time; the api refuses to queue a notice when it is unset, 409 `no_support_email`, so a notice always names a contact); reference and the time this notice was prepared. No personal data of individuals is ever included (D6).

### 5.4 Sending (`@kaki/governance` `incidents/send.ts` `sendIncidentNotices(outboxDb, mailer, now)`; scheduler `incident-notices.ts`, `INCIDENT_SWEEP_MS` default 60 000)

- Each tick: `incident_notices_due(now, 20)`; for each, `incident_notice_recipients(tenant)`, one email to each address (same subject and body), then `incident_notice_result(id, ok, count, now)`; ok = at least one accepted and none refused permanently; zero recipients is not ok (retries, then fails and alerts). On ok, append `incident.notified` to the tenant's chain under `withTenant` (codes only). Logs counts and ids only.
- Same tick: `ops_incident_due_sweep(now)`; the existing hourly operator-alert email picks up the new alerts (≤ 1 h later), and the 12-hour margin leaves time inside the 24 hours. Due and failed alert emails add "Runbook: {RUNBOOK_URL}" (config `INCIDENT_RUNBOOK_URL`, default the GitHub path of the runbook on `main`).

### 5.5 Runbook and alarms

- `docs/operations/incident-runbook.md`: roles (operator on duty, Ken as decision-maker), triggers (operator alerts, AWS alarms, GuardDuty, a tenant report, a sub-processor notice), steps mirroring UC-38 with the console actions, the 24-hour tenant clock and the 12-hour alert, evidence to keep (incident ref, CloudWatch log queries, audit verify `pnpm audit:verify`), containment levers (kill switch, suspend tenant, revoke sessions, rotate secrets), notice checklist (§5.3), closing criteria, and a "Tabletop test" section with a scenario and a record table (date, participants, findings) to fill in before pilot go-live.
- Terraform: alarm descriptions append ` Runbook: ${var.incident_runbook_url}` (modules with alarms: `mail`; any later alarm follows), variable passed from `envs/prod`; `terraform test` asserts the description contains the runbook URL.

### 5.6 UI (session 2; ui-design.md)

Console `/incidents` list and `/incidents/:id` detail, `NAV` entry, notice preview dialog with step-up; operator and dashboard audit texts.

## 6. Acceptance criteria

- **AC-1** (UC-38 step 1) An operator records an incident (title, source, detected time, summary); it gets the next `INC-YYYY-NNN` ref in SGT year order, status `suspected`, a `recorded` event and one `incident.recorded` operator audit entry; a detected time in the future → 400; without a session → 401; an NRIC or card number typed in the summary is stored masked (api + db integration).
- **AC-2** (UC-38 step 2) Updating assessment fields bumps `version` and writes one `updated` event; a stale `version` → 409 `stale`; status moves only forward; a closed incident refuses changes (409 `incident_closed`); `occurred_from > occurred_to` → 400.
- **AC-3** (UC-38 step 2, scope) Adding tenants lists them as `possible` with names; a purged or unknown id → 404; marking one `affected` sets `confirmed_at` and `dueAt = confirmedAt + 24 h`, moves the incident to `confirmed`, and a second `affected` call keeps the first `confirmed_at`; `not_affected` after a notice → 409 `notice_sent`.
- **AC-4** (GOV-10 "facts each tenant needs") The preview for an affected tenant contains the ref, summary, occurred/detected times in SGT, cause, data categories, the tenant's own individuals count (not another tenant's), harm, containment, tenant steps, the PDPC text and the support contact; empty facts read "Still being assessed" and are listed in `missing`; no other tenant's name appears (unit tests on `renderIncidentNotice` + one api test).
- **AC-5** (GOV-10 notify; D4) Queuing a notice without a recent step-up → 403 `step_up_required`; with it → 202, a notice row with the frozen body, a `notice_queued` event and one `incident.notice_queued` audit entry; a second while one is unsent → 409 `notice_pending`; `update` before a sent `initial` → 409 `no_initial`; for a `possible` tenant → 409.
- **AC-6** (GOV-10 "within 24 hours", "notifications and their timing are recorded") The send sweep emails the frozen notice to every active Owner and Admin of that tenant only (not Agents, not removed members, not another tenant's staff: fake mailer), sets `sent_at` and `recipients`, writes `notice_sent` and one tenant chain entry `incident.notified` with codes only; a second sweep sends nothing; a failed send retries with backoff and after 24 h sets `failed_at`, a `notice_failed` event and one `incident_notice_failed` operator alert; explicit `now` everywhere (governance integration).
- **AC-7** (GOV-10 24-hour clock; NFR-20) `ops_incident_due_sweep` raises one `incident_notice_due` alert for a tenant confirmed 12 h ago with no sent notice, none at 11 h 59 min, none once a notice is sent, and never twice; the summary's `overdue` is true after 24 h without a sent notice and `nextDueAt` is the earliest unsent due time.
- **AC-8** (UC-38 step 4, closing) Closing as `breach` with a `possible` tenant or an affected tenant without a sent initial notice → 409 `tenants_pending`; closing as `not_breach` with an affected tenant → 409 `tenants_affected`; a valid close sets outcome, `closed_at`, the note and a `closed` event; closed incidents list under Closed.
- **AC-9** (isolation, ADR-005/014) `app_dashboard`, `app_visitor`, `app_ingest` and `app_outbox` can't SELECT the four tables; `app_operator` can't UPDATE or DELETE `incident_events` or `incident_notices`, or change an incident's `ref`; the events trigger refuses UPDATE/DELETE for the table owner too (db integration).
- **AC-10** (runbook, alarms) `docs/operations/incident-runbook.md` exists with the sections in §5.5; `terraform test` asserts the alarm description carries the runbook URL; operator due/failed alert emails carry it.
- **AC-11** (SCR-OPS-007 list) The Incidents page lists open incidents with ref, title, status, tenant counts and the next due time (overdue shown in text, not colour alone), Open/Closed/All filter, Record incident form, empty, loading and error states; axe passes at 1440 and 375 × 5000 (E2E).
- **AC-12** (SCR-OPS-007 detail) The detail page edits the assessment (stale conflict message), adds tenants, marks affected/not affected with the individuals count, previews and sends a notice through step-up with focus starting on Cancel, shows each notice's queued/sent times and the timeline, and closes the incident; axe passes at 1440 and 375 × 5000 (E2E, with the sweep run by the E2E scheduler or the test helper).
- **AC-13** (tenant side) The tenant's Audit log shows "Security incident notice sent to the Owner and Admins" for `incident.notified` (dashboard unit test on the text map).

## 7. Decisions

- **D1** The register is four platform tables in the operator zone (incident, affected tenants, notices, append-only timeline), keyed by `target_tenant_id` without an FK so a purge leaves the record. Rejected: tenant-scoped notice rows (every registry, purge and export entry for a record the platform must keep as intermediary).
- **D2** Tenant notification = a plain-text email with the whole notice to the tenant's active Owner and Admins, sent by the scheduler with retries for 24 h, plus a codes-only `incident.notified` entry in the tenant's audit chain. Rejected: the member alert system (fixed texts, mutable by preference, Telegram copies of breach facts); a dashboard notices screen (a new SCR ID and module for one email; follow-up if pilots want it).
- **D3** The 24-hour clock is per tenant from the moment the operator marks that tenant `affected` (`confirmed_at`, set once); the console shows the due time and overdue state, and an operator alert fires at 12 h without a sent notice. Rejected: a clock from detection (GOV-10 says "of confirming that their data is affected").
- **D4** Sending a notice needs step-up and a confirmation dialog showing the exact text and recipient count, with focus starting on Cancel (it can't be recalled). Corrections and progress go out as `update` notices. The body is frozen at queue time, so the record shows exactly what was sent.
- **D5** Status flow `suspected → assessing → confirmed → closed` (closing straight from `suspected`/`assessing` as `not_breach` allowed); closing as `breach` needs every affected tenant notified and no tenant left `possible`.
- **D6** The register holds no personal data of individuals: operator text goes through `piiMask` (NRIC, card and bank numbers masked), recipient addresses are read at send time and only their count is stored, and the notice has counts and categories only. Kept with no retention purge (the platform's breach record; GOV-06 periods are tenants' data). Recorded for architecture §12.
- **D7** The runbook ships with this feature; its tabletop test is a pending action for Ken before pilot go-live (GOV-10's criterion), so GOV-10 stays partial until the test is recorded in the runbook.
- **D8** Ops recipients get incident emails only through the two operator alert kinds (due at 12 h, failed after 24 h) on the existing hourly alert email; recording an incident emails no one (operators are already handling it).
- **D9** Notices are English only (dashboard and staff emails are English; zh is visitor-side only).
- **D10** UI built code-native from ui-design.md, reusing the console's table, filter, action dialog and step-up parts; no mockup.

## 8. Escalations and open items

- Ken's review (non-blocking): D2 (email only, no tenant screen), D3/D8 (12-hour alert on the hourly email), D6 (no retention purge).
- Tabletop test before pilot go-live: pending actions (Ken).
- Live email delivery and alarm wiring are checked at MD (no AWS account yet, P1).
- `SUPPORT_EMAIL` is optional in the api config today; queuing a notice needs it (409 `no_support_email`), and `gen-local-env.mjs` writes a local value.

## 9. Self-check

Every AC traces to GOV-10, UC-38 or NFR-20's alert handling. Tenant IDs come from the operator's selection checked by `ops_tenant()`, never from a tenant request. No tenant-scoped table is added (registries unchanged); tenant zones can't read the register. Side effects: the email is sent by the scheduler from rows written in the operator's transaction (ADR-012 pattern without an SQS topic, like FEAT-071's alert email). The tenant chain gets codes only; no PII is stored (ADR-014, ADR-015). No model, widget or channel change.
