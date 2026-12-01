# UI design: FEAT-070 — Operator console

> Screens: SCR-OPS-001, SCR-OPS-002, SCR-OPS-003, SCR-OPS-008 (new), SCR-APP-059 (tenant suspended, changed) · Design: [technical-design.md](technical-design.md) §3, §5.5, §5.6 · Mockup: [mockup/operator-console-mockup.html](mockup/operator-console-mockup.html) (not reviewed by Ken, D14)
> Status: designed · 2026-12-01

Read `docs/02-design/design.md` §4 (`button`, `input`/`field`, `select`, `table`, `chip`/`status-badge`, `alert`, `dialog`/`confirm-dialog`, `meta-grid`, section `card`, `empty-state`, `error-state`, `skeleton`, `toast`), §4.7 (`tenant-table`), §4.8 (data-view states) and §4.9 **OPS** (40 px table rows, body-sm in tables, dark sidebar `--color-text-primary` with inverted text, permanent "Operator console" label) before building. Only `var(--…)` tokens and `@kaki/ui` components (`Button`, `ConfirmDialog`, `FormDialog`, `MetaGrid`, `EmptyState`, `ErrorState`, `SkipLink`); no new tokens. The operator app has no `field.tsx`/`form.ts` of its own yet: copy the dashboard's small helpers into `apps/operator/src/lib/` (apps don't import each other).

## Shell (all signed-in operator screens)

- Keeps `shell.tsx`'s structure: skip link, dark sidebar `nav aria-label="Operator"`, top bar with the neutral "Operator console" label, `main#main`.
- **Sidebar entries (D15):** "Tenants" (`/tenants`, also current on `/tenants/:id`) and "Operator audit" (`/audit`) as real links with `aria-current="page"`; the other four entries are removed until built.
- **Top bar, right:** the operator's name and an account menu button (`aria-haspopup="menu"`, Radix dropdown as the dashboard's account menu): "Recovery codes…" (opens the regenerate dialog, step-up first), "Sign out", "Sign out everywhere" (confirm dialog: "Sign out of every device? You'll need your email link and authenticator code again."). Sign-out → `/sign-in` with the sent-state cleared.
- **Session ended** (401 `expired` from any call): navigate to `/sign-in` with `alert` info "Your session ended. Sign in again." Idle 30 min and 8 h limits come from the server; no client timer.

## SCR-OPS-001 — Operator sign-in

- **Strategy and source:** code-native (this section). **Routes:** `/sign-in`, `/verify?token=…`, `/two-step`, `/two-step/setup`. No sidebar; a centred card (max-width 420) with the wordmark "KakiAgent" and the "Operator console" label above the heading, so it can't be mistaken for the dashboard sign-in.
- **Contract bindings:** `POST /ops/v1/auth/link`, `POST /ops/v1/auth/verify`, `GET /ops/v1/me`, `POST /ops/v1/auth/enrol/start`, `POST /ops/v1/auth/enrol/confirm`, `POST /ops/v1/auth/challenge`.
- **Default:** heading "Operator sign-in"; field "Work email" (`type="email"`, `autocomplete="username"`, required); primary "Email me a sign-in link". Hint: "For KakiAgent staff only. Businesses sign in at the dashboard."
- **Sent:** heading "Check your email"; "If {email} is an operator account, a sign-in link is on its way. It works once, for 15 minutes." Secondary "Use a different email". Same text for any address (non-enumerating).
- **Rate limited (429):** `alert` warning under the field: "Too many sign-in links. Wait 15 minutes and try again."
- **Verifying** (`/verify`): skeleton line and "Signing you in…" with `aria-busy`; on success → `/two-step` (state `challenge`) or `/two-step/setup` (state `enrol`). The token is removed from the address bar with `history.replaceState` before the POST.
- **Link invalid (400):** heading "This link doesn't work"; "It may have expired or been used already. Links work once, for 15 minutes." Primary "Get a new link" → `/sign-in`.
- **Challenge** (`/two-step`): heading "Enter your authenticator code"; one field "6-digit code" — single `input type="text" inputmode="numeric" autocomplete="one-time-code" pattern="\d{6}" maxlength="6"` (never six boxes; Modern Web Guidance `sms-otp-form`); primary "Continue". Text button "Use a recovery code instead" swaps the field to "Recovery code" (`autocomplete="off"`, `spellcheck="false"`) and back. Wrong code: field error "That code didn't work. {n} tries left." (`aria-describedby`, focus stays in the field). Locked (423): `alert` danger "Too many wrong codes. Try again after {h:mm a}." and the field disabled. After a recovery code: toast "Recovery code used. {n} left." (warning style when ≤ 2: "Generate new ones from the account menu.").
- **Enrol** (`/two-step/setup`): heading "Set up your authenticator"; text "Operators must use an authenticator app. Scan this code, then enter the 6-digit code it shows." QR (`uqr` SVG, `role="img"`, `aria-label="QR code for your authenticator app"`) and below it "Can't scan? Enter this key:" with the base32 key in `mono`, grouped in fours, and a Copy button (announces "Copied"). Field and primary "Confirm" as in the challenge. Wrong code: "That code didn't work. Check the time on your phone and try again."
- **Recovery codes** (after enrol, and after regenerate): heading "Save your recovery codes"; text "Each code works once if you lose your authenticator. We won't show them again." The 10 codes in a two-column `mono` list; buttons "Copy codes" and "Download .txt" (a Blob link; the operator app is not sandboxed); checkbox "I've saved these codes" (required) enables primary "Continue to tenants".
- **Error (network/5xx):** `alert` danger in the card "Something went wrong. Try again." keeping typed input.

## SCR-OPS-002 — Tenants

- **Strategy and source:** code-native. **Route:** `/tenants` (home after sign-in). **Contract binding:** `GET /ops/v1/tenants`.
- **Layout:** page title "Tenants" with the total as a caption ("132 tenants"); a filter bar; the `tenant-table`; pagination.
- **Filter bar** (one `form role="search"`, wraps at narrow widths): search field "Search name or slug" (`type="search"`, debounced 300 ms); selects "Plan" (All plans / Trial / Starter / Growth / Pro), "State" (All / Active / Suspended), "Channels" (All / Any problem), checkbox "Over fair use"; select "Sort" (Name / Newest / Most conversations / Highest spend). Every select has a visible `<label htmlFor>` (STATE.md: no wrapping label). Filters live in the URL query, so Back and reload keep them; changing one resets to page 1.
- **Table** (`tenant-table`, design.md §4.7, OPS density): inside `div role="region" tabindex="0" aria-labelledby` the caption, with horizontal scroll at narrow widths (Modern Web Guidance `responsive-table`: semantic `<table>`, `<caption class="sr-only">Tenants</caption>`, row header = the business cell). Columns:
  1. **Business** (`th scope="row"`): name as the link to `/tenants/:id`, slug below in `mono` caption.
  2. **Plan:** chip `neutral` "Starter"/"Growth"/"Pro"; trial: chip `info` "Growth trial" with caption "{n} days left"; trial ended: chip `warning` "Trial ended" with caption "on Growth".
  3. **State:** chip `success` "Active" / chip `danger` "Suspended".
  4. **Conversations (month):** "1,240 / 3,000" (`num`) and a meter bar under it (`role="meter"`, `aria-valuenow`, `aria-valuemax` = fair use, `aria-valuetext` "1,240 of 3,000 conversations"); fill `--color-accent-default`, ≥ 80 % `--color-warning-default`, > 100 % `--color-danger-default` plus the text "Over fair use" (colour never alone).
  5. **LLM spend (7 days):** "US$4.12" right-aligned `num`.
  6. **Channels:** dots with text: "3 live", "1 problem" (danger dot + text), "None connected"; dots are decorative.
  7. **Last active:** relative ("2 h ago", "3 Dec") with `<time datetime>` and the full SGT date-time in `title`.
  8. **Created:** "12 Nov 2026".
- **Pagination:** "1–50 of 132" with "Previous"/"Next" buttons (disabled at the ends); focus moves to the table caption region after a page change.
- **States:** loading (8 skeleton rows in the final layout, `aria-busy` on `main`); empty ("No tenants yet. Businesses appear here when they sign up."); filtered-empty ("No tenants match these filters." [Clear filters]); error (`ErrorState` "We couldn't load tenants." [Try again], keeping the previous page if one was loaded).

## SCR-OPS-003 — Tenant

- **Strategy and source:** code-native. **Route:** `/tenants/:id`. **Contract bindings:** `GET /ops/v1/tenants/:id`, `PUT /ops/v1/tenants/:id/plan`, `POST /ops/v1/tenants/:id/suspend`, `POST /ops/v1/tenants/:id/unsuspend`, `POST /ops/v1/auth/step-up`.
- **Header:** back link "‹ Tenants" (returns to the list with its filters); title = business name; under it slug (`mono`), state chip and plan chip as in the list; right: link "Operator audit for this tenant" → `/audit?tenant=:id`.
- **Suspended banner** (state suspended): `alert` danger, lead "Suspended", body "Since {d MMM yyyy, h:mm a} by {operator} · {reason text}. The AI is stopped on every channel, the widget is off and the team can't open the dashboard. Nothing has been deleted." Action button "Unsuspend…".
- **Section cards** (`section.card`, FEAT-076 D12), in a two-column grid ≥ 1024 px, one column below:
  - **Plan:** `MetaGrid` "Plan" (Starter / Growth / Pro, with "(trial)"), "Trial" ("Ends {d MMM}" / "Ended {d MMM}; on Growth until a plan is assigned" / "—"), "Assigned" ("{d MMM yyyy} by {operator}" / "Not yet"), "Fair use" ("{n} conversations a month"). Button secondary "Change plan…".
  - **Usage:** `MetaGrid` "Conversations this month" ("{n} of {fair use}" + the meter), "Last month" n, "LLM spend this month" "US$…", "Last 30 days" "US$…", "Last active". Caption: "Spend is at model list prices in US dollars."
  - **Channels:** a small table (Channel, State "Live"/"Offline", Health "OK"/"Problem: {reason text}"/"Not checked", "Problem since"); empty: "No channels connected."
  - **Account:** `MetaGrid` "Created", "Owner" (name and email per Owner, email as plain text — no `mailto:` reliance), "Members" n, "Two-step required" Yes/No, "AI" "Running"/"Paused by the business".
  - **Status** (state active): text "Suspending stops the AI on every channel, turns the widget off and blocks the team's dashboard. Messages still arrive and nothing is deleted." Button `btn-danger` "Suspend…".
- **Change plan dialog** (`FormDialog`, title "Change plan for {name}"): radio group (`fieldset` + `legend` "Plan"): "Starter — widget + 1 channel, 100 pages, 50 files, 1,000 conversations a month", "Growth — all channels, 500 pages, 200 files, 3,000 conversations a month", "Pro — 2,000 pages, 1,000 files, webhooks, 10,000 conversations a month"; current plan preselected and marked "(current)". Note: "If the business uses more than the new plan allows, the Owner chooses what to pause. Nothing is deleted." Step-up field when needed (below). Primary "Change plan" (disabled while the current assigned plan is selected). 409 `same_plan` → field-level message "This is already the plan."
- **Suspend dialog** (`FormDialog`, danger, title "Suspend {name}?"): select "Reason" (required; "Acceptable Use Policy breach", "Security concern", "Abusive spend", "The business asked", "Other"); textarea "Note for operators" (optional, ≤ 500, live count "{n}/500", hint "Only operators see this. Don't include personal data."); consequence list (the Status card text). Step-up field. Primary `btn-danger` "Suspend business".
- **Unsuspend dialog** (`FormDialog`, title "Unsuspend {name}?"): text "The AI, widget and dashboard come back as they were before the suspension." Optional note. Step-up field. Primary "Unsuspend".
- **Step-up inside dialogs:** when `GET /me` says `stepUpFresh: false` (or an action returns 403 `step_up_required`), the dialog shows "Authenticator code" (same single OTP input as SCR-OPS-001, with "Use a recovery code instead") above the actions, hint "Needed for changes to a business. Valid for 10 minutes." Submit calls step-up, then the action, then retries once on `step_up_required`. Wrong code / locked errors as in the challenge, inside the dialog. Busy labels "Changing…", "Suspending…", "Unsuspending…".
- **After an action:** dialog closes, focus returns to the button that opened it (or the banner's heading after suspend/unsuspend), toast "Plan changed to Pro." / "{name} is suspended." / "{name} is active again."; the page data refreshes.
- **States:** loading (skeletons for header and four cards); not found (`EmptyState` "This tenant doesn't exist." [Back to tenants]); error (`ErrorState` with retry); conflict 409 `already_suspended`/`not_suspended` → refresh and `alert` info "Another operator changed this tenant. Check its state and try again."

## SCR-OPS-008 — Operator audit

- **Strategy and source:** code-native. **Route:** `/audit` (`?operator&action&tenant&from&to`). **Contract bindings:** `GET /ops/v1/audit`, `GET /ops/v1/operators`.
- **Layout:** title "Operator audit", caption "Every action an operator takes. Entries can't be changed or deleted."; filter bar; table; "Load more".
- **Filters:** select "Operator" (All + each, disabled ones marked "(disabled)"), select "Action" with `optgroup`s "Sign-in and account" / "Tenants" (texts below), "Tenant" — when the URL has `tenant`, a removable chip "Tenant: {name} ×" (no tenant search box in this feature), date fields "From" and "To" (`type="date"`, SGT, To ≥ From, else field error "End date is before start date"). "Clear filters".
- **Table** (OPS density, same region pattern): Time ("3 Dec 2026, 14:05:12", SGT, `<time>`), Operator (name, or "Command line"), Action (text below), Tenant (link to `/tenants/:id`, or "—"), Detail ("Growth → Pro"; reason text; the note in quotes; "Recovery code" for method), IP (`mono`).
- **Action texts:** signed in "Signed in", code failed "Wrong authenticator code", locked "Locked after wrong codes", enrolled "Set up authenticator", recovery code used "Used a recovery code", recovery codes regenerated "New recovery codes", step up "Confirmed with code", signed out "Signed out", signed out everywhere "Signed out everywhere", added "Operator added", disabled "Operator disabled", two-step reset "Authenticator reset", tenant viewed "Viewed tenant", plan changed "Changed plan", suspended "Suspended tenant", unsuspended "Unsuspended tenant". One map in `apps/operator/src/lib/audit.ts` with a unit test covering every `OPS_AUDIT_ACTIONS` code.
- **Paging:** "Load more" appends the next 50 (`nextCursor`); `aria-live="polite"` status "Showing {n} entries".
- **States:** loading (skeleton rows); empty with filters ("No entries match these filters." [Clear filters]); empty without ("No operator actions yet."); error (`ErrorState`, keeps loaded rows).

## SCR-APP-059 — Tenant suspended (dashboard, changed)

- **Trigger:** `/api/v1/me` `tenant.status === 'suspended'` (already handled in `app-shell.tsx`), or any API call answering 403 `tenant_suspended`, which refetches `/me`; realtime close 4403 does the same.
- **Content** (`pages/system.tsx` `TenantSuspended`): title "This account is suspended"; text "{Business name}'s KakiAgent account is suspended, so the assistant isn't replying and the dashboard is closed. Nothing has been deleted. Contact KakiAgent support to restore access." Buttons: secondary "Sign out"; when the user belongs to other workspaces, a list "Your other workspaces" with a "Switch" button each (existing workspaces lib). No reason is shown to members (D8: the operator explains it directly).
- **Audit log texts** (`lib/audit.ts`, SCR-APP-050 existing): `plan.changed` "Plan changed from {from} to {to}", `tenant.suspended` "Account suspended", `tenant.unsuspended` "Account restored"; actor label for `operator` entries "KakiAgent".

## Responsive and accessibility

- The console is a desk tool (ux-foundations: operators at a desk) but must not break at 375 px: sidebar collapses to the top (existing shell CSS), filter bar stacks, tables scroll inside their focusable region, dialogs become bottom sheets (design.md `dialog`). Axe at 1440 and 375 × 5000 in CI (STATE.md lesson), waiting for no `main [aria-busy="true"]`.
- Every control is named by its visible text (WCAG 2.5.3); status is never colour alone; focus is visible and returns to the opener after dialogs; the OTP input is one field.

## Tokens used

Existing tokens and components only: OPS density override, dark sidebar, `chip` (neutral, info, warning, success, danger), `alert` (danger, warning, info), `button` (primary, secondary, danger, ghost), section `card`, `MetaGrid`, `table`, `input`, `select`, `checkbox`, `dialog`, `toast`, `skeleton`, `EmptyState`/`ErrorState`. The meter reuses the dashboard's `.progress` track styling with `role="meter"`; spacing `--space-*`.

## Gaps and escalations

- Modern Web Guidance: searched "one time code input" (→ `sms-otp-form`) and "sortable data table" (→ `responsive-table`), retrieved both. Applied: single OTP input with `inputmode="numeric"`, `autocomplete="one-time-code"`, `pattern`/`maxlength` (SCR-OPS-001 and step-up); table wrapped in a focusable named region with a caption and row headers (SCR-OPS-002/008). Not applied: the guide's stacked-card table layout and `@container` queries (design.md §4.9 OPS keeps tables; horizontal scroll at 375 px), and WebOTP (codes come from an authenticator app, not SMS). Project rules won both conflicts.
- No usage charts (design.md data-visualisation gap, D11).
- Support access status on SCR-OPS-003 is FEAT-063's; the "deleting" state is FEAT-010's (D16).
- The mockup was not reviewed by Ken (D14).
