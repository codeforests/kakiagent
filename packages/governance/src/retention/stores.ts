import { DSR_STORES } from '../dsr/stores.js';

/**
 * Every tenant-scoped table and what the retention purge does with it (GOV-06; FEAT-059 §5.2).
 * `conversation`: deleted with a conversation past its period; `lead`: with a lead past its
 * period; `contact`: with a contact left with no conversation and no lead (D3); `own-purge`:
 * kept shorter by its own purge (D9); `keep`: no personal data, or kept for a reason in D9. A
 * test fails when a table in `TENANT_SCOPED_TABLES` is missing here (the `DSR_STORES` pattern).
 */
export type RetentionAction = 'conversation' | 'lead' | 'contact' | 'own-purge' | 'keep';

export interface RetentionStoreEntry {
  action: RetentionAction;
  why: string;
}

const conv = (why: string): RetentionStoreEntry => ({ action: 'conversation', why });
const contact = (why: string): RetentionStoreEntry => ({ action: 'contact', why });

/** Tables a data request erases that the purge keeps on purpose (D9): the business's KB. */
export const RETENTION_KEEP_REASONS: Record<string, string> = {
  facts: "the business's own KB content; chat-export facts are redacted before mining (D9)",
  fact_versions: 'history of KB facts (D9)',
  kb_chunks: 'search chunks of KB facts (D9)',
  kb_staged_facts: 'KB facts awaiting review (D9)',
};

const DEFINED: Record<string, RetentionStoreEntry> = {
  conversations: conv('the conversation, aged from its last message (D2)'),
  messages: conv('messages of the conversation'),
  conversation_owners: conv('takeover row of the conversation'),
  conversation_summaries: conv('conversation memory'),
  escalations: conv('escalations of the conversation'),
  approvals: conv('drafts quoting the conversation'),
  used_link_nonces: conv('nonces of deleted approvals'),
  suggestions: conv('reply suggestions quoting the conversation'),
  email_messages: conv('email headers of the conversation'),
  email_threads: conv('email thread of the conversation'),
  message_deliveries: conv('delivery rows of its messages'),
  email_attachments: conv('attachments; S3 files by a retention_objects job'),
  corrections: conv('corrections raised from the conversation (D9)'),
  coaching_sessions: conv('replays of deleted corrections'),
  coaching_messages: conv('messages of deleted coaching sessions'),
  leads: { action: 'lead', why: 'aged from its last activity, the contact’s chats included (D2)' },
  contacts: contact('left with no conversation and no lead (D3)'),
  contact_identities: contact("the contact's identifiers"),
  contact_merges: contact('merge history of the contact'),
  telegram_chats: contact("the contact's Telegram chat link"),
  handoff_links: contact('handoff links of the contact or a deleted conversation'),
  consents: contact("the contact's consents; a contact-less one goes with its conversation"),
  audit_pii: contact('audit personal data of the contact; the chain still verifies'),
  visitor_events: { action: 'own-purge', why: 'tracking events, 180 days (FEAT-029)' },
  visitor_tracking_choices: { action: 'own-purge', why: 'tracking choices, 13 months (FEAT-029)' },
  dsr_requests: { action: 'keep', why: 'evidence of the request, requester masked (FEAT-061 D3)' },
  tenant_exports: { action: 'keep', why: 'export job metadata, no personal data (FEAT-062)' },
  support_grants: {
    action: 'keep',
    why: 'support access record, kept with the audit log (FEAT-063 D9)',
  },
  support_sessions: {
    action: 'keep',
    why: 'support access record, kept with the audit log (FEAT-063 D9)',
  },
  ownership_transfers: {
    action: 'keep',
    why: 'ownership record, kept with the audit log (FEAT-010 §4)',
  },
  plan_downgrades: {
    action: 'keep',
    why: "plan record, kept for the tenant's life (FEAT-067 §4)",
  },
  plan_usage_alerts: {
    action: 'keep',
    why: 'alert bookkeeping; stock rows re-arm themselves (FEAT-067 §4)',
  },
};

/** Every other table is `keep`, for the reason `DSR_STORES` gives (or D9's for the KB). */
export const RETENTION_STORES: Record<string, RetentionStoreEntry> = Object.fromEntries(
  Object.entries(DSR_STORES).map(([table, d]) => [
    table,
    DEFINED[table] ?? { action: 'keep', why: RETENTION_KEEP_REASONS[table] ?? d.why },
  ]),
);

export const retentionStoresWith = (action: RetentionAction) =>
  Object.entries(RETENTION_STORES)
    .filter(([, s]) => s.action === action)
    .map(([t]) => t);
