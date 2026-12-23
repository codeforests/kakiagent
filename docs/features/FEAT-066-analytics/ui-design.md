# UI design: FEAT-066 — Insights

> Screens: SCR-APP-034 Insights (route `/insights`, replaces the placeholder; nav entry "Insights" exists) · Design: [technical-design.md](technical-design.md)
> Status: designed · 2026-12-23

Read `docs/02-design/design.md` §4 `kpi-tile`, `card` (section card), `tabs` (segmented style), `button`, `text-input`, `list`, `table`, `skeleton`, `empty-state`, `error-state`, `chip` before building. Use only `var(--…)` tokens and existing `@kaki/ui` components (`Button`, `EmptyState`, `ErrorState`, `Meter` not needed). Summary tiles reuse FEAT-065's `.kpis`/`.kpi` classes but are **not links** (no filtered list for a range) and have no delta.

Modern Web Guidance (pinned v1.0.1): searched "accessible svg bar chart" (top results: `accessibility`, `icons`, `progress`; no chart guide) and "date range picker input"; retrieved `capture-location-agnostic-data`. Its model of a calendar date as a plain date with no time zone is used (`from`/`to` are `YYYY-MM-DD` strings, SGT applied only on the server). Its `Temporal` API is **not** used: Safari 16 lacks it and NFR-14 forbids a polyfill, so the project wins; date maths stays in small string helpers in `lib/insights.ts`.

## SCR-APP-034 — Insights (Owner, Admin; Agent: own stats)

**Route** `/insights?from=YYYY-MM-DD&to=YYYY-MM-DD` (missing or invalid → last 30 days, URL replaced without a history entry). **Contract bindings:** `GET /api/v1/analytics`, `GET /api/v1/analytics/export`, `GET /api/v1/me`.

**Order, top to bottom:** header row (h1 "Insights"; at right `Download CSV` secondary button with download icon) → `RangeBar` → caption "{1 Dec 2026 – 30 Dec 2026} · Singapore time" (text-secondary) → `SummaryTiles` → "Conversations by channel" card (full width) → at ≥ 1024 px a two-column grid (1fr | 1fr): left "Top questions", "Unanswered topics"; right "Response times", "Conversion", "Visitor feedback" → "Approvals" card (full width). Below 1024 one column in that order. Agent order: tiles → channel trend → "Response times" → "Approvals" (when present).

### Range bar (`RangeBar`)

- `tabs` segmented-style radio group, `role="radiogroup"` with label "Date range": "7 days", "30 days", "90 days", "12 months", "Custom". Presets end today (SGT).
- "Custom" reveals inline: `<label for>` "From" `<input type="date">`, "To" `<input type="date">` (`min` = today − 365, `max` = today), and `Apply` (primary, small). Invalid (from > to, over 366 days): inline error under the fields, `aria-describedby`, Apply stays enabled and focuses the first invalid field on press. A preset or Apply sets the URL (`navigate` with search params, pushing history) and refetches; the selected preset is derived from the URL (a custom range equal to a preset selects the preset).
- At 375 px the radio group scrolls horizontally inside itself (`overflow-x: auto`, no page scroll); custom fields stack.

### Summary tiles (`SummaryTiles`)

`<ul class="kpis">` of non-link `<li class="card kpi">`: label, value, caption.

| Tile | Value | Caption |
|---|---|---|
| "Conversations" | `trend.total` | "{n} days" or "{n} weeks" |
| "Became leads" | `percentText(withLead, conversations)` | "{withLead} of {conversations}" |
| "AI reply time" | `durationText(ai.medianSeconds)` | "Median · 90% within {p90}" |
| "Staff reply time" | `durationText(staff.medianSeconds)` | "After escalation · {unanswered} unanswered" when > 0 (warning text), else "After escalation" |

Agent: "Conversations you replied in", "Your reply time" only.

### Conversations by channel (`ChannelTrend`, `BarSeries`)

- Section card, h2 "Conversations by channel". One row per channel in `trend.channels` order (widget "Website chat", email "Email", telegram "Telegram"): channel name and total (title-sm, tabular) at left, a `BarSeries` at right; at 375 px name/total above the chart.
- `BarSeries`: inline SVG, height 64 px, width 100 %, `viewBox` per bucket count, `preserveAspectRatio="none"`; bars `fill: var(--color-accent-default)`, gap 1 px; zero baseline `var(--color-border-default)`; **one y-scale shared by all channels** (max over all counts), so heights compare. A zero bucket draws no bar. `role="img"` and `aria-label` = "{Channel}: {total} conversations, busiest {bucketLabel} with {n}" (or "no conversations"). Under the chart: caption x-labels at the first and last bucket only ("1 Dec", "30 Dec"; weeks "Week of 2 Dec").
- Below all rows: `<details>` "Show as table" → `<table>` with a caption, columns Day/Week + one per channel + Total, numbers right-aligned tabular. This is the text alternative and works on every browser.
- Channel with total 0 still shows (flat baseline, "0").

### Top questions (`TopQuestions`, business)

- h2 "Top questions", help text "What the assistant answered most, by the fact it used." Ordered list of up to 10: fact label (link to `/knowledge/facts/:id`; "Removed fact" plain text), at right "{n} answers" (tabular); behind each row a proportional bar (`--color-accent-soft` background track, width relative to the top row) purely decorative (`aria-hidden`).
- Empty: "No answers from your facts in this period."

### Unanswered topics (`UnansweredTopics`, Owner/Admin)

- h2 "Unanswered topics", caption "{asks} questions the assistant couldn't answer · {unavailable} not in your knowledge, {unsure} unsure, {escalated} handed to staff". List of up to 10: newest question in quotes (body, two-line clamp, full text in the link name), at right "{asks} asks"; chip "Fixed" (success-soft) when `open` is false. Row links to `/review/corrections/:id`.
- When `ungrouped > 0`: footer caption "{n} more not grouped yet." Footer link "Open Coverage" → `/knowledge/coverage`.
- Empty: "Every question in this period was answered." (success icon).

### Response times (`ResponseTimes`)

Small `table` (no card nesting): rows "AI reply" and "Staff reply after escalation"; columns "Median", "90% within", "Count". "—" when null. Agent: the staff row only, label "Your reply after escalation".

### Conversion (`Conversion`, business)

Big figure "{percent} of conversations became leads" then per-channel list: channel, "{withLead} of {conversations}", percent. Link "Open Leads" → `/leads`.

### Visitor feedback (`Feedback`, business)

"{thumbsDown} thumbs down in {conversations} conversations", link "Review feedback" → `/review/corrections`. Info note (info-soft, info icon): "Visitors can't give thumbs up or ratings yet. They'll show here when the chat widget asks for them." (Removed by FEAT-031.)

### Approvals (`ApprovalStats`, when `approvals` is present)

- h2 "Approvals"; Agent with rights: "Your approval decisions".
- Three tiles inside (same `.kpi` look): "Average time to decide" `durationText(mean)` with caption "Median {median}"; "Approval rate" `approvalRate` with caption "{approved+edited} of {decided} decided"; "Requests" `created` with caption "{pending} pending · {expired} expired" (and "· {undeliverable} undeliverable" when > 0).
- "What staff changed when editing" list: `editChangeText` ("Price changed", "Quantity changed", "Items added or removed", "Discount changed", "Note changed") with "{n} edits"; empty: "No edited approvals in this period."
- "Latest reasons" list (≤ 5): chip "Edited" (info-soft) or "Rejected" (danger-soft), reason text, date (SGT "3 Dec"). Hidden when empty.
- Empty cohort: "No approval requests in this period."

## States

- **Loading** (first load or new range): `main` `aria-busy="true"`; skeleton tiles and cards (no `aria-label` on skeleton divs). The range bar stays usable; a range change shows skeletons again only in the figures.
- **Error**: `ErrorState` "Couldn't load insights." [Try again] in place of the figures; range bar and Download CSV stay. A 400 `invalid_range` from a hand-edited URL resets to 30 days.
- **No data yet** (`trend.total = 0` and no approvals): `EmptyState` "No conversations in this period" with "Try a longer range" (switches to 12 months) for business scope; a brand-new tenant sees the same with a secondary link "Test your assistant" → `/coach`. Sections that have their own empty copy still render when only some are empty.
- **Download CSV**: button shows a spinner and "Preparing…" (disabled) while fetching; on success the browser downloads; on failure the shared toast "Couldn't download the CSV. Try again." (existing toast region, no new `role=status`).
- **Agent**: own tiles, trend, staff reply, approvals with rights; single column.
- **Suspended / deleting tenant**: unchanged (the shell replaces the outlet).

## Responsive and accessibility

- 375 px (below 768): tiles two per row, cards full width, range presets scroll within their group; tables turn into stacked lists (design.md `table`/`list`): the trend table lists one item per bucket ("1 Dec · Website chat 3 · Email 1 · Telegram 0 · Total 4"), Response times one item per row. Nothing scrolls the page horizontally. Axe at 375 × 5000.
- Headings: h1 Insights, h2 per section, h3 inside Approvals ("What staff changed when editing", "Latest reasons").
- Charts: `role="img"` + summary label, plus the table; colour is never the only carrier (values are in text).
- Focus: preset change keeps focus on the radio; Apply keeps focus on Apply; no focus moves on data load. No new `role="status"` regions.
- Numbers `tabular-nums`; dates "1 Dec 2026" in SGT; durations "42 s", "3 min", "1 h 20 min".

## Tokens used

`--color-bg-surface`, `--color-bg-fill`, `--color-border-default`, `--color-text-primary`, `--color-text-secondary`, `--color-accent-default` (bars), `--color-accent-soft` (row tracks), `--color-success-soft`/`--color-success-default`, `--color-danger-soft`/`--color-danger-default`, `--color-info-soft`/`--color-info-default`, `--color-warning-default`, `--radius-lg`, `--radius-2xl`, `--radius-sm` (bars none; tracks), `--space-1/2/3/4/6`, `--type-display-*`, `--type-title-*`, `--type-body-*`, `--type-body-sm-*`, `--type-caption-*`.

## Gaps and escalations

- No mockup (D11, M5 run); built code-native from this spec with FEAT-065/076 patterns.
- design.md §9 "Data-visualisation palette" stays open: this screen uses a single accent hue per small multiple, so it needs no categorical palette (D10). A future multi-series chart must define one first (tokens.json + contrast check).
