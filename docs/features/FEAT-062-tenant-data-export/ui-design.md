# UI design: FEAT-062 — Tenant data export

> Screens: SCR-APP-051 (new) · Design: [technical-design.md](technical-design.md) §3, §5.8 · Mockup: [mockup/export-mockup.html](mockup/export-mockup.html) (not reviewed by Ken, D14)
> Status: designed · 2026-11-30

Read `docs/02-design/design.md` §4 (`card` and section card, `button`, `alert`, `progress`, `meta-grid`, `chip`/`status-badge`, `empty-state`, `error-state`, `skeleton`, `toast`, `confirm-dialog`) and §4.10 (the sensitive-action sequence) before building. Only `var(--…)` tokens; no new tokens or components.

## SCR-APP-051 — Export all data

- **Strategy and source:** code-native (this section).
- **Route and roles:** `/settings/export`, Owner and Admin (`settings.manage`). Agents get the standard no-access state (as `/settings/audit`, FEAT-060); the Settings row has `managers: true`, so Agents don't see it.
- **Entry points:** Settings › Privacy and data, row "Export all data" with purpose "Download everything your business has stored with us" (after "Audit log"); the `export_ready`/`export_failed` alert emails; FEAT-010's delete-business flow.
- **Contract bindings:** `GET /api/v1/exports`, `POST /api/v1/exports`, `POST /api/v1/exports/:id/download`.
- **Layout:** page title "Export all data" with breadcrumb "Settings › Privacy and data"; one section card (`section.card`, FEAT-076 D12) titled "Your data export" holding the state below; under it a plain card "What's in the export" (always shown).
- **"What's in the export" card:** a short list: "Knowledge base: facts with their history, sources and uploaded files", "Conversations with every message and attachment", "Contacts, leads and consent records, including withdrawn consent", "Website visit records and data requests", "The audit log", "Your settings and team list". Then secondary text: "Files are CSV and JSON in one ZIP file, with a README that explains each one. Passwords, channel tokens and connection secrets are not included."

### States of the "Your data export" card

- **Loading:** skeleton of one line and a button; `main` has `aria-busy="true"` until loaded.
- **Error:** `error-state` inside the card: "We couldn't load your exports." [Try again].
- **Idle** (`latest` null): lede "We'll put all your business data in one ZIP file. It usually takes a few minutes, and we'll email you when it's ready. The download works for 24 hours." Primary button "Export all data".
- **Requesting:** clicking "Export all data" → `useReauthGuard().guard` (reauth dialog when stale) → POST; button busy "Starting…". Re-auth cancelled: nothing happens, no message. Success → toast "Export started. We'll email you when it's ready." and the running state.
- **Queued / running:** status badge `info` "Preparing" (the badge class `EventTimeline` uses for its current step); the `progress` bar (determinate when `progress` has a total, else indeterminate with no percentage) with the step label as its text: "Settings", "Knowledge base", "Conversations", "Contacts", "Leads", "Consent records", "Website visits", "Data requests", "Audit log", "Files", "Finishing" and "{done} of {total}" when known; queued shows "Waiting to start". Below: "You can leave this page. We'll email {requester name} when it's ready." `MetaGrid`: "Requested" "{d MMM yyyy, h:mm a} by {name}". No cancel button (the job is short; see Gaps). Polls every 5 s; a polite live region announces only step changes and completion, not every count.
- **Ready:** chip `success` "Ready"; `MetaGrid`: "Created" date-time, "Size" (`sizeText`), "Expires" "in {h} hours" / "in {m} minutes" (`expiryText`), "Downloads" n. Primary button "Download ZIP" → `useReauthGuard().guard` → POST download → `window.location.assign(url)`; busy "Preparing download…"; then toast "Download started." Secondary button "Export again" (enabled per the request rules below). Counts as a line under the grid: "{n} conversations · {n} messages · {n} contacts · {n} leads · {n} files" (zeros omitted).
- **Expired:** chip `neutral` "Expired"; text "This export expired on {d MMM, h:mm a} and its file was deleted." Primary "Export all data".
- **Failed:** `alert` danger inside the card: lead "The export didn't finish." body per `failure`: `internal` "Something went wrong while building it. Try again; if it keeps failing, contact support." / `timed_out` "It took too long. Try again; if it keeps failing, contact support." / `too_large` "Your data is too big for one download. Contact support and we'll prepare it for you." Primary "Try again" (not shown for `too_large`).
- **Too many requests** (`requestsLeft` 0, or 429 on POST): the request button is disabled with the hint below it "You can request up to 3 exports a day. Next one from {h:mm a, d MMM}." (`aria-describedby`).
- **Already running** (409 `export_running`, another manager started one): toast is not used; the card reloads into the running state with `alert` info "Someone on your team already started an export."
- **Download errors:** 410 → the card reloads into Expired; 409 `not_ready` → reloads; network → `alert` danger "We couldn't start the download. Try again."
- **Permission (Agent):** page-level no-access state (FEAT-060 pattern).

### Request rules shown on the page

"Export all data"/"Export again"/"Try again" are enabled when no export is queued or running and `requestsLeft > 0`.

- **Responsive:** single column at all widths, max content width as other settings pages; at < 640 px buttons are full width and the `MetaGrid` stacks; the reauth dialog becomes a bottom sheet per `dialog`. 375 px axe check uses 375 × 5000 and waits for no `main [aria-busy="true"]` (STATE.md, CI).
- **Accessibility:** the progress bar is a native `<progress>` (or `role=progressbar` with `aria-valuenow/max` and `aria-valuetext` "{step}: {done} of {total}"), named "Export progress"; live region `role=status` for step changes and "Your export is ready."; buttons named by their visible text (WCAG 2.5.3); chip text always present; focus moves to "Download ZIP" when the state turns ready only if focus was on the (now removed) request button, else stays.

## Settings list (SCR-APP-024, existing)

One new row in "Privacy and data": name "Export all data", purpose "Download everything your business has stored with us", `to: '/settings/export'`, `managers: true`.

## Audit log texts (SCR-APP-050, existing)

`lib/audit.ts` gains: `export.requested` "Requested a full data export", `export.completed` "Data export ready ({n} files)", `export.failed` "Data export failed", `export.downloaded` "Downloaded the data export", `export.expired` "Data export expired and was deleted".

## Tokens used

Existing tokens and `@kaki/ui` components only: section `card`, `button` (primary, secondary), `chip` (info, success, neutral), `progress`, `MetaGrid`, `alert` (danger, info), `error-state`, `skeleton`, `toast`, reauth dialog via `useReauthGuard`. Spacing `--space-*`.

## Gaps and escalations

- Modern Web Guidance: `pnpx modern-web-guidance@1.0.1 search` was refused by this session's command sandbox (as in FEAT-059 and FEAT-061), so no guide was read; the design follows design.md §4 and §4.10. The UI build may try again (progress bar and live-region patterns).
- No cancel for a running export (short job; documented above).
