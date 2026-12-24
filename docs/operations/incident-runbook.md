# Security incident runbook (GOV-10, UC-38; FEAT-072)

What the platform team does when personal data held for a business may have been exposed. We are each business's **data intermediary** under the PDPA: we tell every affected business **within 24 hours of confirming that its data is affected**, with the facts it needs for its own assessment and PDPC notification. Design: `docs/features/FEAT-072-security-incidents/technical-design.md`.

This page is linked from the operator console's Incidents page, from incident alert emails (`INCIDENT_RUNBOOK_URL`) and from every AWS alarm description (`incident_runbook_url`).

## Roles

- **Operator on duty**: runs the steps below in the operator console (`/incidents`) and keeps the incident record current.
- **Ken (decision-maker)**: decides whether an incident is a breach, approves containment that affects paying businesses (suspension, forced sign-out), and signs off the close.
- If the operator on duty is Ken, write the decisions in the incident's notes anyway: the record must show who decided what and when.

## Triggers

Start an incident (step 1) as soon as any of these suggests personal data may have been read, changed, lost or sent where it shouldn't:

- An operator alert (spend spike, abuse flag) whose pattern looks like data access rather than load.
- An AWS alarm (CloudWatch, GuardDuty finding, SES bounce or complaint spike, unexpected IAM activity).
- A business reports something (wrong customer data shown, an email they didn't send, a former staff member still signed in).
- A sub-processor notifies us of an incident (AWS, Anthropic through Bedrock, Cohere, the email provider).
- Anyone on the team notices something.

When in doubt, record it: a suspected incident closed as "not a breach" costs minutes; an unrecorded one can't be shown to PDPC later.

## Steps

### 1. Record (console: Incidents → Record incident)

Title, source, when it was detected, and a short summary of what was seen. The console gives it the next reference (`INC-<year>-<NNN>`, Singapore year). Status starts at **Suspected**.

Never paste personal data into the record: no customer names, emails, phone numbers, NRIC, card or bank numbers. The console masks NRIC, card and bank numbers, but the rule is yours. Describe data by kind and count.

### 2. Contain

Stop further exposure before anything else. The levers, roughly in order of reach:

- **Revoke the credential** that leaked (rotate the secret in Secrets Manager, disable the IAM key, revoke the bot token) and redeploy the role that uses it.
- **Suspend a business** (console: tenant detail → Suspend, reason "Security"): AI replies stop and its open dashboard connections close.
- **Kill switch**: the business's Owner can pause AI replies at once from the dashboard; ask them if suspension is too broad.
- **End sessions**: delete the affected users' rows in `sessions` (dashboard) or use "Sign out everywhere" (operators), and rotate any signing secret that leaked.
- **Block traffic** at the edge (WAF rule, CloudFront geo or IP block) for an active attacker.

Write each action and its time in the incident's notes.

### 3. Assess (console: incident detail → Assessment)

Move the status to **Assessing** and fill in, as facts become known:

- When it happened (from / to), the cause, the kinds of data involved, the likely impact on the people affected, what we have done, and what each business should do.
- **Businesses**: add every business whose data may be involved (**Possible**). For each, decide **Affected** (with our best estimate of how many of its customers or staff) or **Not affected**.

Marking a business **Affected** starts its **24-hour clock** (it never restarts) and moves the incident to **Confirmed**. The console shows each business's due time; an operator alert is emailed if no notice has gone out **12 hours** after confirmation, and every notice failure that lasts 24 hours raises another alert.

Evidence to keep with the record (store it in the restricted incident folder, never in the incident text):

- CloudWatch Logs Insights queries and their results (the query text, the time range, and an export), for the API, workers and edge.
- `pnpm audit:verify --tenant <uuid>` for each affected business: proves its audit chain is intact against the S3 anchors (exit 1 names the first broken entry).
- The operator audit (console: Audit) for the period, if an operator account may be involved.
- Sub-processor notices and our correspondence with them.

### 4. Notify each affected business (console: business row → Preview notice → Send)

The preview shows the exact email, the number of recipients (the business's active Owner and Admins) and any fact still marked "Still being assessed". Don't wait for every fact: the deadline matters more, and updates can follow.

Notice checklist (the email carries these sections; check each reads right for this business):

- [ ] What happened, in plain words.
- [ ] When it happened and when we found it (Singapore time), and how we found it.
- [ ] The cause, if known.
- [ ] The kinds of data involved.
- [ ] How many of **this business's** customers or staff are affected (never another business's figures or name).
- [ ] The likely impact, and what we have done.
- [ ] What the business should do, plus the fixed PDPA text (assess within 30 days; notify PDPC within 3 calendar days of assessing it notifiable).
- [ ] Who to contact (the platform support address, `SUPPORT_EMAIL`).

Sending needs a fresh authenticator code. The scheduler emails it within a minute and retries for 24 hours; the console shows when it was queued and sent. Send an **Update** whenever material facts change (cause found, numbers revised, containment done).

### 5. Close (console: incident detail → Close)

- **Breach**: every affected business has a sent initial notice, and no business is left Possible.
- **Not a breach**: no business is affected (for example, the leaked key had no access).

Write the closing note: the decision, who made it (Ken), the lessons and follow-up actions with owners. Then file follow-up work as normal tasks.

## Tabletop test

GOV-10 requires one test of this runbook before pilot go-live. Until a row is recorded below, GOV-10 stays partial.

**Scenario.** At 09:40 on a weekday a GuardDuty finding shows a read-only database credential used from an unknown IP over the last six hours. Logs show reads of the `contacts` and `messages` tables for two businesses. One of them emails support an hour later asking why customers got a phishing email mentioning their bakery.

Walk through steps 1–5 in the console against a local or staging stack (seed businesses, not real ones): record, contain (rotate the credential, decide on suspension), assess (two businesses affected, one ruled out), send both initial notices and check they arrive in Mailpit with the right business's figures only, send one update, and close as a breach. Time each step against the 24-hour and 12-hour marks.

| Date | Participants | Findings and changes to this runbook |
|---|---|---|
| | | |
