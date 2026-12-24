# UI design: FEAT-073 — Legal documents, versions, re-acceptance and sub-processor notices

> Screens: SCR-OPS-009 (Legal documents: `/legal` and `/legal/versions/:id`, new); SCR-APP-047 (Privacy and data, partial: re-acceptance and upcoming changes, plus the sign-in gate as its "re-acceptance needed" state); banner 5 "Terms re-acceptance needed" (design.md `banner`); `/legal/:document` supporting route (FEAT-005) · Contracts: [technical-design.md](technical-design.md) §3 · Strategy: code-native, no mockup (D10) · Design system: `docs/02-design/design.md` (`banner`, `alert`, `card`/section card, `status-badge`, `table`/stacked list, `checkbox`, `dialog`/`confirm-dialog`, `meta-grid`; OPS density as built by FEAT-070–072)
> Status: designed · 2026-12-24

Publishing a version emails every business and can change what binds them, so the console makes the date rule and the recipients visible before step-up. On the business side the Owner gets a calm path: a banner during the notice, a review dialog on Privacy and data, and only after the effective date a gate that stops the Owner (not the team, not the assistant) until they accept.

## SCR-OPS-009 — Legal documents

### List (`/legal`)

- **Nav:** `NAV` item "Legal documents" after "Incidents" (document icon path, same stroke style).
- **Header:** title "Legal documents", caption "Publish new versions of the terms and the sub-processor list. Material changes and new sub-processors are announced to every business 30 days ahead."
- **Four section cards** in order ToS, AUP, DPA, Sub-processors, each with heading = document title and:
  - `meta-grid`: "In effect" (version · "since 20 Oct 2026"), "Scheduled" (version · "takes effect 25 Jan 2027" + `status-badge` warning "Scheduled", or "None"), for material terms "Accepted" ("12 of 14 businesses", link to the version page), for a scheduled notice version "Notices" ("14 sent · 1 failed").
  - Actions: "Publish new version" (secondary; disabled with the visible reason "Withdraw the scheduled version first" while one is scheduled), "Withdraw scheduled version" (danger-secondary, only when scheduled).
  - "History" disclosure (`<details>`, closed by default): table Version (link to the version page), Status badge (In effect · Scheduled · Superseded · Withdrawn, icon + text), Material (Yes/No; "—" for sub-processors), Takes effect, Published (date + operator or "System").
  - Sub-processors card only: when `registry.diff` has changes, an `alert` (info) "The code registry has unpublished changes: adds {names}; changes {name} (location)." with the action "Publish new version"; otherwise caption "The published list matches the code registry."
- **Publish version** (`ActionDialog` with step-up, max-width 640; title "Publish {title} version"):
  - Terms: Version label (input, hint "Letters, digits, dots and dashes, e.g. 2027-01-25"), "What's changing" (textarea, required, 2000, hint "Businesses see this in the email and on Privacy and data."), "This is a material change" (checkbox, hint "The Owner of every business must accept it, and it can take effect no sooner than 30 days from today."), Takes effect on (`<input type="date">` with `min` = `earliest.notice` when material else `earliest.immediate`; the hint states the rule and the earliest date in words), Full text (textarea, optional, 200 000, hint for DPA "Use plain text without special symbols; it is printed in the DPA PDF.").
  - Sub-processors: Version label, What's changing, Takes effect on (min from `registry.diff.needsNotice`), and a read-only "Changes from the published list" block: Added / Removed / Changed lines (text, each with an icon; "Location changed" called out), plus "Every business's Owner and Admins will be emailed" when a notice is needed.
  - Recipients line above the buttons: "Emails the Owner of {n} businesses now" / "Emails the Owner and Admins of {n} businesses now" / "No email: takes effect on {date} without re-acceptance".
  - Buttons "Cancel" and "Publish version" (busy "Publishing…"). Validation errors on submit only (ErrorSummary + field messages, the console's form pattern). Server errors inline (`role="alert"`): `version_exists` "This version label is already used."; `version_scheduled` "Another version is already scheduled."; `effective_too_soon` "This change needs 30 days' notice. The earliest date is {date}." (the date field gets the message and `aria-invalid`); `no_changes` "The sub-processor list hasn't changed."; `unsupported_characters` "The DPA text has a character the PDF can't print: {char}."; `no_support_email` "Set the platform support email before publishing notices."
  - On 201: dialog closes, polite status "Published {title} version {v}", navigate to the version page, focus on its `h1`.
- **Withdraw** (`ActionDialog` with step-up, focus on Cancel): title "Withdraw {title} version {v}?", body "It won't take effect. {n} businesses that were already emailed get a short withdrawal email; unsent notices are cancelled." Buttons "Cancel" / "Withdraw version" (danger). On success: status "Withdrawn", focus returns to the card heading.
- **States:** loading (skeleton cards, `main[aria-busy="true"]`), error (`ErrorState` with Retry). There is no empty state (seed versions always exist).

### Version (`/legal/versions/:id`)

- Breadcrumb "Legal documents" › "{title} {version}"; `h1` "{title} {version}"; status badge; `meta-grid`: Takes effect, Published (date, operator), Material, Withdrawn (when set).
- "What's changing" paragraph (the summary).
- Terms: "Full text" card: the body as paragraphs in a scrollable focusable region (`role="region"`, name "Full text", `tabIndex=0`, max-height 480) or "No full text yet. The page shows a note that it arrives before the pilot." Sub-processors: the list table (Name, Service, Purpose, Location, Data stored) and transfers table, with the diff against the previous version above as an `alert` (info).
- "Email sent to businesses" (when a notice was needed): the frozen subject and text in a read-only region (as FEAT-072's notice text).
- **Businesses** table: segmented "Show" radios "Not yet accepted" (default for material terms) / "All"; columns Business (link `/tenants/:id`), Accepted ("12 Jan 2027, 14:05" · "Not yet" with icon), Notice (Sent {time} · "Sending, attempt {n}" · "Failed after 24 hours" danger icon + text · "—"), Recipients ("2 people"). For sub-processors the Accepted column is omitted. Refetch every 15 s while any notice is unsent. Empty: "Every business has accepted this version."
- States: loading, not found ("This version doesn't exist." + back link), error.

### Texts (`apps/operator/src/lib/legal.ts`, unit-tested)

Document titles, version statuses, notice states, diff lines, recipients line, date-rule hints. Operator audit texts: `legal.published` "Published a legal document version", `legal.withdrawn` "Withdrew a scheduled legal document version".

## SCR-APP-047 — Privacy and data (partial)

- **Terms section** (was "Terms you accepted"; heading "Terms", `id="terms"` for the banner link): one row per document: title, "Version {accepted} · accepted {date}" or "Not accepted yet", and a `status-badge`: none for `ok`, warning "Accept by {date}" for `due`, danger "Acceptance needed" for `required`. When `toAccept` exists, the row shows "New version {v}, takes effect {date}: {summary}" and a "Read {title} {v}" link (`/legal/{doc}?version={v}`, new tab with sr-only "(opens in a new tab)").
  - Owner (`canAccept`): one primary button "Review and accept" when any `toAccept` exists. It opens a `FormDialog` "Accept the updated terms": the list of documents with version, date and summary, each with its Read link; a required checkbox "I have read and accept the {list joined with 'and'}"; buttons "Cancel" / "Accept" (busy "Saving…"). Without the box ticked, submit shows the field error "Tick the box to accept." On success: toast "Thanks. The updated terms are accepted.", the section refetches, focus to the section heading. `terms_changed` → inline alert "The terms changed while you were reading. Review them again." and the dialog refreshes its list.
  - Admin: the same rows read-only with "Only the Owner can accept the terms."
  - The old line "You'll be asked to accept it the next time you sign in." goes.
- **Documents section:** "Sub-processors (version {v}, in effect since {date})"; when `upcoming` exists, an `alert` (info) above the table: lead "Changing on {date}:" body "adds {names}" / "moves {name} to {location}" / "removes {names}", with "If you object, contact support before {date}." The PDFs' captions show the version in effect.

### Re-acceptance gate (Owner, any `required` document; `shell/terms-gate.tsx`)

Rendered by the shell instead of the outlet (as the deletion shell), keeping the top bar with the account menu. Layout: `main` with `h1` "Accept the updated terms to continue" (focused on mount), lede "These changes took effect on {date}. Your team and your assistant keep working; you can use the dashboard once you accept.", the documents list as in the dialog (summary + Read link), the required checkbox, primary "Accept and continue", secondary "Sign out". Error and `terms_changed` as in the dialog. On success the shell renders the requested route; polite status "Thanks. The updated terms are accepted."

### Banner 5 (`shell/banners.tsx`, Owner only, `due`)

Warning, dismissible for the session (as banner 2): "Updated terms take effect on {date}. Review and accept them." with the link "Review terms" → `/settings/privacy#terms`. Not shown when the gate shows. Priority per design.md (after support access, before deletion).

### Audit log texts (`apps/dashboard/src/lib/audit.ts`)

`legal.notified` "Legal notice emailed: {document} version {version}" (kind `withdrawn`: "Withdrawal notice emailed: …"); `terms.accepted` with `reason: 'reaccept'` "Accepted updated terms".

## `/legal/:document` (supporting route, outside the shell)

`AuthLayout` with title = document title; note "Version {v} · in effect since {date}" (or "Takes effect {date}" for a scheduled `?version=`); the summary as a lede; the body as paragraphs, or "The full text will be published here before the pilot." when empty; when viewing the version in effect and an upcoming one exists, an `alert` (info) "A new version takes effect on {date}." with the link "Read version {v}". Unknown document or version → the existing not-found.

## Responsive and accessibility

- Cards stack; tables scroll inside focusable, positioned `.table-scroll` regions; below 768 px the dashboard's terms rows are a stacked list. Dialogs become bottom sheets. Axe at 1440 and 375 × 5000 (waiting for no `main [aria-busy="true"]`).
- States always text plus icon. Date inputs labelled with "(Singapore date)". Each card's buttons named with the document (sr-only suffix) so "Publish new version" is unique per card.
- One polite status region per page.

## Tokens used

Existing tokens only (`--surface-*`, `--text-*`, `--border-*`, `--space-*`, `--radius-*`, `--warning-*`/`--danger-*`/`--info-*` for banner, alerts and badges). No token changes.

## Gaps and escalations

- No mockup (D10). The gate is a state of SCR-APP-047's re-acceptance flow, not a new screen ID.
- The full legal text arrives after legal review; the pages show the existing note meanwhile.

## Modern Web Guidance (trial)

- Searched "terms acceptance checkbox" (top hits `checkbox`, `forms`) and "date input minimum"; retrieved `required-field-feedback`. Adopted: errors for the required checkbox and fields only after a submit attempt, never on load. Not adopted: the `:user-invalid` + `aria-invalid` sync script, because both apps already validate on submit with `ErrorSummary` and field messages (project wins).
