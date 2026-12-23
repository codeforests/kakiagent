# UI design: FEAT-065 — Home dashboard: KPIs, "Needs you", KB health

> Screens: SCR-APP-013 Home (replaces the skeleton page; keeps the FEAT-035 setup card and the FEAT-010 ownership notice) · Design: [technical-design.md](technical-design.md)
> Status: designed · 2026-12-23

Read `docs/02-design/design.md` §4 `kpi-tile`, `card` (section card and small card), `chip`/`status-badge`, `list`, `skeleton`, `empty-state`, `error-state`, §4.3 `alert`, and FEAT-067's `Meter` (`@kaki/ui`) before building. Use only `var(--…)` tokens and existing `@kaki/ui` components (`Button`, `EmptyState`, `ErrorState`, `Meter`). The KPI look is FEAT-076's approved Harbour v2 mockup (`docs/features/FEAT-076-harbour-v2-restyle/mockup/harbour-v2-mockup.html`, Home frame: `.kpis`, `.kpi__label`, `.kpi__value`, `.kpi__delta`), built with tokens.

Modern Web Guidance (pinned v1.0.1): searched "dashboard stat cards links" and "auto refresh live data announce"; retrieved `card`. Its single-destination card (one native link holding the whole card, no nested controls) matches design.md's "whole tile is a link" and is used for KPI tiles and KB health rows. Its advice to make each card a size container is not taken: the tiles are uniform and the grid's `auto-fit` already reflows them (design.md §3 grid wins; no container queries needed). No guide changed the refresh behaviour: refreshes are silent (no live region), as below.

## SCR-APP-013 — Home (all members)

**Route** `/` (unchanged). **Contract bindings:** `GET /api/v1/home`, `GET /api/v1/plan` (Owner/Admin), `GET /api/v1/me`, `GET /api/v1/onboarding/progress` (setup card, unchanged).

**Order, top to bottom:** h1 "Home" with a caption beside/below it "Updated {HH:mm}" (SGT, from `generatedAt`; text-secondary; not a live region) → `IncomingTransferNotice` (unchanged) → `ContinueSetup` card (unchanged) → KPI tiles → at ≥ 1024 px a two-column grid (2fr | 1fr): left "Needs you", right "Knowledge health" over "Usage this month"; below 1024 one column in that order.

### KPI tiles (`KpiTiles`)

- `<section aria-labelledby="kpi-title">` with a visually hidden h2 "Last 7 days" and a `<ul class="kpis">` of `<li><a class="card kpi">`. Grid `repeat(auto-fit, minmax(176px, 1fr))`, gap `--space-4`; at 375 px two per row (min 150 px).
- Tile = label (body-sm, text-secondary), value (`--type-display-*`, tabular-nums, `--type-display-tracking`), caption line. The link's accessible name is its whole text, in visible order (WCAG 2.5.3).

| Tile (business scope) | Value | Caption | Link |
|---|---|---|---|
| "Conversations" | count | delta (up = success) | `/inbox` |
| "Answered by AI" | `rateOf` → "86%", "—" when 0 closed | delta in points "↑ 3 pts on the 7 days before" (up = success); "No closed conversations yet" when 0 | `/inbox?view=closed` |
| "Escalations" | count | delta (up = danger, down = success) | `/inbox?view=escalated` |
| "New leads" | count | if `afterHours > 0`: chip `{n} after hours` (warning-soft, moon icon) before the delta; else the delta | `/leads` |
| "Pending approvals" (when present) | count | "{n} past deadline" in danger when `overdue > 0`; else "None past deadline" | `/approvals` |

- **Delta text** (`deltaOf`): previous ≥ 10 → "↑ 12% on the 7 days before"; previous < 10 → "↑ 4 on the 7 days before"; equal or under 2 % → "Same as the 7 days before" (neutral, no arrow). Arrow glyph is `aria-hidden`; the words "up"/"down" are in the visible text as "↑"/"↓" plus a visually hidden "Up"/"Down". Tone by colour **and** arrow, never colour alone.
- **Own scope (Agent):** h2 "Your last 7 days"; tiles "Conversations you replied in", "Escalations to you", and "Pending approvals" only with approval rights. No AI or leads tile.

### Needs you (`NeedsYou`)

- Section card, h2 "Needs you" with the total in a neutral count pill ("Needs you 7"; the pill text is in the heading's name).
- `<ul class="list">` rows, each a single link (whole row), 48 px min height, stacked list layout at all widths: primary text, secondary meta, chip on the right.
  - Escalation → `/inbox/{conversationId}`: primary "{visitorLabel(channel, contactName)} is waiting for a person"; meta "{channel name} · {age}" ("25 min", "3 h", "2 days"); chips: `Urgent` (danger) when urgent, `After hours` (neutral) when afterHours, `Assigned to you` (info) when `mine`.
  - Approval → `/approvals/{approvalId}`: primary "{Quote|Discount|Commitment} for {visitorLabel} needs approval"; meta "Due in 40 min" / "Overdue by 2 h" (danger text when overdue); chip `Urgent` (danger) when urgent.
  - Review rows (Owner/Admin, only when > 0): "6 facts need review" → `/review`; "2 conflicts to resolve" → `/review/conflicts`; "3 corrections to look at" → `/review/corrections`. Chip-less; the count leads the text.
- Under the list, when totals exceed the shown items: links "View all 12 escalations" → `/inbox?view=escalated`, "View all 7 approvals" → `/approvals`.
- **Empty:** `EmptyState` inside the card: title "Nothing needs you right now", body "Escalations, approvals and facts to review show up here.", action `Open the inbox` (secondary) → `/inbox`.

### Knowledge health (`KbHealth`, Owner/Admin)

- Section card, h2 "Knowledge health". `<ul>` of four link rows (label left, count right, tabular): "Facts needing review" → `/review`; "Conflicts" → `/review/conflicts`; "Overdue for review" → `/review/corrections?source=stale`; "Open corrections" → `/review/corrections`. A count > 0 shows as a warning-soft chip with the number; 0 shows "0" in text-secondary with a success check icon (`aria-hidden`).
- All four 0: one line under the heading "Everything is checked and up to date." (rows stay).

### Usage this month (`UsageCard`, Owner/Admin)

- Section card, h2 "Usage this month". Four `Meter`s from `usePlan()`: "Conversations" (fair use), "Website pages", "Files", "Channels"; footer link "See plan and usage" → `/settings/plan`.
- `GET /plan` loading: skeleton of four bars; error: inline `alert--danger` "Couldn't load usage." with `Try again`; the rest of Home is unaffected.

## States

- **Loading** (first load of `/home`): `main` region `aria-busy="true"`; skeletons matching tiles (5 or 3) and two cards; skeleton divs carry no `aria-label` (FEAT-076 follow-up lesson). Background refetches keep the last data with no skeleton.
- **Error** (first load fails): `ErrorState` in place of tiles and cards: "Couldn't load your dashboard." [Try again]; the setup card and ownership notice still render. A failed background refetch keeps the last data and the "Updated" time (it goes stale visibly, no alert).
- **New tenant** (before first go-live): setup card first, tiles show 0 with caption "No conversations yet" (no deltas), "Needs you" empty state, KB health counts as they are (usually facts to review after the first source).
- **Agent**: own-scope tiles, "Needs you", no KB health or usage cards; the right column collapses (single column at all widths).
- **Suspended / deleting tenant**: unchanged (the shell already replaces the outlet).

## Responsive and accessibility

- 375 px: tiles 2 per row, cards full width, rows wrap meta under primary; nothing scrolls horizontally. Axe at 375 × 5000 (phone tab bar lesson).
- Headings: h1 Home, h2 per section (the KPI h2 visually hidden). Landmark structure unchanged (`main` from the shell).
- Focus: tiles and rows are links with the shared focus ring; no focus moves on refresh.
- No `role="status"` regions on Home (E2E specs use `getByRole('status')` page-wide for toasts; the existing wizard toast stays the only one).
- Times in Asia/Singapore, 24 h "HH:mm" for "Updated", relative ages for rows.

## Tokens used

`--color-bg-surface`, `--color-bg-fill` (count pill), `--color-border-default`, `--color-border-strong` (tile hover), `--color-text-primary`, `--color-text-secondary`, `--color-success-default`, `--color-danger-default`, `--color-warning-soft`/`--color-warning-default`, `--color-info-soft`/`--color-info-default`, `--color-fact-review-fg` (review counts, as the Review badge), `--radius-lg` (tiles), `--radius-2xl` (section cards), `--space-2/3/4/6`, `--type-display-*`, `--type-display-tracking`, `--type-body-sm-*`, `--type-caption-*`, `--type-title-*`.

## Gaps and escalations

- No mockup beyond FEAT-076's KPI frame (D10, M5 run); "Needs you", Knowledge health and Usage cards are built code-native from this spec with existing patterns.
- design.md §9's data-visualisation gap stays open: Home has no charts (charts are FEAT-066's).
