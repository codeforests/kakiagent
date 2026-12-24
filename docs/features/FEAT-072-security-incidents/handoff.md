# Handoff: FEAT-072 — Security incident register and tenant notifications
Branch: feat/FEAT-072-security-incidents · PR: none · Updated: 2026-12-24 by build (backend)
Stage done: build (T1–T5 of 10)
Next: build (UI, T6–T10) — kickoff: "Build FEAT-072 (UI) on branch feat/FEAT-072-security-incidents. Read docs/build/STATE.md, then run .claude/skills/feature-stage/SKILL.md, stage build."

## What the next stage needs
- Routes (all in `apps/api/src/operator-incidents.ts`): `GET/POST /ops/v1/incidents`, `GET/PATCH /incidents/:id`, `POST /incidents/:id/status`, `POST /incidents/:id/tenants`, `PATCH /incidents/:id/tenants/:tenantId`, `GET …/notice-preview?kind=`, `POST …/notices` (step-up, 202), `POST /incidents/:id/notes`. Contracts: section "Security incidents" (`OpsIncident*`, `INCIDENT_*` enums, `INCIDENT_NOTICE_MISSING`).
- **Deviation:** design §3 gave `OpsIncident.tenants` two meanings. Detail keeps the summary counts in `tenantCounts`; `tenants` is the `OpsIncidentTenant[]` list. List rows (`OpsIncidentSummary`) keep `tenants` as counts.
- Errors (409 unless noted): `stale`, `incident_closed`, `wrong_state` (backward or same status), `tenants_pending`, `tenants_affected`, `notice_sent` (not_affected after any notice; or a second initial once one was sent), `notice_pending`, `no_initial`, `not_affected`, `tenant_not_found` (404), `no_support_email`; future `detectedAt` or from > to → 400 `bad_request`.
- Notes are allowed on a closed incident (timeline only); the preview works on a closed incident, queuing doesn't. A failed initial notice can be queued again.
- Timeline events carry the operator's note only: `status_changed` doesn't say which status (show "Status changed"; the incident's current status is on the page). Marking the first tenant affected adds a `status_changed` event and moves the incident to `confirmed`.
- A notice counts as sent when at least one recipient accepted it; `recipients` is that count. Sends go plain text only (platform `Email.html: ''` now means no HTML part).
- New SQL `incident_notice_recipient_count(tenant)` (EXECUTE app_operator) feeds the preview's `recipients`.
- Operator alert kinds gain `incident_notice_due` / `incident_notice_failed` (`OpsAlertDetail` variants with `incidentId`, `ref`): the console's Alerts page needs texts for them (T6, `lib/` alert texts), linking to `/incidents/:id`.
- Operator audit texts for the 7 `incident.*` actions (T6). Tenant chain action `incident.notified` (payload `ref` lower-cased, `kind`) for T8.
- E2E (T9): the scheduler sends within `INCIDENT_SWEEP_MS` (60 s); `SUPPORT_EMAIL=support@kakiagent.test` comes from `gen-local-env.mjs` (CI runs it). The notice reaches Mailpit as plain text.

## Left to CI or later
- E2E (`incidents.e2e.ts`) and screen axe runs in the verify stage's GitHub CI; live SES delivery and alarm wiring at MD.
- Full `pnpm lint`, `pnpm typecheck`, `pnpm test` are T10's (UI session).

## Pending for Ken
- Non-blocking review: decision-log rows 122–127 (D2 email only, D3/D8 12-hour alert, D6 no retention purge).
- Tabletop test of the incident runbook before pilot go-live (GOV-10 stays partial until recorded; section "Tabletop test" in `docs/operations/incident-runbook.md`).
