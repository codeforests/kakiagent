import type { ExportStep } from '@kaki/contracts';
import { getTableColumns, schema } from '@kaki/db';

/**
 * What the tenant data export writes for each tenant-scoped table (GOV-12; FEAT-062 §5.2,
 * D3, D4). A unit test fails when a table in `TENANT_SCOPED_TABLES` isn't classified, or an
 * `omit` names a column the table doesn't have; the migration's `app_export` grants leave out
 * the same columns, so a mismatch also fails the build's integration test.
 */
export type ExportFormat = 'csv' | 'jsonl' | 'json';

export interface ExportedStore {
  kind: 'export';
  step: ExportStep;
  /** Path inside the ZIP. Absent: nested into `nestIn`'s lines. */
  file?: string;
  format?: ExportFormat;
  /** Order of the rows (a stable key). */
  orderBy: string[];
  /** Columns left out (secrets, token hashes, embeddings, operator-only settings). */
  omit?: string[];
  /** Nested under each line of another exported table (JSONL). */
  nestIn?: { table: string; as: string; parentKey: string; childKey: string };
  /** One object, not an array (single-row settings). */
  single?: boolean;
}

export interface OmittedStore {
  kind: 'omit';
  why: string;
  /** The named columns some file still shows (`settings/channels.json`). */
  columns?: string[];
}

export type ExportStoreEntry = ExportedStore | OmittedStore;

const settings = (file: string, orderBy: string[], extra: Partial<ExportedStore> = {}) =>
  ({ kind: 'export', step: 'settings', file, format: 'json', orderBy, ...extra }) as ExportedStore;
const at = (
  step: ExportStep,
  file: string,
  format: ExportFormat,
  orderBy: string[],
  extra: Partial<ExportedStore> = {},
): ExportedStore => ({ kind: 'export', step, file, format, orderBy, ...extra });
const omit = (why: string, columns?: string[]): OmittedStore =>
  columns ? { kind: 'omit', why, columns } : { kind: 'omit', why };

/** In file order: the builder writes the tables in this order, a step at a time. */
export const EXPORT_STORES: Record<string, ExportStoreEntry> = {
  // settings/
  tenants: settings('settings/business.json', ['id'], {
    single: true,
    omit: [
      'route_complexity_threshold',
      'route_min_confidence',
      'cost_governor_step',
      'cost_governor_changed_at',
      // Operator IDs (FEAT-070 §4): the plan and suspension themselves are exported.
      'plan_assigned_by',
      'suspended_by',
      // FEAT-010 §4: the schedule's dates are exported; who asked and the timer's marks aren't.
      'deletion_requested_by',
      'deletion_reminded_at',
      'purge_started_at',
    ],
  }),
  business_profiles: settings('settings/business-profile.json', ['tenant_id'], { single: true }),
  holidays: settings('settings/holidays.json', ['day']),
  assistant_settings: settings('settings/assistant.json', ['version']),
  boundary_rules: settings('settings/boundary-rules.json', ['version']),
  privacy_settings: settings('settings/privacy.json', ['version']),
  wording_versions: settings('settings/wordings.json', ['kind', 'seq', 'id']),
  widget_settings: settings('settings/widget.json', ['tenant_id'], { single: true }),
  lead_settings: settings('settings/lead-settings.json', ['version']),
  escalation_routing: settings('settings/escalation-routing.json', ['tenant_id'], { single: true }),
  retention_settings: settings('settings/retention.json', ['tenant_id'], { single: true }),
  memberships: at('settings', 'settings/team.csv', 'csv', ['created_at', 'user_id']),
  // FEAT-063 D9: support access, without operator IDs (the operator's name is kept).
  support_grants: at('settings', 'settings/support-access.csv', 'csv', ['granted_at', 'id'], {
    omit: ['operator_id'],
  }),
  support_sessions: at('settings', 'settings/support-sessions.csv', 'csv', ['started_at', 'id'], {
    omit: ['operator_id', 'operator_session_id'],
  }),
  // FEAT-010 §4: user IDs as in team.csv, which names them.
  ownership_transfers: at('settings', 'settings/ownership-transfers.csv', 'csv', [
    'created_at',
    'id',
  ]),
  // FEAT-067 §4: the plan's downgrades; the operator's ID stays out (operators are platform staff).
  plan_downgrades: at('settings', 'settings/plan-downgrades.csv', 'csv', ['requested_at', 'id'], {
    omit: ['requested_by'],
  }),
  // kb/
  facts: at('kb', 'kb/facts.jsonl', 'jsonl', ['id']),
  fact_versions: {
    kind: 'export',
    step: 'kb',
    orderBy: ['fact_id', 'version'],
    nestIn: { table: 'facts', as: 'versions', parentKey: 'id', childKey: 'fact_id' },
  },
  kb_sources: at('kb', 'kb/sources.csv', 'csv', ['created_at', 'id'], { omit: ['upload_key'] }),
  kb_source_pages: at('kb', 'kb/source-pages.jsonl', 'jsonl', [
    'source_id',
    'attempt',
    'seq',
    'id',
  ]),
  kb_staged_facts: at('kb', 'kb/staged-facts.csv', 'csv', ['source_id', 'created_at', 'id']),
  corrections: at('kb', 'kb/corrections.jsonl', 'jsonl', ['created_at', 'id']),
  coaching_sessions: at('kb', 'kb/coaching-sessions.jsonl', 'jsonl', ['id']),
  coaching_messages: {
    kind: 'export',
    step: 'kb',
    orderBy: ['session_id', 'seq'],
    nestIn: { table: 'coaching_sessions', as: 'messages', parentKey: 'id', childKey: 'session_id' },
  },
  suggestions: at('kb', 'kb/suggestions.csv', 'csv', ['created_at', 'id']),
  // conversations/
  conversations: at('conversations', 'conversations/conversations.jsonl', 'jsonl', ['id']),
  messages: {
    kind: 'export',
    step: 'conversations',
    orderBy: ['conversation_id', 'seq'],
    omit: ['gap_embedding'],
    nestIn: {
      table: 'conversations',
      as: 'messages',
      parentKey: 'id',
      childKey: 'conversation_id',
    },
  },
  conversation_owners: at('conversations', 'conversations/owners.csv', 'csv', ['conversation_id']),
  conversation_summaries: at('conversations', 'conversations/summaries.jsonl', 'jsonl', [
    'conversation_id',
    'upto_seq',
    'id',
  ]),
  escalations: at('conversations', 'conversations/escalations.csv', 'csv', ['created_at', 'id']),
  approvals: at('conversations', 'conversations/approvals.jsonl', 'jsonl', ['created_at', 'id']),
  email_threads: at('conversations', 'conversations/email-threads.csv', 'csv', ['conversation_id']),
  email_messages: at('conversations', 'conversations/email-messages.csv', 'csv', [
    'conversation_id',
    'created_at',
    'rfc_message_id',
  ]),
  email_attachments: at('conversations', 'conversations/email-attachments.csv', 'csv', [
    'created_at',
    'id',
  ]),
  message_deliveries: at('conversations', 'conversations/deliveries.csv', 'csv', [
    'conversation_id',
    'message_id',
  ]),
  // contacts/
  contacts: at('contacts', 'contacts/contacts.csv', 'csv', ['created_at', 'id']),
  contact_identities: at('contacts', 'contacts/identities.csv', 'csv', [
    'contact_id',
    'created_at',
    'id',
  ]),
  contact_merges: at('contacts', 'contacts/merges.jsonl', 'jsonl', ['created_at', 'id']),
  telegram_chats: at('contacts', 'contacts/telegram-chats.csv', 'csv', ['chat_id']),
  leads: at('leads', 'leads/leads.csv', 'csv', ['created_at', 'id']),
  // D4: withdrawals included, so the business keeps honouring them.
  consents: at('consents', 'contacts/consents.csv', 'csv', ['created_at', 'id']),
  visitor_events: at('tracking', 'tracking/page-views.csv', 'csv', ['viewed_at', 'id']),
  visitor_tracking_choices: at('tracking', 'tracking/choices.csv', 'csv', [
    'decided_at',
    'visitor_id',
  ]),
  dsr_requests: at('requests', 'requests/data-requests.csv', 'csv', ['created_at', 'id']),
  audit_entries: at('audit', 'audit/audit-log.csv', 'csv', ['seq']),
  // Left out, with why (§5.2).
  channel_connections: omit(
    'sealed channel credentials; settings/channels.json lists the connected channels only',
    ['kind', 'state', 'health', 'created_at'],
  ),
  email_settings: omit('email channel set-up and verification tokens'),
  telegram_settings: omit('the bot connection and its webhook secret'),
  telegram_alert_links: omit('staff alert links and their link codes'),
  audit_pii: omit('copies of personal data held elsewhere (FEAT-060 D5)'),
  audit_heads: omit('the chain head, derivable from audit/audit-log.csv'),
  kb_chunks: omit('search embeddings derived from the facts'),
  outbox: omit('internal job queue'),
  inbound_events: omit('webhook de-duplication records'),
  usage_events: omit('platform model usage and cost records'),
  notifications: omit('alerts already delivered to the team'),
  notification_prefs: omit("each member's own alert preferences"),
  onboarding_progress: omit('set-up checklist progress'),
  terms_acceptances: omit("the platform's evidence of terms acceptance"),
  invitations: omit('pending invitations and their token hashes'),
  used_link_nonces: omit('short-lived approval link nonces'),
  handoff_links: omit('short-lived channel handoff links'),
  tenant_exports: omit('export job metadata, not business data'),
  plan_usage_alerts: omit('usage alert bookkeeping (which levels were alerted), not business data'),
};

export const exportedStores = (): [string, ExportedStore][] =>
  Object.entries(EXPORT_STORES).filter((e): e is [string, ExportedStore] => e[1].kind === 'export');

/** The tables nested into a parent's lines, by parent. */
export const nestedInto = (parent: string): [string, ExportedStore][] =>
  exportedStores().filter(([, s]) => s.nestIn?.table === parent);

const NAME = Symbol.for('drizzle:Name');
/** Column names per table, in schema order, from the Drizzle schema. */
export const SCHEMA_COLUMNS: ReadonlyMap<string, readonly string[]> = new Map(
  (Object.values(schema) as unknown[])
    .filter((v): v is Parameters<typeof getTableColumns>[0] & { [NAME]: string } =>
      Boolean(v && typeof v === 'object' && NAME in v),
    )
    .map((t) => [
      t[NAME],
      Object.values(getTableColumns(t)).map((c) => (c as { name: string }).name),
    ]),
);

/** The columns the export reads from a table: all but its `omit` list. */
export function exportColumns(table: string): string[] {
  const s = EXPORT_STORES[table];
  const cols = SCHEMA_COLUMNS.get(table);
  if (!s || !cols) throw new Error(`export: unknown table ${table}`);
  if (s.kind === 'omit') return [...(s.columns ?? [])];
  return cols.filter((c) => !(s.omit ?? []).includes(c));
}
