# UI design: FEAT-059 — Retention settings

> Screens: SCR-APP-047 (p: "How long we keep data" card) · Design: [technical-design.md](technical-design.md) §3, §5.6 · Mockup: [mockup/retention-mockup.html](mockup/retention-mockup.html) (not reviewed by Ken, D11)
> Status: designed · 2026-11-30

Read `docs/02-design/design.md` §4 (`card`, `select`, `confirm-dialog`, `reauth-dialog`, `alert`, `toast`, `skeleton`) and §4.10 (the sensitive-action sequence) before building. Only `var(--…)` tokens; no new tokens or components.

## SCR-APP-047 — Privacy and data (partial)

- **Strategy and source:** code-native (this section). Adds one card; the rest of the page is FEAT-058's and FEAT-061's.
- **Route and roles:** `/settings/privacy`, Owner and Admin (`settings.manage`); Agents already get the page's permission state.
- **Contract bindings:** `GET /api/v1/settings/privacy/retention`, `GET /api/v1/settings/privacy/retention/preview`, `PUT /api/v1/settings/privacy/retention`.
- **Placement:** a `section.card` (FEAT-076 D12) titled "How long we keep data", between "Data requests" and "Documents", `id="retention"` so other pages can link to `/settings/privacy#retention`. It loads on its own (its own skeleton and error), so a failure here doesn't hide the rest of the page.
- **Content:**
  - Lede: "We delete old data automatically every night. Choose how long to keep it."
  - Field 1, `select` with a visible `<label htmlFor>` (STATE.md: no wrapping label): "Conversations and attachments", hint below "Deleted this long after the last message."
  - Field 2, `select`: "Leads", hint "Deleted this long after the last activity on the lead or a chat with the person."
  - Options (both): "6 months", "1 year", "18 months", "2 years (default)", "3 years", "5 years", "7 years", "10 years" (values 6…120, `periodLabel`).
  - A `dl` (`MetaGrid` from `@kaki/ui`) with "Last clean-up": "{d MMM yyyy}: {n} conversations, {n} leads, {n} contacts deleted" / "{d MMM yyyy}: nothing was old enough to delete" / "Not run yet"; and "Next clean-up": "Tonight at 3:00 am" / "In progress" (run incomplete) / "{d MMM} at 3:00 am".
  - A note in secondary text: "People with an open data request are kept until the request is closed. Backups clear within 35 days."
  - Footer: `primary` "Save", disabled until a value changes; `secondary`-less (no reset; reload resets).
- **Save flow:**
  - Longer or equal periods: PUT directly → toast "Retention saved."
  - Any shorter period: fetch the preview, then `ConfirmDialog` (`role=alertdialog`), title "Delete older data tonight?", body "At tonight's clean-up we'll delete {n} conversations and {n} leads older than the new periods, and contacts left with no conversations or leads. Deleted data can't be recovered." (`capped`: "more than 10,000"); when both counts are 0: "Nothing is old enough to delete yet. Older data will be deleted as it ages." Buttons `secondary` "Cancel" (left, focused first) and `danger` "Shorten and delete" → `useReauthGuard().guard` (reauth-dialog when stale) → PUT → toast "Retention saved. Older data will be deleted tonight."
  - The preview failing shows the dialog without counts: "We couldn't count what would be deleted. Data older than the new periods will be deleted tonight."
- **States:** loading (skeleton of two fields); error (`error-state` inside the card "We couldn't load your retention settings." [Try again]); never saved (defaults shown, chip `neutral` "Default"); saved; saving (button busy "Saving…", selects disabled); conflict (`alert` danger in the card "Someone else changed this. Reload to see their version." [Reload]); save failed (`alert` danger "We couldn't save. Check your connection and try again."); re-auth cancelled (nothing saved, values kept, no message); permission (page-level, FEAT-058).
- **Responsive:** at ≥ 768 px the two fields sit side by side (`grid` two columns, `--space-5` gap); below, stacked, full width; dialog per `ConfirmDialog`. 375 px axe check uses 375 × 5000 and waits for no `main [aria-busy="true"]` (STATE.md, CI).
- **Accessibility:** each `select` named by its label, hint tied with `aria-describedby`; the confirm body's counts are text, not only numbers in a chip; the toast is `role=status`; focus returns to "Save" after the dialog closes.

## Hosted privacy notice (`GET /privacy/:key`, api)

"How long we keep it" gains one paragraph before the generic one: "We delete chat conversations and their attachments {period} after the last message, and enquiry details {period} after your last contact with us, unless the law requires us to keep them longer." (`periodLabel` without "(default)", lower-case). No layout change.

## Tokens used

Existing tokens and `@kaki/ui` components only: `card`, `select`, `field` hint, `MetaGrid`, `chip` (neutral), `button` (primary, secondary, danger), `ConfirmDialog`, reauth dialog via `useReauthGuard`, `alert` (danger), `error-state`, `skeleton`, `toast`. Spacing `--space-*`.

## Gaps and escalations

- Modern Web Guidance: `pnpx modern-web-guidance@1.0.1 search` was refused by this session's command sandbox (as in FEAT-061's UI build), so no guide was read; the design follows design.md §4 and §4.10. The UI build may try again.
- `design-manifest.json`: SCR-APP-047's gap "Retention periods (FEAT-059)" moves to a FEAT-059 supplement.
