# UI design: FEAT-071 — Abuse protection and spend alerts

> Screens: SCR-OPS-006 (Alerts, new), SCR-WGT-002 (rate-limited state only) · Contracts: [technical-design.md](technical-design.md) §3 · Strategy: code-native, no mockup (D10) · Design system: `docs/02-design/design.md` (OPS density and dark chrome as built by FEAT-070; widget `--kaki-*` only)
> Status: designed · 2026-12-23

The operator console already has its shell, tables and filters (FEAT-070, SCR-OPS-008). Alerts reuses them. The widget change is one state of the chat panel.

## SCR-OPS-006 — Alerts

- **Strategy and source:** code-native. **Route:** `/alerts` (`?state=open|acknowledged|all&kind&tenant`). **Contract bindings:** `GET /ops/v1/alerts`, `POST /ops/v1/alerts/:id/acknowledge`.
- **Nav:** a new `NAV` item "Alerts" between "Tenants" and "Operator audit" (bell icon path, stroke style as the others). When `openCount > 0` the label reads "Alerts" followed by a count pill "3" with visually hidden text " open" (name "Alerts 3 open"; the visible text stays in the name, WCAG 2.5.3). The count comes from the list query, refetched every 60 s.
- **Layout:** title "Alerts", caption "Spend spikes and abuse flags across all tenants. Acknowledging hides an alert from Open; nothing changes for the tenant."; filter bar; table; "Load more".
- **Filters:** segmented radio group "Show" with Open (default), Acknowledged, All; select "Kind" (All, Spend spike, New-chat limit hit, Message limit hit, Automated traffic); tenant chip "Tenant: {name} ×" when the URL has `tenant` (set from the tenant link's sibling "Only this tenant" action is not built; the chip only appears from a deep link). "Clear filters".
- **Table** (same focusable region pattern as SCR-OPS-008, `<caption>` "Alerts", `role="region"` named by it): Raised ("23 Dec 2026, 14:05", SGT, `<time>`), Kind (text below, with an icon that is `aria-hidden`; never colour alone), Tenant (link to `/tenants/:id`), Detail (text below), Status ("Open" or "Acknowledged by {name}, {time}"), action column: secondary button "Acknowledge" on open rows (name "Acknowledge" + visually hidden " {kind} for {tenant}").
- **Kind and detail texts** (`lib/alerts.ts`, one map with a unit test per kind):
  - `spend_spike` "Spend spike": "US$4.12 today, 3.4× the daily average of US$1.21 over 30 days" (`baselineDays` < 30 → "over {n} days"; new tenant rule → "US$5.20 today, new tenant (under 7 days)").
  - `conversation_limit` "New-chat limit hit": "{refused} new chats refused in the hour from {hh}:00".
  - `message_limit` "Message limit hit": "{refused} messages refused from {visitors} visitors in the hour from {hh}:00".
  - `automation_suspect` "Automated traffic": "{conversations} chats without normal browser activity in the hour from {hh}:00. Not blocked."
- **Acknowledge:** no dialog (reversible-in-effect, nothing for the tenant changes). The button shows "Acknowledging…" and is disabled while pending; on success the row leaves the Open view and a polite live status reads "Alert acknowledged"; focus moves to the next row's Acknowledge button, else the previous, else the table caption (focusable `tabIndex=-1`). On failure an inline `role="alert"` error "Couldn't acknowledge. Try again." under the table, focus stays.
- **Paging:** "Load more" appends the next 50; live status "Showing {n} alerts".
- **States:** loading (skeleton rows, `main[aria-busy="true"]`); empty Open ("No open alerts."); empty with filters ("No alerts match these filters." [Clear filters]); error (`ErrorState`, keeps loaded rows).

## SCR-WGT-002 — Chat panel: rate-limited state (supplement)

- **Trigger:** a send or new chat answered 429 `rate_limited` (`RateLimitedError`), or a stored `rate_limited` notice arriving over SSE (shown like any notice).
- **Behaviour:** the visitor's text stays in the composer (not cleared, not added to the log). A `li.notice` system notice is appended at the end of the log with `role="status"` (only this one transient notice carries it; the log's other notices don't, STATE.md lesson): en "You're sending messages quickly. Please wait a moment, then send again." / zh "您发送消息太快了。请稍等片刻再发送。". Send is disabled (`aria-disabled="true"` plus the `disabled` styling, so it stays focusable and announces why through `aria-describedby` → the notice) for `retryAfterSeconds`; after that the notice is removed and Send re-enabled; focus is not moved. No countdown text (avoids a chatty live region). A second 429 replaces the notice, never stacks.
- **New chat refused** (tenant limit): same notice text, the composer keeps the text, Send waits the same way.
- **Tokens:** existing `.notice` styles only (`--kaki-subtle`, `--kaki-muted-fg`); no new CSS beyond the disabled send state already defined.

## Responsive and accessibility

- Console: desk tool but works at 375 px (sidebar to top, filter bar stacks, table scrolls in its focusable region). Axe at 1440 and 375 × 5000, waiting for no `main [aria-busy="true"]`.
- Widget: unchanged layout; the notice is text, not colour; works in the closed Shadow DOM; zh string checked for wrapping at 320 px.
- Every control named by its visible text; status never colour alone; focus visible.

## Tokens used

Console: the FEAT-070 OPS set (`--surface-*`, `--text-*`, `--border-*`, `--space-*`, `--radius-*`, `--danger-*`/`--warning-*` for kind icons only beside text). Widget: `--kaki-*` notice tokens. No token changes.

## Gaps and escalations

- Crawl-abuse reports (SRS D9) aren't on Alerts: no intake exists (design D8); manifest gap.
- No mockup (D10); Ken may review the screen after build.

## Modern Web Guidance (trial)

- `responsive-table` guide retrieved: confirms the existing region pattern (`role="region"`, `tabindex="0"`, named by the caption). Its stacked-card transform and `@container` queries were not adopted: SCR-OPS-008's built table pattern wins (project design system).
- `persistent-toast-notifications` considered for the acknowledge confirmation; rejected in favour of the console's existing live status line.
