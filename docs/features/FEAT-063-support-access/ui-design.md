# UI design: FEAT-063 — Support access grants

> Screens: SCR-APP-052 (new), SCR-OPS-004 (new), SCR-OPS-003 (changed: Support access card), dashboard banner "Support access active" (design.md §4.3 `banner` 4), SCR-APP-050 (changed: audit texts) · Design: [technical-design.md](technical-design.md) §3, §5.6 · Mockup: [mockup/support-access-mockup.html](mockup/support-access-mockup.html) (not reviewed by Ken, D10)
> Status: designed · 2026-12-01
> Mockup restyled to Harbour v2 on 2026-12-13 (Ken found the first mockup didn't follow FEAT-076; layout, copy and states unchanged). Ken decided on 2026-12-13 that the page-level destructive trigger is `danger-ghost` per design.md §4.1, with the filled `danger` button only in the confirm dialog; this overrides `btn-danger` for that trigger below. The shipped page still uses `btn-danger` there (follow-up for Ken to schedule).

Read `docs/02-design/design.md` §4.3 (`banner`, `alert`, `dialog`, `toast`), §4 `button`, `checkbox`, `radio`, `textarea`, `table`, `chip`, `meta-grid`, section `card`, §4.7 `support-access-banner`, §4.8 data-view states, §4.9 OPS, and the sensitive-action sequence (trigger → confirm with consequences → re-auth → server → toast) before building. Only `var(--…)` tokens and existing `@kaki/ui` components (`Button`, `FormDialog`, `ConfirmDialog`, `MetaGrid`, `EmptyState`, `ErrorState`); no new tokens. Times are SGT, "16:30, 3 Dec" format via each app's existing date helpers.

## SCR-APP-052 — Support access (dashboard, Owner)

- **Route** `/settings/support-access`; Settings index row "Support access — Let KakiAgent support see your account, read-only, for a set time" (Owners only, D11). **Contract bindings:** `GET/POST /api/v1/support-access`, `POST /api/v1/support-access/:id/revoke`.
- **Header:** h1 "Support access"; lead "KakiAgent support can't see your conversations or knowledge unless you let them. Access is read-only, ends on its own, and everything they look at is in your Audit log."
- **State none** (no live grant): section card "No one from support has access" with `EmptyState`-style text and primary button "Grant access…".
- **State active:** section card with `alert` info lead "Support can see {areas} until {16:30, 3 Dec}" (areas: "conversations", "knowledge", "conversations and knowledge"); `MetaGrid`: "Granted" ("{time} by {Owner name}"), "Ends" (time + "in {n} h {m} min" computed on render), "What they can see" (list), "Your note" (or "—"), "Used by" ("{operator name}, since {time}" + chip `info` "Viewing now" while a session is open; "Not used yet"). Button `btn-danger` "Revoke access…".
- **Grant dialog** (`FormDialog`, title "Grant support access"): fieldset `legend` "What can support see?" with two checkboxes: "Conversations — your inbox and message history" / "Knowledge — your facts and sources"; none ticked; error on submit "Choose at least one." Radio group `legend` "For how long?" "1 hour" (selected) / "4 hours" / "24 hours". Textarea "What do you need help with? (optional)", hint "Support sees this. Don't include customers' personal details." live count "{n}/500". Consequence text: "Support can only look, not change anything. You can revoke access at any time." Primary "Grant access" → `useReauthGuard` (re-auth dialog when needed) → toast "Support access granted until {time}." Focus returns to the page's h1 after success, to the trigger on cancel. 409 `grant_exists` → refresh + `alert` info in dialog "Access is already granted. Revoke it first to change it."
- **Revoke** (`ConfirmDialog`, danger): "Revoke support access?" body "Support loses access straight away. What they already looked at stays in your Audit log." Primary `btn-danger` "Revoke access" (busy "Revoking…") → toast "Support access revoked." 409 `not_active` → refresh, toast "Access had already ended."
- **History:** section card "Past access" table (Granted, Ended (`chip` "Expired" neutral / "Revoked by {name}" neutral), Areas, Used by + sessions ("{operator}, {start}–{end}"), link "See in Audit log" → `/settings/audit?actor=operator`). Empty: "No past access." Table in a focusable named region.
- **States:** loading skeleton; error `ErrorState` with retry; Admin/Agent: "Only the Owner can manage support access." (permission-limited, design.md §4.8).

## Banner — Support access active (dashboard, every member)

- In `shell/banners.tsx` at priority 4 (after AI paused, plan, degraded channel); info, not dismissible; from `/me.supportAccess`.
- Text: "KakiAgent support can see your {areas} (read-only) until {time}." + " Viewing now." when `inUse`. Owner gets the action link "Manage"; others no action. `role="status"` is not used (it is persistent, not an update).

## Audit log (SCR-APP-050, changed)

`eventText`: `support.granted` "Support access granted", `support.revoked` "Support access revoked", `support.session_started` "Support started viewing", `support.viewed` "Support viewed {area}" (code only per FEAT-070 D19: "Support viewed data"), `support.session_ended` "Support stopped viewing". Operator actor label stays "KakiAgent support".

## SCR-OPS-003 — Tenant (operator, changed)

- New section card **Support access** after Account: when no live grant: text "No support access. The Owner grants it from Settings → Support access." When granted: `MetaGrid` "Can see" (areas), "Ends" (time), "Granted by" (Owner name), "Used by" (operator or "Not used yet"); primary button "Open support session" (step-up field in a small `FormDialog` "Open support session for {name}" when `stepUpFresh` is false; text "Everything you open is recorded and shown to the business."). Bound to another operator: disabled button replaced by text "In use by {name}." Suspended tenant: text "Not available while the account is suspended." `mySession` present: button "Return to support session".
- 409s map to an inline `alert` info with the matching sentence and a data refresh.

## SCR-OPS-004 — Support session (operator)

- **Routes** `/tenants/:id/support` (tabs) and `/tenants/:id/support/conversations/:cid`. Sidebar keeps "Tenants" current. **Contract bindings:** `GET …/support/session`, `POST …/support/end`, `GET …/support/conversations`, `…/conversations/:cid`, `…/messages`, `…/facts`, `…/sources`.
- **`support-access-banner`** (`parts/support-banner.tsx`) on every page of the session, under the top bar: info banner "Support access to {name} · read-only · expires {time} · granted by {Owner}" + button secondary "End session" (→ POST end → back to the tenant page, toast "Support session ended."). Not dismissible.
- **Tabs** (segmented `.tabs`, links): "Conversations" and "Knowledge", only granted ones; an ungranted tab is absent.
- **Conversations:** view select (Open, Escalated, Approval, Flagged, Closed; default Open) + channel select; table (Contact or "Visitor", Channel, Status chip, Last message excerpt, Last activity) with whole-row links; "Load more" by cursor. Empty "No conversations in this view."
- **Conversation:** back link "‹ Conversations"; header (contact label, channel, status chip); read-only thread (the dashboard's message bubble styling by author: visitor, AI, staff "A team member", notices); "Show earlier messages" button; attachments listed by name and size, no link. No composer, no actions; a caption "Read-only. Nothing you do here changes the conversation."
- **Knowledge:** two section cards: "Facts" (search field, status and type selects, table Type, Name/question, Value summary, Status, Updated; "Load more"), "Sources" (table Kind, Name/URL, State, Last updated).
- **Ended state** (any 403 `support_ended`): replace the page with `EmptyState` "Support access ended" and the reason sentence: revoked "The business revoked access." / expired "The access period is over." / idle "Ended after 30 minutes without activity." / signed_out "You signed out." / operator "You ended this session." / no_session "You don't have a support session for this business." [Back to {name}]. `area_not_granted` → "The business didn't grant access to this area."
- **States:** loading skeletons; error `ErrorState` with retry.

## Responsive and accessibility

- 375 px: banners wrap; tabs scroll horizontally; tables scroll inside focusable named regions; dialogs become bottom sheets. Axe at 1440 and 375 in CI.
- Checkbox and radio groups use `fieldset`/`legend`; the "choose at least one" error is tied by `aria-describedby` and listed in the error summary (NFR-19). Controls named by visible text; status never colour alone; focus returns to the opener after dialogs.

## Tokens used

Existing only: `banner` info, `alert` info/danger, `chip` info/neutral, `button` primary/secondary/danger, section `card`, `MetaGrid`, `table`, `checkbox`, `radio`, `textarea`, `tabs`, `dialog`, `toast`, `skeleton`, OPS density and dark sidebar; spacing `--space-*`.

## Gaps and escalations

- Modern Web Guidance: the pinned CLI search (`pnpx modern-web-guidance@1.0.1 search …`) was refused by this session's permission classifier; no guide was retrieved or applied. Patterns follow design.md and existing components.
- Mockup not reviewed by Ken (D10).
