# UI design: FEAT-072 — Security incident register and tenant notifications

> Screens: SCR-OPS-007 (Incidents: list `/incidents` and detail `/incidents/:id`, new); dashboard Audit log text only · Contracts: [technical-design.md](technical-design.md) §3 · Strategy: code-native, no mockup (D10) · Design system: `docs/02-design/design.md` (OPS density and dark chrome as built by FEAT-070/071; `meta-grid`, `alert`, `status-badge`, `table`, `FormDialog`)
> Status: designed · 2026-12-24

The console already has its shell, tables, filters, action dialogs and step-up (FEAT-070/071). Incidents reuses them. A notice can't be recalled, so the one dialog that sends it is deliberate: the exact text, who gets it, step-up, and focus starting on Cancel.

## SCR-OPS-007 — Incidents

### List (`/incidents?status=open|closed|all`)

- **Nav:** `NAV` item "Incidents" after "Alerts" (shield icon path, stroke style as the others). When `openCount > 0`: "Incidents" + count pill with visually hidden " open" (same pattern as Alerts; name keeps the visible text). Count from the list query, refetched every 60 s.
- **Layout:** title "Incidents", caption "Suspected and confirmed security incidents. Each affected business must be notified within 24 hours of confirming its data is affected." with a link "Incident runbook" (`RUNBOOK_URL` in `lib/incidents.ts`: the runbook on `main` in the public repo, the same default as the scheduler's `INCIDENT_RUNBOOK_URL`; opens in a new tab, visible "(opens in a new tab)" sr-only suffix); primary button "Record incident"; filter bar; table; "Load more".
- **Filter:** segmented radio group "Show": Open (default), Closed, All (URL-driven, like Alerts).
- **Table** (focusable region named by `<caption>` "Incidents", as SCR-OPS-006): Ref (link to detail, e.g. "INC-2026-003"), Title, Status (`status-badge` with icon + text: Suspected · Assessing · Confirmed · Closed: breach · Closed: not a breach), Businesses ("2 affected of 3 · 1 notified"), Next notice due ("by 25 Dec, 14:05" · "Overdue since 25 Dec, 14:05" with the warning icon and the word "Overdue" · "—"), Detected (SGT date and time, `<time>`).
- **Record incident** (`FormDialog`, no step-up: recording changes no tenant): Title (required, 120), How it was found (select: Operator alert, Report from a business, Sub-processor notice, Our staff, Other), Detected at (datetime-local in SGT, default now, not in the future), What happened (textarea, required, 4000; hint "Don't include customers' personal details. NRIC, card and bank numbers are masked."). Submit "Record incident" → navigates to the new detail page, focus on its `h1`.
- **States:** loading (skeleton rows, `main[aria-busy="true"]`); empty Open ("No open incidents."); empty Closed ("No closed incidents."); error (`ErrorState`, keeps loaded rows).

### Detail (`/incidents/:id`)

- **Header:** breadcrumb "Incidents" › ref; `h1` = title; status badge; buttons by status: "Start assessment" (suspected), "Close incident" (any open status); for closed, an `alert` (info) "Closed as {breach|not a breach} on {date}. {closedNote}". The runbook link repeats under the header.
- **Due banner:** when any affected business has no sent initial notice, an `alert` (warning when overdue, else info): "Notify {name} by {time}" (one line per business, earliest first) or "Overdue: {name} was due by {time}".
- **Assessment card** (`section.card`, heading "Assessment"): a form with Title, How it was found, Detected at, Occurred from / to (optional datetime-local pair, "Unknown" if empty), What happened, Cause, Kinds of data involved (checkbox group fieldset: Contact details, Conversation content, Uploaded files, Lead details, Staff accounts, Other), Likely impact, What we have done, What businesses should do. Read-only `meta-grid` view by default with "Edit assessment"; editing shows the form with "Save" / "Cancel". Leaving with unsaved changes asks "Discard changes?" in a `ConfirmDialog`. A 409 `stale` shows an inline `role="alert"`: "Someone else changed this incident. Reload to see their changes." with a "Reload" button (keeps the typed text until reloaded). Closed incidents show only the read-only view.
- **Businesses card** (heading "Businesses"): "Add businesses" opens a `FormDialog` with a tenant search (the Tenants list query, `?q=`, checkboxes, up to 200). Table: Business (link to `/tenants/:id`), State (Possible · Affected · Not affected, badge with icon), Confirmed (time or "—"), People affected ("about 120" · "Still being assessed"), Notice due ("by …" / "Overdue since …" / "Notified"), actions: "Mark affected" / "Mark not affected" for possible (Mark affected opens a small `FormDialog`: "People affected (estimate)" number, optional, plus optional note; text "The 24-hour notice clock starts now."), "Notify" for affected with no unsent notice ("Send update" once an initial is sent), each button named with the business (sr-only " {name}").
- **Notice dialog** (`ActionDialog` with step-up; title "Send security notice to {business}"): the subject and the exact plain text in a scrollable read-only region (`<pre>`-like block with wrapping, `tabIndex=0`, `role="region"`, name "Notice text"); "Goes to {n} people: the business's Owner and Admins."; when `missing` isn't empty, an `alert` (warning) "Still being assessed: cause, likely impact. You can send now and follow with an update."; the step-up code field when due; buttons "Cancel" (initial focus, D4) and "Send notice" (primary). Busy "Sending…". On 202 the dialog closes, a polite status "Notice queued for {business}" and the row shows "Queued at {time}"; focus returns to the row's button (now "Send update" disabled until sent) or, if gone, the Businesses heading. Errors inline in the dialog (`role="alert"`): `notice_pending` "A notice to this business is still being sent."; `no_support_email` "Set the platform support email before sending notices."; others the generic text.
- **Notices log** (heading "Notices sent", table): Business, Kind (Initial · Update), Queued (time + operator), Sent (time · "Sending, attempt {n}" · "Failed after 24 hours" with the danger icon and text), Recipients ("3 people"). Rows refetch every 15 s while any is unsent.
- **Timeline** (heading "Timeline", `<ol>` newest first, each item: `<time>` SGT, operator name or "System", and the event text, e.g. "Marked Kaki Bakery affected (about 120 people)", "Notice sent to Kaki Bakery (3 people)", plus the note in a muted paragraph when there is one). "Add note" (`FormDialog`, textarea 4000). Not `EventTimeline` (that component is for job steps in equal columns; this is an open-ended activity log).
- **Close incident** (`FormDialog`, no step-up: closing sends nothing): radio "Outcome" (Breach · Not a breach), "Closing note" (required). Server refusals shown inline: `tenants_pending` "Every affected business needs a sent notice, and no business can be left as possible." `tenants_affected` "A business is marked affected, so this can't close as not a breach."
- **States:** loading (skeleton cards, `aria-busy`); not found ("This incident doesn't exist." with a link back); error (`ErrorState` with Retry).

### Texts (`apps/operator/src/lib/incidents.ts`, one map per enum, unit-tested)

Status, outcome, source, data category, tenant state, notice kind, event kind texts as above; due texts via `lib/format.ts` (SGT). Operator audit texts for `incident.recorded` "Recorded incident", `incident.updated` "Updated incident assessment", `incident.status_changed` "Changed incident status", `incident.tenant_added` "Added a business to an incident", `incident.tenant_assessed` "Assessed a business for an incident", `incident.notice_queued` "Queued a security notice", `incident.noted` "Added an incident note". Alert kind texts in `lib/alerts.ts`: `incident_notice_due` "Incident notice due": "{ref}: notice to this business is due by {time}"; `incident_notice_failed` "Incident notice failed": "{ref}: notice couldn't be delivered after {attempts} attempts".

## Dashboard: Audit log (text only)

`incident.notified` → "Security incident notice sent to the Owner and Admins" (`apps/dashboard/src/lib/audit.ts`), with the ref from the payload shown like other codes. No new screen (D2).

## Responsive and accessibility

- Desk tool that works at 375 px: cards stack, tables scroll inside their focusable, positioned `.table-scroll` regions (STATE.md lesson: `.sr-only` cell text stays clipped), dialogs become bottom sheets (`FormDialog`). Axe at 1440 and 375 × 5000, waiting for no `main [aria-busy="true"]`.
- Status, overdue and failure always text plus icon, never colour alone. Every control named by its visible text (extra context only as sr-only suffixes). Datetime inputs labelled with "(Singapore time)".
- Live regions: one polite status line per page for queued/saved/added; the timeline is not live.

## Tokens used

The FEAT-070 OPS set (`--surface-*`, `--text-*`, `--border-*`, `--space-*`, `--radius-*`, `--warning-*`/`--danger-*`/`--info-*` for alert and badge icons beside text). No token changes.

## Gaps and escalations

- No tenant-side notices screen (D2); the email and the audit log entry are the tenant's record.
- No mockup (D10); Ken may review the screens after build.

## Modern Web Guidance (trial)

- Searched "confirmation dialog form"; retrieved `dialog`. Adopted: initial focus on the safe action in a confirmation that can't be undone (Cancel in the notice dialog), and an explicit discard confirmation for a dirty form (the assessment edit). Not adopted: native `<dialog>`/`closedby`/`command` markup, because the console's `ActionDialog`/`FormDialog` from `@kaki/ui` already handle focus return and dismissal (project wins).
- Searched "activity timeline list": no matching guide; plain `<ol>` per design.md lists.
