# UI design: FEAT-067 — Plan stubs, limits, trial, downgrade preview, usage meter

> Screens: SCR-APP-046 (new), banner 2 "Trial / plan limit" (design.md §4.3 `banner` 2), upgrade prompt on SCR-APP-007, SCR-APP-023 (add source), SCR-APP-026 and SCR-APP-036 (changed), "Paused" chips on SCR-APP-023, SCR-APP-024 and SCR-APP-036 (changed), SCR-APP-050 (changed: audit texts), SCR-OPS-003 (changed: downgrade preview, pending downgrade) · Design: [technical-design.md](technical-design.md) §3, §5.5 · No mockup (D12)
> Status: designed · 2026-12-23

Read `docs/02-design/design.md` §4 `button`, `checkbox`, section `card`, `meta-grid`, `chip`/`status-badge`, `table`/`list`, §4.3 `alert`, `banner`, `confirm-dialog`, `toast`, `progress`, §4.8 data-view states before building. Use only `var(--…)` tokens and existing `@kaki/ui` components (`Button`, `ConfirmDialog`, `MetaGrid`, `EmptyState`, `ErrorState`) plus the `Meter` this feature moves into `@kaki/ui`; no new tokens. Dates "30 Dec 2026" (SGT). Numbers with thousands separators.

Modern Web Guidance (pinned v1.0.1): searched "meter progress accessibility" and "checkbox group fieldset form"; retrieved `progress`. It recommends the native `<progress>`, which is for task completion; usage against a limit is a meter, so the project's existing `role="meter"` pattern (operator `FairUseMeter`, axe-clean in CI) wins. The guide's "announce completion through a polite status, never focus the bar" is followed for the chooser's live totals. Checkbox lists use native checkboxes in a `fieldset`/`legend` (design.md `checkbox`).

## `Meter` (`@kaki/ui`, moved from `apps/operator/src/parts/meter.tsx`)

- Props `{ label, used, limit (null = unlimited), unit ('conversations' | 'pages' | 'files' | 'channels'), fairUse?: boolean }`. Renders "{used} / {limit}" (tabular) above the `progress meter` track with `role="meter"`, `aria-valuemin=0`, `aria-valuemax=limit`, `aria-valuenow=min(used, limit)`, `aria-valuetext="{used} of {limit} {unit}"`, `aria-label={label}`.
- Levels: normal < 80 %, `warning` 80–99 %, `at-limit` = 100 % (limits) with the text "Limit reached", `over` > 100 % (fair use only) with "Over fair use". Text always accompanies colour. Unlimited: "{used} · Unlimited" and no track.
- The operator's `FairUseMeter` becomes a thin wrapper (its tests keep passing).

## SCR-APP-046 — Plan and usage (dashboard, Owner and Admin)

- **Route** `/settings/plan`. Settings index row (Owner, Admin): "Plan and usage — Your plan, what it includes and how much you've used". Agents opening the URL get the permission-limited state "Ask your Owner or an Admin about the plan." **Contract bindings:** `GET /api/v1/plan`, `GET`/`PUT /api/v1/plan/downgrade`, `POST /api/v1/plan/downgrade/apply`, `POST /api/v1/plan/resume`.
- **Header:** h1 "Plan and usage".
- **Card 1 "Your plan"** (section card): `MetaGrid` "Plan" ({Starter|Growth|Pro} + chip `Trial` (info) / `Trial ended` (warning) / none), "Trial ends" or "Trial ended" (date; only when on trial), "Seats" ("Unlimited"). Text: "To change your plan, ask us{ at <a href=mailto:contact>contact</a>}." (D9).
- **Card 2 "Usage"** (section card): four `Meter`s in a responsive grid (auto-fit, min 240): "Conversations this month" (fair use; caption "Since 1 Dec. Over fair use we may contact you; replies never stop."), "Website pages", "Files" (caption "Files, spreadsheets and chat exports"), "Other channels" (caption "Your website chat is always included"). A metric at its limit shows the meter's "Limit reached" and nothing else.
- **Card 3 "What each plan includes"** (section card): a table (stacked list < 768) with columns Starter / Growth / Pro and rows Other channels (1 / All / All), Website pages, Files, Conversations (fair use), Proactive greetings, Outbound webhooks, Priority support (✓ / —, with visually hidden "Included"/"Not included"). The current plan's column header carries the chip "Your plan" (its text names it; no `aria-current`).
- **Card 4 "Plan change on {date}"** (only with a pending downgrade; placed first, above card 1): `alert` warning lead "Your plan changes to {to} on {date}." body "Choose what stays on. Anything you don't keep is paused, not deleted, and you can resume it if your plan allows." Then:
  - *Owner:* two `fieldset`s with checkboxes. "Knowledge sources" (`legend`), each row: checkbox + name + kind chip + "{pages} pages" or "File" + "{facts} facts"; "Channels" (`legend`), each row: checkbox + channel name + state chip. A totals line updates as boxes change: "Keeping {pages} of {limit} pages · {files} of {limit} files · {channels} of {limit} other channels", in a `role="status"` (polite) element; when over, the line turns to the danger text "Too many kept: {metric} {n} of {limit}." and "Save choice" is disabled with that text as its description. Buttons: `secondary` "Save choice" (toast "Choice saved. It applies on {date}.") and primary "Apply now…" → `ConfirmDialog` "Change to {to} now?" body "{n} sources and {m} channels will pause. Nothing is deleted." confirm "Apply now" → toast "You're now on {to}." 409 `state_changed` → refetch, alert "The plan change was updated by someone else. Check the choice again." 422 `over_limit` → the totals error.
  - *Admin:* the same lists read-only (no checkboxes; "Stays on" / "Pauses" chips) and the text "Only the Owner can change what stays on."
  - "Saved by {name} on {date}" caption when chosen; otherwise "If nothing is chosen, the oldest sources and longest-live channels stay on."
- **Card 5 "Paused"** (only when something is paused): a list of paused sources and channels with "Paused on {date}" and, for the Owner, `secondary` "Resume" per row. No room → the button is disabled with the description "Your plan has no room. Pause or delete something, or ask us to change your plan." Resume → toast "{name} resumed." (channels: "{channel} resumed. Go live from Channels when you're ready." with a link).
- **States:** loading skeleton (cards 1–2); error `ErrorState` "Couldn't load your plan" with "Try again"; trial, trial ended, assigned; pending downgrade; over limit (only reachable during a pending downgrade: the meters show over and card 4 explains).

## Banner 2 — Trial / plan limit (`shell/banners.tsx`, Owner and Admin)

Priority after AI paused (1) and before degraded channel (3); at most two banners show (existing rule). One of, in order:
- Pending downgrade (warning, not dismissible): "Your plan changes to {to} on {date}. Choose what stays on." [Choose] → `/settings/plan`. Admins: same text with [See plan].
- Trial ending (info, dismissible for the session, ≤ 3 days left): "Your trial ends on {date}. You'll stay on Growth until we set your plan." [See plan].
- Trial ended (info, dismissible for the session): "Your trial has ended. You're on Growth until we set your plan." [See plan].
`role="region"` with `aria-label="Plan"`, like the existing banners; not a live region.

## Upgrade prompt `PlanLimitPrompt` (dashboard part)

An inline `alert` warning, shown where the 409 `plan_limit` occurs and also before the action when `GET /plan` already shows the limit reached (the action button is then disabled with the prompt as its description):
- files: "Your {plan} plan includes {limit} files, and you've used them all." · pages: "Your {plan} plan includes {limit} website pages, and you've used them all." (or, when room is short: "Only {n} pages left on your {plan} plan; this website will be read up to {n} pages.") · channels: "Your {plan} plan includes {limit} channel besides your website chat. Take another channel offline first, or ask us to change your plan."
- Action link "See plan and usage" → `/settings/plan`. Places: Add files, Add chat export, Add website (SCR-APP-023 add source and SCR-APP-007 wizard step), Channels go-live (SCR-APP-036, shown under the channel's row).
- Replaces the existing `file_limit_reached` messages on `add-files.tsx` and `add-chat.tsx`.

## "Paused" chips (changed screens)

- SCR-APP-023 Sources and SCR-APP-024 Source: neutral chip "Paused" (icon pause) beside the status; Source shows an `alert` info "Paused by your plan on {date}. Visitors don't get answers from this source until it's resumed." with link "Plan and usage"; Retry is hidden.
- SCR-APP-036 Channels: chip "Paused by plan"; "Go live" hidden; the row's text "Resume it on Plan and usage." with link.

## SCR-APP-050 Audit log (changed)

Texts in `lib/audit.ts`: `plan.downgrade_scheduled` "Plan change to {to} scheduled for {days} days' time", `plan.downgrade_cancelled` "Scheduled plan change cancelled", `plan.downgrade_choice_saved` "Chose what stays on after the plan change ({sources} sources, {channels} channels kept)", `plan.downgrade_applied` "Plan changed; {pausedSources} sources and {pausedChannels} channels paused", `plan.source_resumed` "Resumed a paused source", `plan.channel_resumed` "Resumed a paused channel".

## SCR-OPS-003 Tenant (operator, changed)

- `ChangePlanDialog`: after a plan is picked, it loads `plan-preview` and shows either "Takes effect now." or an `alert` warning "Over the {plan} limits: {pages used/limit}, {files}, {channels}. The change takes effect on {date}; the Owner chooses what pauses." Confirm text unchanged; step-up as today.
- `PlanCard`: a pending downgrade adds `MetaGrid` items "Changes to" ({to}) and "On" ({date}), "Owner's choice" (Saved {date} / Not yet), and `danger-ghost` "Cancel plan change…" → `ConfirmDialog` → step-up → toast "Plan change cancelled."

## Responsive and accessibility

- 375 px: cards stack; the meters grid is one column; the plan table becomes a stacked list per plan; checkbox rows wrap meta under the name; buttons full width.
- Checkbox lists are `fieldset`/`legend`; each checkbox's label is the source or channel name (visible text), with the meta in `aria-describedby`. The totals line is the only live region on the page.
- Meters carry `aria-valuetext`; status is never colour alone.
- axe-clean at 1440 and 375 × 5000 (E2E): SCR-APP-046 default, pending (Owner) and paused; banner 2.

## Tokens used

Existing only: `--color-warning-*`, `--color-info-*`, `--color-danger-*`, `--color-accent-*`, `--color-text-*`, `--color-bg-*`, `--color-border-*`, `--space-*`, `--radius-*`, `--type-*`, `--font-weight-*`.

## Gaps and escalations

- Home's usage meter (SCR-APP-013) is FEAT-065's (D12).
- No mockup (D12); Ken may ask for one before the UI build.
