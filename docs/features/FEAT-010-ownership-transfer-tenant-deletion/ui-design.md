# UI design: FEAT-010 — Ownership transfer and tenant deletion

> Screens: SCR-APP-053 (new), SCR-APP-060 (new), SCR-APP-059 (changed: "scheduled for deletion" for non-Owners), banner "Tenant scheduled for deletion" (design.md §4.3 `banner` 6), Home (changed: incoming-transfer notice), SCR-APP-050 (changed: audit texts), SCR-OPS-002 and SCR-OPS-003 (changed: "Deleting" state) · Design: [technical-design.md](technical-design.md) §3, §5.5 · Mockup: [mockup/ownership-deletion-mockup.html](mockup/ownership-deletion-mockup.html) (not reviewed by Ken, D17)
> Status: designed · 2026-12-01
> Mockup restyled to Harbour v2 on 2026-12-13 (Ken found the first mockup didn't follow FEAT-076; layout, copy and states unchanged). Ken decided on 2026-12-13 that the page-level destructive trigger is `danger-ghost` per design.md §4.1, with the filled `danger` button only in the confirm dialog; this overrides `btn-danger` for that trigger below. The shipped page still uses `btn-danger` there (follow-up for Ken to schedule).

Read `docs/02-design/design.md` §4 `button` (`btn-danger`, `danger-ghost`), `field`, `radio`, `select`, section `card`, `meta-grid`, `chip`, §4.3 `alert`, `banner`, `dialog`, `confirm-dialog` (typed name for delete tenant), `reauth-dialog`, `toast`, §4.8 data-view states, §4.10 **sensitive-action pattern** (trigger → confirm with consequences → re-auth → server → toast; never optimistic) before building. Use only `var(--…)` tokens and existing `@kaki/ui` components (`Button`, `FormDialog`, `ConfirmDialog`, `MetaGrid`, `EmptyState`, `ErrorState`); no new tokens. Times are SGT in the dashboard's existing style ("4:30 pm, 3 Dec"); dates "3 Jan 2027".

Modern Web Guidance: the pinned searches were refused by this session's permission check, so no guide was consulted (token log). The existing `ConfirmDialog`/`FormDialog` (Radix: focus trap, Esc, focus return) and design.md's validation convention cover the patterns used.

## SCR-APP-053 — Ownership and deletion (dashboard, Owner)

- **Route** `/settings/ownership`. Settings index row (Owners only): "Ownership and deletion — Hand the business to an Admin, or delete it". Admins and Agents opening the URL get the permission-limited state "Only the Owner can transfer ownership or delete the business." **Contract bindings:** `GET /api/v1/ownership`, `POST /api/v1/ownership/transfer`, `POST /api/v1/ownership/transfer/:id/cancel`, `POST /api/v1/tenant/deletion`, `GET /api/v1/exports`.
- **Header:** h1 "Ownership and deletion".
- **Card 1 "Transfer ownership"** (section card):
  - *Default:* text "The Owner is the only person who can delete the business, manage billing and grant support access. You become an Admin when the new Owner accepts." Button `secondary` "Transfer ownership…". With no active Admin: the button is disabled with the text "Make someone an Admin first" and a link "Go to Team" (`/settings/team`).
  - *Transfer dialog* (`FormDialog`, title "Transfer ownership"): radio group with the `legend` "New Owner" listing active Admins ("{name} — {email}", or the email alone); none selected; on submit with none, the error "Choose an Admin." Consequence text: "{name} has 7 days to accept. Until then nothing changes. When they accept, you become an Admin." Primary "Send request" (busy "Sending…") → re-auth through `useReauthGuard` → toast "Request sent to {name}." 409 `transfer_pending` → refresh, inline alert "A request is already waiting." 400 `not_admin` → the alert "{name} is no longer an Admin."
  - *Transfer pending:* `alert` info lead "Waiting for {name} to accept", body "Sent {time}. The request ends on {date} if they don't answer." `MetaGrid`: "To" (name, email), "Sent", "Ends". Button `danger-ghost` "Cancel request…" → `ConfirmDialog` "Cancel the transfer request?" body "{name} won't be able to accept it." confirm "Cancel request" → toast "Transfer request cancelled."
  - *Last answer* (shown for 7 days after the transfer ended, above the default state): `alert` neutral/info "{name} declined on {date}" / "The request to {name} ended without an answer on {date}" / "Cancelled on {date}".
- **Card 2 "Delete business"** (section card, danger tone in the heading icon only): text "Deleting turns off your AI assistant and disconnects every channel straight away. You have 30 days to change your mind; after that, all conversations, contacts, knowledge and files are permanently deleted." Button `btn-danger` "Delete business…".
  - *Delete flow* (one `Dialog` with two steps; on < 640 a bottom sheet):
    - Step 1 "Before you delete": "Download a copy of your data first." The latest export's state comes from `GET /exports`: "No export yet", "Export ready until {time}" or "Export in progress". Link-button "Go to Export all data" (`/settings/export`, closes the dialog). Buttons: `secondary` "Cancel", primary "Continue".
    - Step 2 "Delete {business name}?": consequence list ("The AI stops replying on all channels.", "Channels are disconnected; Telegram and your email domain must be connected again if you restore.", "Your team loses access to the dashboard.", "On {date}, everything is permanently deleted. This can't be undone."). Field "Type **{business name}** to confirm" (input, `autocomplete="off"`). The confirm button `btn-danger` "Delete business" is disabled until the name matches (trim, case-insensitive). On submit → re-auth → server; busy "Deleting…". 400 `name_mismatch` → field error "Type the business name exactly as shown." On success the dialog closes, `me` is refetched, and the shell shows the scheduled state with the toast "{business} will be deleted on {date}."
- **States:** loading skeleton (two cards); error `ErrorState` with "Try again"; permission-limited (above).

## SCR-APP-053 — scheduled state (Owner, while deleting; `shell/tenant-deleting.tsx`)

- The shell is focused: top bar with the tenant switcher and account menu, no sidebar or tab bar (every other page is closed, D5).
- **Banner 6** (danger, not dismissible): "{business} will be deleted on {date}. AI and channels are off." Action button "Restore business".
- **Main:** h1 "Scheduled for deletion". `MetaGrid`: "Deletion requested" ("{time} by {name}"), "Permanently deleted on" ("{date} — in {n} days"; "tomorrow"; "today"). Text "Until then you can restore everything: conversations, contacts, knowledge, settings and your team. Channels stay off until you turn them on again."
- **Restore:** primary "Restore business…" (also in the banner) → `ConfirmDialog` "Restore {business}?" body "Your team gets access again and everything comes back. The AI stays off on each channel until you turn it on or reconnect it." confirm "Restore business" → re-auth → toast "{business} is restored." → the full shell, landing on `/settings/channels` with an `alert` info "Reconnect your channels: {Telegram, Email domain …}" (from `channelsToReconnect`; "Turn your channels back on" when only state changes are needed). 409 `purge_started` → the alert danger "It's too late to restore: deletion has started." with no action.
- **Export card:** the export page's request/download section reused (extract `ExportPanel` from `pages/export.tsx`; same re-auth and states).
- If `restorable` is false (claimed): no restore buttons; text "Deletion is in progress."

## SCR-APP-059 — Scheduled for deletion (changed; every member except the Owner)

Same layout as the suspended page (FEAT-070): h1 "{business} is scheduled for deletion", text "The Owner has scheduled this business for deletion on {date}. Until then only the Owner can restore it. Contact {Owner name} if you think this is a mistake." Actions: "Switch business" (when the user has other workspaces) and "Sign out". This page has no banner.

## SCR-APP-060 — Accept ownership (dashboard, the receiving Admin)

- **Route** `/ownership/accept?workspace=<tenantId>` (the notification link). If the active workspace differs and the user is a member of `workspace`, the page switches first (existing workspace switch, clearing the query cache), then loads. **Contract bindings:** `GET /api/v1/ownership/incoming`, `POST …/incoming/:id/accept`, `POST …/incoming/:id/decline`, workspace switch.
- **Pending:** h1 "Become the Owner of {business}?" Text "{from name} ({email}) wants to hand the business over to you. As Owner you can delete the business, transfer ownership and grant support access. {from name} becomes an Admin." `MetaGrid` "Request ends" ({date}). Buttons: primary "Accept and become Owner" → re-auth → toast "You're now the Owner of {business}." → `/settings/ownership`; `secondary` "Decline" → `ConfirmDialog` "Decline the transfer?" confirm "Decline" → the declined state.
- **Accepted:** `alert` success "You're the Owner of {business}." Link "Go to Ownership and deletion".
- **Declined:** `alert` info "You declined. {from name} stays the Owner."
- **Nothing to answer** (no pending transfer to you: expired, cancelled, already answered, or not a member): `EmptyState` "No ownership request waiting", "It may have been cancelled or expired." Action "Go to Home". 409 responses re-render into this state with the matching lead phrase ("This request has expired.", "The request was cancelled.", "You're no longer an Admin of {business}.").
- Loading skeleton; error `ErrorState`.

## Home — incoming transfer notice (changed)

When `/me.incomingTransfer` is set, Home shows an `alert` info above its cards: "{from name} wants to make you the Owner of this business." Action link "Review" → `/ownership/accept?workspace=<t>`. The notice is not dismissible and goes away once answered.

## Audit log (SCR-APP-050, changed)

`eventText` gets: `ownership.transfer_requested` "Ownership transfer requested", `ownership.transfer_cancelled` "Ownership transfer cancelled", `ownership.transfer_declined` "Ownership transfer declined", `ownership.transferred` "Ownership transferred", `tenant.deletion_scheduled` "Business scheduled for deletion", `tenant.deletion_cancelled` "Business restored". Channel offline entries with `reason: tenant_deletion` use the existing channel text.

## SCR-OPS-002 / SCR-OPS-003 — Tenants and Tenant (operator, changed)

- **SCR-OPS-002:** the State filter gets "Deleting"; the list shows chip `danger` "Deleting" in place of "Active".
- **SCR-OPS-003:** under the header, `alert` danger "Scheduled for deletion — the Owner asked on {date}; data is permanently deleted on {date}. Only the Owner can restore it." The plan and suspend actions are hidden (D12). Support access shows its usual "no grant" text, because scheduling revokes the grant.

## Responsive and accessibility

- 375 px: cards stack and buttons go full width; the delete flow and transfer dialog become bottom sheets; `MetaGrid` uses one column.
- The two-step delete dialog moves focus to each step's heading on step change. The disabled confirm button sits next to the name field, whose hint says what to type (the button name doesn't change). Field errors follow design.md's validation convention (on blur and submit).
- Banner 6 isn't a live region (persistent). Toasts are `role="status"`.
- The accept page's h1 takes focus on every state change (as `verify-email.tsx` does).
- axe-clean at 1440 and 375 px (E2E): SCR-APP-053 default and scheduled, SCR-APP-060 pending, SCR-APP-059 deleting.

## Tokens used

Existing only: `--color-danger-*`, `--color-info-*`, `--color-success-*`, `--color-text-*`, `--color-bg-*`, `--color-border-*`, `--space-*`, `--radius-*`, `--type-*`, `--font-weight-*`.

## Gaps and escalations

- Mockup not reviewed by Ken (D17).
- design.md lists banner 6 as "Owner; shows the restore action": followed. Non-Owners get the closed page instead of a banner (D5).
