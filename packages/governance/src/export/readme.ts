/**
 * The README inside every export ZIP (FEAT-062 §5.3, D3). The same text as
 * `docs/operations/tenant-export-format.md`; a unit test keeps them identical.
 */
export const EXPORT_FORMAT_VERSION = 1;

export const EXPORT_README = `# KakiAgent data export: format

This archive holds all the data KakiAgent keeps for your business (GOV-12). It was requested by an Owner or Admin from **Settings → Privacy and data → Export all data** and can be downloaded for 24 hours after it is ready; then the file is deleted. Every request, download and expiry is recorded in your audit log.

## Encodings

- Text is UTF-8. CSV files follow RFC 4180 with a byte-order mark and CRLF line ends, so spreadsheets open them as UTF-8. A cell that a spreadsheet would read as a formula (starting with \`=\`, \`+\`, \`-\`, \`@\`, a tab or a carriage return) starts with \`'\`.
- JSON Lines (\`.jsonl\`) files hold one JSON object per line, separated by \`\\n\`. JSON (\`.json\`) files hold one object or an array.
- Times are ISO 8601 in UTC (\`2026-11-30T02:00:00.000Z\`). The audit log also has a \`time_sgt\` column in Singapore time.
- Column names are the database column names. Lists and structured values in a CSV cell are JSON.
- IDs are UUIDs and link files together: \`conversation_id\` in one file is \`id\` in \`conversations/conversations.jsonl\`, \`contact_id\` is \`id\` in \`contacts/contacts.csv\`, and so on.

## Files

| Path | Format | What it holds |
|---|---|---|
| \`manifest.json\` | JSON | Format version, business name, when the export was made, the snapshot time, each file's row count and SHA-256, and any file that could not be read (\`missingFiles\`). |
| \`README.md\` | Markdown | This document. |
| \`settings/business.json\` | JSON | The business: name, address slug, status, widget key, allowed websites, assistant pause state. |
| \`settings/business-profile.json\` | JSON | Business profile: UEN, industry, contact details, languages, opening hours, GST registration. |
| \`settings/holidays.json\` | JSON | Holidays and closures. |
| \`settings/assistant.json\` | JSON | Assistant settings, every saved version. |
| \`settings/boundary-rules.json\` | JSON | Boundary rules (allowed and blocked topics, discount and quote limits), every saved version. |
| \`settings/privacy.json\` | JSON | Privacy settings, every saved version. |
| \`settings/wordings.json\` | JSON | Privacy notice, purpose and marketing wordings, every version. |
| \`settings/widget.json\` | JSON | Widget appearance and tracking settings. |
| \`settings/lead-settings.json\` | JSON | Lead capture and scoring settings, every saved version. |
| \`settings/escalation-routing.json\` | JSON | Who escalations go to. |
| \`settings/retention.json\` | JSON | Retention periods and the last purge run. |
| \`settings/channels.json\` | JSON | The connected channels: kind, state and health only. |
| \`settings/team.csv\` | CSV | Team members: user ID, email, name, role, status, approval rights, joined. |
| \`settings/support-access.csv\` | CSV | Support access grants: areas, length, note, who granted or revoked them and when, the support person's name. |
| \`settings/support-sessions.csv\` | CSV | Support sessions under each grant: the support person's name, start, last activity, end and why it ended. |
| \`settings/ownership-transfers.csv\` | CSV | Ownership transfers: from and to whom (user IDs, named in team.csv), state, when asked, answered and when they expire. |
| \`settings/plan-downgrades.csv\` | CSV | Plan downgrades: from and to which plan, state, when requested, due and applied, what the Owner kept (source and channel IDs), who chose (user ID) and how many sources and channels were paused. |
| \`kb/facts.jsonl\` | JSON Lines | Knowledge-base facts, one per line, each with its \`versions\` (oldest first). |
| \`kb/sources.csv\` | CSV | Knowledge sources (websites, files, chat exports) and their results. |
| \`kb/source-pages.jsonl\` | JSON Lines | Pages and file parts read from each source, with their text. |
| \`kb/staged-facts.csv\` | CSV | Facts found in sources that are waiting for review. |
| \`kb/corrections.jsonl\` | JSON Lines | Corrections proposed to the knowledge base and their decisions. |
| \`kb/coaching-sessions.jsonl\` | JSON Lines | Coaching sessions, each with its \`messages\`. |
| \`kb/suggestions.csv\` | CSV | Reply suggestions offered to the team. |
| \`conversations/conversations.jsonl\` | JSON Lines | Conversations, each with its \`messages\` in order. A conversation with more than 5,000 messages continues on the next line with the same \`id\` and the next \`part\` number. |
| \`conversations/owners.csv\` | CSV | Team members who took over a conversation. |
| \`conversations/summaries.jsonl\` | JSON Lines | The assistant's conversation memory. |
| \`conversations/escalations.csv\` | CSV | Escalations to the team and how they were resolved. |
| \`conversations/approvals.jsonl\` | JSON Lines | Replies held for approval: the request, draft, final text and decision. |
| \`conversations/email-threads.csv\` | CSV | Email thread subjects and headers. |
| \`conversations/email-messages.csv\` | CSV | Email message IDs per conversation message. |
| \`conversations/email-attachments.csv\` | CSV | Email attachments and their scan results. |
| \`conversations/deliveries.csv\` | CSV | Delivery status of replies sent by email and Telegram. |
| \`contacts/contacts.csv\` | CSV | Contacts. |
| \`contacts/identities.csv\` | CSV | Each contact's emails, phone numbers and chat IDs, and whether they were verified. |
| \`contacts/merges.jsonl\` | JSON Lines | Contacts merged together, with what moved, and undos. |
| \`contacts/telegram-chats.csv\` | CSV | Telegram chats linked to contacts. |
| \`contacts/consents.csv\` | CSV | Consent records, including withdrawals. |
| \`leads/leads.csv\` | CSV | Leads with their details, status and score. |
| \`tracking/page-views.csv\` | CSV | Website page views recorded by the widget. |
| \`tracking/choices.csv\` | CSV | Visitors' tracking choices. |
| \`requests/data-requests.csv\` | CSV | Personal data requests (PDPA) and their outcomes. Requests whose data was deleted keep the requester's details masked. |
| \`audit/audit-log.csv\` | CSV | The audit log, oldest first, with the same columns as the audit log export on the Audit log page. Personal data is never included, only whether it is kept or erased. |
| \`files/kb/<source id>-<name>\` | as uploaded | Files uploaded as knowledge sources. |
| \`files/attachments/<attachment id>-<name>\` | as received | Email attachments that passed the virus scan. |

## Withdrawn consent

Contacts who withdrew consent are included, with their withdrawal in \`contacts/consents.csv\` (\`decision\` = \`withdrawn\`), so you can keep honouring it. Don't use them for marketing.

## What is left out, and why

- Channel credentials, bot tokens, webhook secrets and link codes: they would let someone act as your business. \`settings/channels.json\` lists the connected channels only.
- Personal data copied into the audit log: it is a copy of data held in the files above.
- Search embeddings: they are derived from the facts.
- The audit chain head: it is the last line of \`audit/audit-log.csv\`.
- Internal records: the job queue, webhook de-duplication, model usage, delivered alerts, alert preferences, the set-up checklist, terms acceptances, pending invitations, short-lived approval and handoff links, and export job records.

## Keeping this file safe

This archive holds your customers' personal data. Store it securely and delete copies you no longer need. Data deleted later (by a data request or the retention purge) is still in an export made before; it is your responsibility to delete it from copies you keep.
`;
