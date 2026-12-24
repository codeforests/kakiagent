import { sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  bigint,
  boolean,
  check,
  customType,
  date,
  foreignKey,
  index,
  inet,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  real,
  smallint,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  vector,
} from 'drizzle-orm/pg-core';

/**
 * Walking-skeleton schema (FEAT-001). Every tenant-scoped table has `tenant_id`
 * leading its primary key and indexes, with forced RLS added in migration 0001
 * (ADR-005). Later features add their tables through detailed design.
 */

/** Plan tiers (SRS D2, FEAT-070 §3); mirrored by `PLAN_TIERS` in `@kaki/tenancy`. */
export const PLAN_TIERS = ['starter', 'growth', 'pro'] as const;
/** Why an operator suspended a tenant (FEAT-070 §3). */
export const SUSPEND_REASONS = [
  'aup_breach',
  'security',
  'abuse_spend',
  'owner_request',
  'other',
] as const;

export const tenants = pgTable(
  'tenants',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    slug: text('slug').notNull().unique(),
    name: text('name').notNull(),
    status: text('status', { enum: ['active', 'suspended'] })
      .notNull()
      .default('active'),
    /**
     * Widget key and allowed origins (CHN-11): stay here (FEAT-032 D2), because
     * `resolve_widget_key` and FEAT-012's source write read them; the rest of the widget's
     * settings are in `widget_settings`, owned by the channels module.
     */
    widgetKey: text('widget_key').notNull().unique(),
    allowedOrigins: text('allowed_origins')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    /** Kill switch (architecture §6.5, ADR-013): read by the send gate via `visitor_tenant_state()`. */
    aiPaused: boolean('ai_paused').notNull().default(false),
    /** When the current pause started and who started it (GOV-08, FEAT-057 §4); null while running. */
    aiPausedAt: timestamp('ai_paused_at', { withTimezone: true }),
    aiPausedBy: uuid('ai_paused_by').references(() => users.id, { onDelete: 'set null' }),
    /**
     * Reply routing policy (ADR-007 decision 1, FEAT-004 D10): operator settings, read by
     * the visitor zone through `visitor_tenant_state()`. The cost governor moves the step.
     */
    routeComplexityThreshold: real('route_complexity_threshold').notNull().default(0.6),
    routeMinConfidence: real('route_min_confidence').notNull().default(0.5),
    costGovernorStep: smallint('cost_governor_step').notNull().default(0),
    costGovernorChangedAt: timestamp('cost_governor_changed_at', { withTimezone: true }),
    /** Months before an approved fact of each type is due for re-confirmation (KB-17, FEAT-018 D6). */
    factReviewMonths: jsonb('fact_review_months')
      .$type<{ product: number; faq: number; policy: number; promotion: number }>()
      .notNull()
      .default(sql`'{"product":6,"faq":6,"policy":6,"promotion":6}'::jsonb`),
    /** The Owner requires two-step verification of every member (AUTH-03, FEAT-006 §4). */
    mfaRequired: boolean('mfa_required').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    /**
     * Plan tier (DSH-04, FEAT-070 D7): set by a Platform Operator. Unassigned
     * (`plan_assigned_at` null) means the 14-day Growth trial, then Growth until assigned
     * (SRS D10). FEAT-067 builds limits on it.
     */
    plan: text('plan', { enum: PLAN_TIERS }).notNull().default('growth'),
    planAssignedAt: timestamp('plan_assigned_at', { withTimezone: true }),
    planAssignedBy: uuid('plan_assigned_by').references((): AnyPgColumn => operators.id, {
      onDelete: 'set null',
    }),
    /** Suspension by a Platform Operator (DSH-06, FEAT-070 D8); `status` says whether it holds. */
    suspendedAt: timestamp('suspended_at', { withTimezone: true }),
    suspendedBy: uuid('suspended_by').references((): AnyPgColumn => operators.id, {
      onDelete: 'set null',
    }),
    suspendReason: text('suspend_reason', { enum: SUSPEND_REASONS }),
    /**
     * Deletion schedule (AUTH-07, FEAT-010 §4): set by the Owner, cleared by a restore before
     * `delete_after`. A tenant is "deleting" while `delete_after` is set; `purge_started_at`
     * is set when the scheduler claims it, after which restore is impossible.
     */
    deletionRequestedAt: timestamp('deletion_requested_at', { withTimezone: true }),
    deletionRequestedBy: uuid('deletion_requested_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    deleteAfter: timestamp('delete_after', { withTimezone: true }),
    deletionRemindedAt: timestamp('deletion_reminded_at', { withTimezone: true }),
    purgeStartedAt: timestamp('purge_started_at', { withTimezone: true }),
  },
  (t) => [
    check(
      'tenants_deletion_ck',
      sql`(${t.deletionRequestedAt} is null) = (${t.deleteAfter} is null) and (${t.deleteAfter} is not null or (${t.deletionRequestedBy} is null and ${t.deletionRemindedAt} is null and ${t.purgeStartedAt} is null))`,
    ),
    check('tenants_plan_ck', sql`${t.plan} in ('starter', 'growth', 'pro')`),
    check(
      'tenants_suspend_reason_ck',
      sql`${t.suspendReason} is null or ${t.suspendReason} in ('aup_breach', 'security', 'abuse_spend', 'owner_request', 'other')`,
    ),
    check(
      'tenants_suspension_ck',
      sql`(${t.status} = 'suspended' and ${t.suspendedAt} is not null and ${t.suspendReason} is not null) or (${t.status} = 'active' and ${t.suspendedAt} is null and ${t.suspendReason} is null and ${t.suspendedBy} is null)`,
    ),
    // FEAT-032 §4: 20 by hand, plus FEAT-012's confirmed website hosts.
    check('tenants_allowed_origins_ck', sql`cardinality(${t.allowedOrigins}) <= 50`),
    check(
      'tenants_route_complexity_threshold_ck',
      sql`${t.routeComplexityThreshold} between 0 and 1`,
    ),
    check('tenants_route_min_confidence_ck', sql`${t.routeMinConfidence} between 0 and 1`),
    check('tenants_cost_governor_step_ck', sql`${t.costGovernorStep} between 0 and 3`),
    check(
      'tenants_ai_paused_at_ck',
      sql`(${t.aiPaused} and ${t.aiPausedAt} is not null) or (not ${t.aiPaused} and ${t.aiPausedAt} is null and ${t.aiPausedBy} is null)`,
    ),
    check(
      'tenants_fact_review_months_ck',
      sql`jsonb_typeof(${t.factReviewMonths} -> 'product') = 'number' and (${t.factReviewMonths} -> 'product')::numeric in (1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24) and jsonb_typeof(${t.factReviewMonths} -> 'faq') = 'number' and (${t.factReviewMonths} -> 'faq')::numeric in (1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24) and jsonb_typeof(${t.factReviewMonths} -> 'policy') = 'number' and (${t.factReviewMonths} -> 'policy')::numeric in (1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24) and jsonb_typeof(${t.factReviewMonths} -> 'promotion') = 'number' and (${t.factReviewMonths} -> 'promotion')::numeric in (1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24)`,
    ),
  ],
);

/**
 * Business profile (ONB-03). FEAT-022 needs only the GST flag (KB-15) and FEAT-023 the
 * opening hours (AGT-09); FEAT-009 adds the rest of the profile and its editor.
 */
export const businessProfiles = pgTable(
  'business_profiles',
  {
    tenantId: uuid('tenant_id')
      .primaryKey()
      .references(() => tenants.id),
    gstRegistered: boolean('gst_registered').notNull().default(false),
    /**
     * Weekly opening hours in SGT, `{ mon: [{ open: '08:00', close: '19:00' }], …, sun: [] }`
     * (FEAT-023 §4; `WeeklyHours` in @kaki/tenancy). Null: not set, so no after-hours behaviour.
     */
    hours: jsonb('hours'),
    /** False: closed on SG public holidays (SRS §1.4 "Business hours"). */
    openOnPublicHolidays: boolean('open_on_public_holidays').notNull().default(false),
    /** Optimistic concurrency for the profile screen (FEAT-009 D7). */
    version: integer('version').notNull().default(1),
    /** ACRA UEN, upper case (FEAT-009 D2). */
    uen: text('uen'),
    industry: text('industry'),
    contactEmail: text('contact_email'),
    /** `+65XXXXXXXX` (FEAT-009 D3). */
    contactPhone: text('contact_phone'),
    /** Default languages (ONB-03); stored, not yet read by the agent (FEAT-009 D6). */
    languages: text('languages')
      .array()
      .notNull()
      .default(sql`'{en}'::text[]`),
    /** Template topic IDs the owner marked "Doesn't apply" on Coverage (FEAT-019 D8). */
    coverageSkippedTopics: text('coverage_skipped_topics')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check(
      'business_profiles_coverage_skipped_ck',
      sql`cardinality(${t.coverageSkippedTopics}) <= 100`,
    ),
    check(
      'business_profiles_hours_ck',
      sql`${t.hours} is null or jsonb_typeof(${t.hours}) = 'object'`,
    ),
    check(
      'business_profiles_uen_ck',
      sql`${t.uen} is null or ${t.uen} ~ '^([0-9]{8}[A-Z]|(18|19|20)[0-9]{7}[A-Z]|[TSR][0-9]{2}[A-Z]{2}[0-9]{4}[A-Z])$'`,
    ),
    check(
      'business_profiles_industry_ck',
      sql`${t.industry} is null or ${t.industry} in ('fnb', 'retail', 'beauty_wellness', 'education', 'professional_services', 'home_services', 'other')`,
    ),
    check(
      'business_profiles_phone_ck',
      sql`${t.contactPhone} is null or ${t.contactPhone} ~ '^[+]65[3689][0-9]{7}$'`,
    ),
    check(
      'business_profiles_email_ck',
      sql`${t.contactEmail} is null or (char_length(${t.contactEmail}) <= 254 and ${t.contactEmail} ~ '^[^@[:space:]]+@[^@[:space:]]+$')`,
    ),
    check(
      'business_profiles_languages_ck',
      sql`cardinality(${t.languages}) between 1 and 4 and ${t.languages} <@ '{en,zh,ms,ta}'::text[]`,
    ),
  ],
);

/**
 * The tenant's exceptions to the SG public-holiday calendar and its own closures
 * (ONB-03; FEAT-009 §4, D4): `open` = usual hours on a public holiday, `closed` = closed
 * all day. The calendar itself is code data in @kaki/tenancy (FEAT-023 D3).
 */
export const holidays = pgTable(
  'holidays',
  {
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    day: date('day', { mode: 'string' }).notNull(),
    kind: text('kind', { enum: ['open', 'closed'] }).notNull(),
    label: text('label'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.day] }),
    check('holidays_kind_ck', sql`${t.kind} in ('open', 'closed')`),
    check(
      'holidays_label_ck',
      sql`${t.label} is null or (btrim(${t.label}) <> '' and char_length(${t.label}) <= 60)`,
    ),
  ],
);

/** Assistant tones (AGT-08; FEAT-024 §4). */
export const ASSISTANT_TONES = ['friendly', 'professional'] as const;

/** A tenant text: null (the default) or non-blank and at most `max` characters. */
const tenantText = (column: unknown, max: number) =>
  sql`(${column} is null or (btrim(${column}) <> '' and char_length(${column}) <= ${sql.raw(String(max))}))`;

/**
 * Assistant persona and messages (AGT-08, AGT-11; FEAT-024 §4, D1): one row per tenant,
 * absent until the first save (defaults). Texts are per language, null = the default
 * (D3). The visitor zone reads it only through `visitor_tenant_state()`.
 */
export const assistantSettings = pgTable(
  'assistant_settings',
  {
    tenantId: uuid('tenant_id')
      .primaryKey()
      .references(() => tenants.id),
    version: integer('version').notNull().default(1),
    botName: text('bot_name'),
    tone: text('tone', { enum: ASSISTANT_TONES }).notNull().default('friendly'),
    emoji: boolean('emoji').notNull().default(false),
    greetingEn: text('greeting_en'),
    greetingZh: text('greeting_zh'),
    disclosureNoteEn: text('disclosure_note_en'),
    disclosureNoteZh: text('disclosure_note_zh'),
    afterHoursEn: text('after_hours_en'),
    afterHoursZh: text('after_hours_zh'),
    fallbackEn: text('fallback_en'),
    fallbackZh: text('fallback_zh'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check('assistant_settings_tone_ck', sql`${t.tone} in ('friendly', 'professional')`),
    // D6: no digits, because the verifier blocks every number the model types.
    check(
      'assistant_settings_bot_name_ck',
      sql`${t.botName} is null or (char_length(${t.botName}) between 1 and 30 and ${t.botName} !~ '[0-9]' and btrim(${t.botName}) = ${t.botName})`,
    ),
    check(
      'assistant_settings_texts_ck',
      sql`${tenantText(t.greetingEn, 200)} and ${tenantText(t.greetingZh, 200)} and ${tenantText(t.disclosureNoteEn, 200)} and ${tenantText(t.disclosureNoteZh, 200)} and ${tenantText(t.afterHoursEn, 300)} and ${tenantText(t.afterHoursZh, 300)} and ${tenantText(t.fallbackEn, 300)} and ${tenantText(t.fallbackZh, 300)}`,
    ),
  ],
);

const inList = (values: readonly string[]) => sql.raw(values.map((v) => `'${v}'`).join(', '));

/** System notice kinds on a message (FEAT-023 §4); later kinds extend `messages_notice_ck`. */
export const NOTICE_KINDS = [
  'after_hours',
  'chat_ended',
  'staff_joined',
  'staff_left',
  'escalated',
  'lead_captured',
  'approval_waiting',
  'approval_rejected',
  'approval_expired',
  'consent_withdrawn',
  'text_only',
  'handoff_recap',
  'handoff_moved',
  // FEAT-071: the conversation is over its per-minute message limit (GOV-13).
  'rate_limited',
] as const;
/** Embedding dimensions: Cohere Embed Multilingual v3 (ADR-019). */
export const EMBEDDING_DIMENSIONS = 1024;
/** Turn outcomes that make a visitor question a coverage gap (FEAT-019 D2). */
export const GAP_REASONS = ['unavailable', 'unsure', 'escalated'] as const;
/** Why a conversation is flagged for staff (AGT-13, FEAT-025 §4); the inbox filters on it (FEAT-042). */
export const FLAG_REASONS = ['abuse', 'crisis'] as const;
/** The INB-08 lifecycle states (FEAT-042 D1: `ai` is "AI handling"). */
export const CONVERSATION_STATUSES = [
  'ai',
  'escalated',
  'human',
  'waiting_approval',
  'closed',
] as const;
/** Why a conversation closed (FEAT-042 §4): staff, auto-close, the visitor's End chat, the abuse rule. */
export const CLOSE_REASONS = ['staff', 'inactive', 'visitor', 'abuse'] as const;
/** Triage's task kinds as stored on agent replies (FEAT-042 D4); equals `TaskKind.options` (agent test). */
export const MESSAGE_TASK_KINDS = [
  'answer',
  'capture_lead',
  'request_commitment',
  'escalate',
  'handoff_channel',
  'withdraw_consent',
  'data_request',
  'crisis',
  'abuse',
  'out_of_scope',
  'correct',
] as const;

/** Where a conversation happens (FEAT-036 §4): the widget, or an adapter channel. */
export const CONVERSATION_CHANNELS = ['widget', 'email', 'telegram'] as const;

export const conversations = pgTable(
  'conversations',
  {
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    id: uuid('id').notNull().defaultRandom(),
    channel: text('channel', { enum: CONVERSATION_CHANNELS }).notNull(),
    visitorId: uuid('visitor_id').notNull(),
    status: text('status', { enum: CONVERSATION_STATUSES }).notNull().default('ai'),
    /** Bumped by every lifecycle transition: the compare-and-set token (ADR-013 d1). */
    version: integer('version').notNull().default(0),
    closedAt: timestamp('closed_at', { withTimezone: true }),
    closeReason: text('close_reason', { enum: CLOSE_REASONS }),
    /** When the auto-close scan last queued this conversation (FEAT-042 D3). */
    autoCloseQueuedAt: timestamp('auto_close_queued_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    lastMessageAt: timestamp('last_message_at', { withTimezone: true }).notNull().defaultNow(),
    /** When the conversation was first flagged for staff (AGT-13). */
    flaggedAt: timestamp('flagged_at', { withTimezone: true }),
    /** Why, distinct and in the order flagged. */
    flagReasons: text('flag_reasons', { enum: FLAG_REASONS })
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    /** The visitor messages triage tagged as abuse: counting turns keeps redelivery idempotent. */
    abuseTurns: uuid('abuse_turns')
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    /** The visitor's contact once they left their details (FEAT-049 §4). */
    contactId: uuid('contact_id'),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    foreignKey({
      name: 'conversations_contact_fk',
      columns: [t.tenantId, t.contactId],
      foreignColumns: [contacts.tenantId, contacts.id],
    }),
    index('conversations_contact_idx').on(t.tenantId, t.contactId),
    index('conversations_tenant_last_message_idx').on(t.tenantId, t.lastMessageAt.desc()),
    index('conversations_tenant_created_idx').on(t.tenantId, t.createdAt),
    /** FEAT-065: Home's AI resolution rate counts closed conversations per window. */
    index('conversations_tenant_closed_idx')
      .on(t.tenantId, t.closedAt)
      .where(sql`${t.closedAt} is not null`),
    index('conversations_tenant_flagged_idx')
      .on(t.tenantId, t.flaggedAt.desc())
      .where(sql`${t.flaggedAt} is not null`),
    check(
      'conversations_flag_ck',
      sql`${t.flagReasons} <@ array['abuse', 'crisis']::text[] and (${t.flaggedAt} is null) = (cardinality(${t.flagReasons}) = 0)`,
    ),
    check('conversations_abuse_turns_ck', sql`cardinality(${t.abuseTurns}) <= 20`),
    check('conversations_channel_ck', sql`${t.channel} in (${inList(CONVERSATION_CHANNELS)})`),
    check('conversations_status_ck', sql`${t.status} in (${inList(CONVERSATION_STATUSES)})`),
    check(
      'conversations_close_reason_ck',
      sql`${t.closeReason} is null or ${t.closeReason} in (${inList(CLOSE_REASONS)})`,
    ),
    check(
      'conversations_closed_ck',
      sql`(${t.status} = 'closed') = (${t.closedAt} is not null and ${t.closeReason} is not null)`,
    ),
    /** The cross-tenant auto-close scan (FEAT-042 §4). */
    index('conversations_open_idle_idx')
      .on(t.lastMessageAt)
      .where(sql`${t.status} <> 'closed'`),
    /** The inbox views (FEAT-042 §5.2). */
    index('conversations_tenant_status_last_idx').on(
      t.tenantId,
      t.status,
      t.lastMessageAt.desc(),
      t.id.desc(),
    ),
  ],
);

export const messages = pgTable(
  'messages',
  {
    tenantId: uuid('tenant_id').notNull(),
    id: uuid('id').notNull().defaultRandom(),
    conversationId: uuid('conversation_id').notNull(),
    /** Global, monotonically increasing: the SSE `Last-Event-ID` and resume cursor (ADR-017). */
    seq: bigint('seq', { mode: 'number' }).generatedAlwaysAsIdentity(),
    author: text('author', { enum: ['visitor', 'agent', 'staff', 'system'] }).notNull(),
    body: text('body').notNull(),
    /** Client-generated ID so a retried POST never creates a duplicate message. */
    clientMessageId: text('client_message_id'),
    /** The visitor message an agent reply answers: makes turn processing idempotent. */
    inReplyTo: uuid('in_reply_to'),
    /** The facts the reply's slots rendered (AGT-01). */
    factIds: uuid('fact_ids')
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    /** The AI disclosure, on the first agent or system message of a conversation (AGT-11). */
    disclosure: text('disclosure'),
    /** A system notice shown with the message, server-rendered (AGT-09 after hours, FEAT-023 D6). */
    notice: text('notice'),
    noticeKind: text('notice_kind', { enum: NOTICE_KINDS }),
    /** The team member who wrote a staff message or caused a staff notice (FEAT-043 §4). */
    authorUserId: uuid('author_user_id'),
    /** The visitor-facing name snapshot on staff messages and notices; null → "A team member" (D3). */
    authorName: text('author_name'),
    /** The reply language the agent decided (FEAT-033 D3); null on visitor and staff rows. */
    language: text('language', { enum: ['en', 'zh'] }),
    /**
     * Set on a visitor question the turn couldn't answer (FEAT-019 §4, D2), with the
     * retrieval vector; the gap-grouping job files it under a `coverage_gap` correction.
     */
    gapReason: text('gap_reason', { enum: GAP_REASONS }),
    gapEmbedding: vector('gap_embedding', { dimensions: EMBEDDING_DIMENSIONS }),
    gapCorrectionId: uuid('gap_correction_id'),
    /** Triage's task kinds on an agent reply, distinct in plan order (FEAT-042 D4). */
    taskKinds: text('task_kinds', { enum: MESSAGE_TASK_KINDS })
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    /** A widget card on an agent reply (`MessageCard`, FEAT-049 §3): consent or lead form. */
    card: jsonb('card').$type<Record<string, unknown>>(),
    /** The page a widget visitor sent the message from, path only, masked (FEAT-029 §4). */
    pagePath: text('page_path'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    foreignKey({
      columns: [t.tenantId, t.conversationId],
      foreignColumns: [conversations.tenantId, conversations.id],
    }),
    check(
      'messages_page_path_ck',
      sql`${t.pagePath} is null or (left(${t.pagePath}, 1) = '/' and length(${t.pagePath}) <= 512)`,
    ),
    check(
      'messages_card_ck',
      sql`${t.card} is null or (${t.author} in ('agent', 'system') and ${t.card}->>'kind' in ('consent', 'lead_form', 'quote', 'withdraw', 'handoff', 'moved'))`,
    ),
    index('messages_tenant_conversation_seq_idx').on(t.tenantId, t.conversationId, t.seq),
    uniqueIndex('messages_client_message_id_uq').on(
      t.tenantId,
      t.conversationId,
      t.clientMessageId,
    ),
    uniqueIndex('messages_in_reply_to_uq').on(t.tenantId, t.inReplyTo),
    /** "Past questions that used this fact" (FEAT-018 §5.3). */
    index('messages_fact_ids_gin').using('gin', t.factIds),
    /** Substring search on message text (FEAT-046 §4, D5): tenant first via btree_gin. */
    index('messages_search_trgm_idx').using('gin', t.tenantId, t.body.op('gin_trgm_ops')),
    check(
      'messages_notice_ck',
      sql`(${t.notice} is null) = (${t.noticeKind} is null) and (${t.noticeKind} is null or ${t.noticeKind} in (${inList(NOTICE_KINDS)}))`,
    ),
    check(
      'messages_staff_author_ck',
      sql`${t.authorUserId} is null or ${t.author} in ('staff', 'system')`,
    ),
    check('messages_language_ck', sql`${t.language} in ('en', 'zh')`),
    foreignKey({
      columns: [t.tenantId, t.gapCorrectionId],
      foreignColumns: [corrections.tenantId, corrections.id],
    }),
    /** The gap-grouping job's backlog (FEAT-019 §4). */
    index('messages_gap_backlog_idx')
      .on(t.tenantId, t.createdAt)
      .where(sql`${t.gapReason} is not null and ${t.gapCorrectionId} is null`),
    /** Counts and newest asks per gap item. */
    index('messages_gap_correction_idx')
      .on(t.tenantId, t.gapCorrectionId, t.createdAt.desc())
      .where(sql`${t.gapCorrectionId} is not null`),
    /** Insights range queries: reply times, top questions, gaps (FEAT-066 §4). */
    index('messages_tenant_created_idx').on(t.tenantId, t.createdAt),
    check(
      'messages_gap_ck',
      sql`(${t.gapReason} is null) = (${t.gapEmbedding} is null) and (${t.gapCorrectionId} is null or ${t.gapReason} is not null) and (${t.gapReason} is null or ${t.gapReason} in ('unavailable', 'unsure', 'escalated'))`,
    ),
    check(
      'messages_task_kinds_ck',
      sql`${t.taskKinds} <@ array[${inList(MESSAGE_TASK_KINDS)}]::text[]`,
    ),
  ],
);

/**
 * The one owner of a taken-over conversation (INB-09, ADR-013 d2; FEAT-043 §4). The primary key
 * decides a simultaneous take-over: `insert … on conflict do nothing`. Deleted by every close and
 * by hand-back (`transition`, @kaki/inbox).
 */
export const conversationOwners = pgTable(
  'conversation_owners',
  {
    tenantId: uuid('tenant_id').notNull(),
    conversationId: uuid('conversation_id').notNull(),
    userId: uuid('user_id').notNull(),
    /** The display-name snapshot the visitor sees; null → "A team member" (D3). */
    visitorName: text('visitor_name'),
    since: timestamp('since', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.conversationId] }),
    foreignKey({
      columns: [t.tenantId, t.conversationId],
      foreignColumns: [conversations.tenantId, conversations.id],
    }),
    index('conversation_owners_tenant_user_idx').on(t.tenantId, t.userId),
  ],
);

export const SOURCE_KINDS = ['website', 'file', 'spreadsheet', 'chat'] as const;
export const SOURCE_STATUSES = ['queued', 'processing', 'ready', 'failed'] as const;
/** `map` waits for the owner's column mapping with no job (FEAT-016 D3); `import` applies it. */
export const SOURCE_STAGES = [
  'scan',
  'parse',
  'map',
  'import',
  'crawl',
  'extract',
  'promote',
] as const;
export const SOURCE_FAILURES = [
  'no_pages',
  'site_unreachable',
  'extraction_unavailable',
  'internal',
  // Files (FEAT-015 §3.1): the safety checks (KB-11), then reading (KB-02).
  'upload_missing',
  'too_large',
  'unsupported_type',
  'encrypted',
  'malware',
  'scan_unavailable',
  'unreadable',
  'no_text',
  // Spreadsheets (FEAT-016 §3.1): no table in the file, or no row valid under the mapping.
  'no_rows',
  'no_valid_rows',
  // Chat exports (FEAT-017 §3.1): not an export we can read (UC-11 2a), or no business message.
  'chat_format',
  'business_not_found',
] as const;
/** What a file's bytes are (FEAT-015 §5.3), whatever its name says. */
export const FILE_TYPES = [
  'pdf',
  'docx',
  'pptx',
  'txt',
  'jpeg',
  'png',
  'xlsx',
  'csv',
  'json',
  'zip',
] as const;
/** The types a spreadsheet source may be (FEAT-016 §5.2). */
export const SHEET_TYPES = ['xlsx', 'csv'] as const;
/** The types a chat export may be (FEAT-017 §5.2): WhatsApp text or iOS zip, Telegram JSON. */
export const CHAT_TYPES = ['txt', 'json', 'zip'] as const;
export const PAGE_STATUSES = ['included', 'excluded', 'failed', 'skipped'] as const;
export const PAGE_REASONS = [
  'robots',
  'off_domain_redirect',
  'not_html',
  'duplicate',
  'timeout',
  'http_error',
  'blocked_address',
  'load_error',
  'plan_limit',
  'no_text',
  'page_limit',
  'ocr_limit',
  // Spreadsheet rows (FEAT-016 §5.5): skipped as empty, or rejected with the first rule that fails.
  'empty_row',
  'no_name',
  'no_price',
  'bad_price',
  'not_sgd',
  'bad_stock',
  'too_long',
] as const;

/**
 * Knowledge sources (KB_SOURCE, ADR-018 decision 1): one row per website (FEAT-012),
 * uploaded file (FEAT-015), spreadsheet (FEAT-016) or chat export (FEAT-017).
 * `attempt` keys the idempotent stage jobs; `version` is the dashboard's
 * optimistic-concurrency token.
 */
export const kbSources = pgTable(
  'kb_sources',
  {
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    id: uuid('id').notNull().defaultRandom(),
    kind: text('kind', { enum: SOURCE_KINDS }).notNull(),
    status: text('status', { enum: SOURCE_STATUSES }).notNull().default('queued'),
    stage: text('stage', { enum: SOURCE_STAGES }),
    attempt: integer('attempt').notNull().default(1),
    version: integer('version').notNull().default(1),
    /** The domain for a website, the file's name as uploaded for a file. */
    name: text('name').notNull(),
    // Websites only (`kb_sources_website_ck`).
    url: text('url'),
    domain: text('domain'),
    subdomains: text('subdomains')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    pageLimit: integer('page_limit'),
    failure: text('failure', { enum: SOURCE_FAILURES }),
    pagesFound: integer('pages_found').notNull().default(0),
    pagesIncluded: integer('pages_included').notNull().default(0),
    pagesExcluded: integer('pages_excluded').notNull().default(0),
    pagesFailed: integer('pages_failed').notNull().default(0),
    pagesSkipped: integer('pages_skipped').notNull().default(0),
    pagesExtracted: integer('pages_extracted').notNull().default(0),
    factsCount: integer('facts_count').notNull().default(0),
    /** KB-13: who confirmed they own or may use the domain, and when (also audited). */
    attestedBy: text('attested_by'),
    attestedAt: timestamp('attested_at', { withTimezone: true }),
    /**
     * Files (FEAT-015 §4): the quarantine key it was uploaded to, the `sources` bucket key
     * once it passed the safety checks, its size, the type its bytes showed, and how many
     * of its pages were read by OCR.
     */
    uploadKey: text('upload_key'),
    fileKey: text('file_key'),
    fileSize: integer('file_size'),
    fileType: text('file_type', { enum: FILE_TYPES }),
    ocrPages: integer('ocr_pages').notNull().default(0),
    scannedAt: timestamp('scanned_at', { withTimezone: true }),
    /**
     * Spreadsheets (FEAT-016 §4): the layout the parse found (sheet, header, columns with
     * samples, the suggested mapping), and the owner's confirmed mapping.
     */
    sheet: jsonb('sheet'),
    mapping: jsonb('mapping'),
    /**
     * Chat exports (FEAT-017 §4): the redacted summary the parse wrote (format, days,
     * counts, redactions, when the export was deleted) and the owner's business names.
     */
    chat: jsonb('chat'),
    createdBy: text('created_by').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
    /**
     * Paused by a plan downgrade (DSH-07, FEAT-067 §4, D2): its facts stay but leave
     * `visitor_facts`, and it neither crawls nor retries until the Owner resumes it.
     */
    pausedAt: timestamp('paused_at', { withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    uniqueIndex('kb_sources_domain_uq').on(t.tenantId, t.kind, t.domain),
    uniqueIndex('kb_sources_upload_uq').on(t.tenantId, t.uploadKey),
    check(
      'kb_sources_website_ck',
      sql`${t.kind} <> 'website' or (${t.url} is not null and ${t.domain} is not null and ${t.pageLimit} is not null and ${t.attestedBy} is not null and ${t.attestedAt} is not null)`,
    ),
    check(
      'kb_sources_file_ck',
      sql`${t.kind} not in ('file', 'spreadsheet', 'chat') or (${t.uploadKey} is not null and ${t.fileSize} > 0)`,
    ),
    check(
      'kb_sources_sheet_type_ck',
      sql`${t.fileType} is null or (${t.kind} = 'spreadsheet') = (${t.fileType} in (${inList(SHEET_TYPES)}))`,
    ),
    check('kb_sources_mapping_ck', sql`${t.mapping} is null or ${t.kind} = 'spreadsheet'`),
    check(
      'kb_sources_chat_type_ck',
      sql`${t.kind} <> 'chat' or ${t.fileType} is null or ${t.fileType} in (${inList(CHAT_TYPES)})`,
    ),
    check('kb_sources_chat_ck', sql`${t.chat} is null or ${t.kind} = 'chat'`),
    check(
      'kb_sources_file_type_ck',
      sql`${t.fileType} is null or ${t.fileType} in (${inList(FILE_TYPES)})`,
    ),
    check('kb_sources_kind_ck', sql`${t.kind} in (${inList(SOURCE_KINDS)})`),
    check('kb_sources_status_ck', sql`${t.status} in (${inList(SOURCE_STATUSES)})`),
    check(
      'kb_sources_stage_ck',
      sql`${t.stage} is null or ${t.stage} in (${inList(SOURCE_STAGES)})`,
    ),
    check(
      'kb_sources_failure_ck',
      sql`(${t.status} = 'failed') = (${t.failure} is not null) and (${t.failure} is null or ${t.failure} in (${inList(SOURCE_FAILURES)}))`,
    ),
    check(
      'kb_sources_counts_ck',
      sql`(${t.pageLimit} is null or ${t.pageLimit} > 0) and ${t.attempt} >= 1 and least(${t.pagesFound}, ${t.pagesIncluded}, ${t.pagesExcluded}, ${t.pagesFailed}, ${t.pagesSkipped}, ${t.pagesExtracted}, ${t.factsCount}, ${t.ocrPages}) >= 0`,
    ),
  ],
);

/**
 * A crawl's page list (KB-01) or a file's pages, slides or parts (KB-02, FEAT-015), per
 * attempt, or a spreadsheet's rows (FEAT-016 D1). `content` is masked visible text
 * (ADR-015). A file page's `url` is a locator, `page/3`, `slide/2`, `part/1`, `image/1`, or
 * a row's `row/12` (its row number in the sheet).
 */
export const kbSourcePages = pgTable(
  'kb_source_pages',
  {
    tenantId: uuid('tenant_id').notNull(),
    id: uuid('id').notNull().defaultRandom(),
    sourceId: uuid('source_id').notNull(),
    attempt: integer('attempt').notNull(),
    seq: integer('seq').notNull(),
    url: text('url').notNull(),
    title: text('title'),
    status: text('status', { enum: PAGE_STATUSES }).notNull(),
    reason: text('reason', { enum: PAGE_REASONS }),
    httpStatus: smallint('http_status'),
    content: text('content'),
    /** SHA-256 of `content`, for duplicates now and the re-crawl diff (FEAT-020). */
    contentHash: text('content_hash'),
    /** 0..1 when the page's text came from OCR (FEAT-015 D6); null for a text layer. */
    ocrConfidence: real('ocr_confidence'),
    /** A spreadsheet row's cells, masked (FEAT-016 §4); null for other pages. */
    cells: text('cells').array(),
    extractedAt: timestamp('extracted_at', { withTimezone: true }),
    factsCount: integer('facts_count').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    uniqueIndex('kb_source_pages_url_uq').on(t.tenantId, t.sourceId, t.attempt, t.url),
    index('kb_source_pages_seq_idx').on(t.tenantId, t.sourceId, t.attempt, t.seq),
    foreignKey({
      columns: [t.tenantId, t.sourceId],
      foreignColumns: [kbSources.tenantId, kbSources.id],
    }),
    check('kb_source_pages_status_ck', sql`${t.status} in (${inList(PAGE_STATUSES)})`),
    check(
      'kb_source_pages_reason_ck',
      sql`(${t.status} = 'included') = (${t.reason} is null) and (${t.reason} is null or ${t.reason} in (${inList(PAGE_REASONS)}))`,
    ),
    check(
      'kb_source_pages_ocr_ck',
      sql`${t.ocrConfidence} is null or ${t.ocrConfidence} between 0 and 1`,
    ),
    check('kb_source_pages_cells_ck', sql`${t.cells} is null or cardinality(${t.cells}) <= 50`),
  ],
);

export const FACT_TYPES = ['product', 'faq', 'policy', 'promotion'] as const;
export const FACT_STATUSES = [
  'needs_review',
  'approved',
  'rejected',
  'conflicted',
  'disabled',
] as const;
export const GST_TREATMENTS = ['inclusive', 'exclusive', 'unknown'] as const;

/**
 * Facts (ADR-010): one row per fact with its current version and status. Visitors
 * reach facts only through the `visitor_facts` view (migration 0003).
 */
export const facts = pgTable(
  'facts',
  {
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    id: uuid('id').notNull().defaultRandom(),
    type: text('type', { enum: FACT_TYPES }).notNull(),
    status: text('status', { enum: FACT_STATUSES }).notNull().default('needs_review'),
    /**
     * product: { name, priceCents, currency: 'SGD', unit?, sku?, stock?, stockAsOf? } (the last
     * three from a spreadsheet, FEAT-016 D8); faq: { question, answer };
     * policy: { kind, title, details }; promotion: { title, details, priceCents?, currency? }.
     */
    value: jsonb('value').notNull(),
    gstTreatment: text('gst_treatment', { enum: GST_TREATMENTS }),
    source: text('source').notNull().default('manual'),
    version: integer('version').notNull().default(1),
    /** Validity (FEAT-011 D3): from 00:00 SGT on the start day; until 00:00 SGT after the end day. */
    validFrom: timestamp('valid_from', { withTimezone: true }),
    validUntil: timestamp('valid_until', { withTimezone: true }),
    lastConfirmedAt: timestamp('last_confirmed_at', { withTimezone: true }).notNull().defaultNow(),
    /** Extracted facts (FEAT-012): the source, the extraction confidence and the passage. */
    sourceId: uuid('source_id'),
    confidence: real('confidence'),
    /** `{ url, title, quote, start, end }`: where on the page the fact was found (KB-05). */
    provenance: jsonb('provenance'),
    createdBy: text('created_by'),
    updatedBy: text('updated_by'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    index('facts_tenant_source_idx').on(t.tenantId, t.sourceId),
    foreignKey({
      columns: [t.tenantId, t.sourceId],
      foreignColumns: [kbSources.tenantId, kbSources.id],
    }),
    check(
      'facts_provenance_ck',
      sql`${t.sourceId} is null or (${t.provenance} is not null and ${t.confidence} between 0 and 1)`,
    ),
    index('facts_tenant_status_updated_idx').on(t.tenantId, t.status, t.updatedAt.desc()),
    index('facts_tenant_updated_idx').on(t.tenantId, t.updatedAt.desc(), t.id.desc()),
    check('facts_type_ck', sql`${t.type} in ('product', 'faq', 'policy', 'promotion')`),
    check(
      'facts_status_ck',
      sql`${t.status} in ('needs_review', 'approved', 'rejected', 'conflicted', 'disabled')`,
    ),
    check(
      'facts_gst_ck',
      sql`(${t.gstTreatment} is null or ${t.gstTreatment} in ('inclusive', 'exclusive', 'unknown')) and ((${t.type} = 'product' and ${t.gstTreatment} is not null) or (${t.type} in ('faq', 'policy') and ${t.gstTreatment} is null) or (${t.type} = 'promotion' and (${t.value} ? 'priceCents') = (${t.gstTreatment} is not null)))`,
    ),
    check(
      'facts_validity_ck',
      sql`(${t.type} <> 'promotion' or ${t.validUntil} is not null) and (${t.validFrom} is null or ${t.validUntil} is null or ${t.validFrom} < ${t.validUntil})`,
    ),
  ],
);

/** Immutable fact versions (KB-14). No role may update them. */
export const factVersions = pgTable(
  'fact_versions',
  {
    tenantId: uuid('tenant_id').notNull(),
    factId: uuid('fact_id').notNull(),
    version: integer('version').notNull(),
    status: text('status', { enum: FACT_STATUSES }).notNull(),
    value: jsonb('value').notNull(),
    gstTreatment: text('gst_treatment', { enum: GST_TREATMENTS }),
    validFrom: timestamp('valid_from', { withTimezone: true }),
    validUntil: timestamp('valid_until', { withTimezone: true }),
    changedBy: text('changed_by'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.factId, t.version] }),
    foreignKey({ columns: [t.tenantId, t.factId], foreignColumns: [facts.tenantId, facts.id] }),
  ],
);

/** Searchable chunks (ADR-005). One per fact for now; document chunks arrive with FEAT-012. */
export const kbChunks = pgTable(
  'kb_chunks',
  {
    tenantId: uuid('tenant_id').notNull(),
    id: uuid('id').notNull().defaultRandom(),
    factId: uuid('fact_id').notNull(),
    factVersion: integer('fact_version').notNull(),
    content: text('content').notNull(),
    embedding: vector('embedding', { dimensions: EMBEDDING_DIMENSIONS }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    uniqueIndex('kb_chunks_fact_uq').on(t.tenantId, t.factId),
    foreignKey({ columns: [t.tenantId, t.factId], foreignColumns: [facts.tenantId, facts.id] }),
  ],
);

/**
 * Facts found by extraction, waiting for the source's promote stage (ADR-018 decision 7).
 * Rows live only between extract and promote; promote moves them into `facts` in one
 * transaction, so a failed run leaves no fact behind (KB-12).
 */
export const kbStagedFacts = pgTable(
  'kb_staged_facts',
  {
    tenantId: uuid('tenant_id').notNull(),
    id: uuid('id').notNull().defaultRandom(),
    sourceId: uuid('source_id').notNull(),
    attempt: integer('attempt').notNull(),
    pageId: uuid('page_id').notNull(),
    type: text('type', { enum: FACT_TYPES }).notNull(),
    value: jsonb('value').notNull(),
    gstTreatment: text('gst_treatment', { enum: GST_TREATMENTS }),
    validFrom: timestamp('valid_from', { withTimezone: true }),
    validUntil: timestamp('valid_until', { withTimezone: true }),
    quote: text('quote').notNull(),
    quoteStart: integer('quote_start').notNull(),
    quoteEnd: integer('quote_end').notNull(),
    confidence: real('confidence').notNull(),
    dedupeKey: text('dedupe_key').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    index('kb_staged_facts_source_idx').on(t.tenantId, t.sourceId, t.attempt),
    foreignKey({
      columns: [t.tenantId, t.pageId],
      foreignColumns: [kbSourcePages.tenantId, kbSourcePages.id],
    }),
    check('kb_staged_facts_type_ck', sql`${t.type} in (${inList(FACT_TYPES)})`),
    check(
      'kb_staged_facts_quote_ck',
      sql`${t.confidence} between 0 and 1 and ${t.quoteStart} >= 0 and ${t.quoteEnd} > ${t.quoteStart}`,
    ),
  ],
);

/** Transactional outbox (ADR-012): written in the same transaction as the state change. */
export const outbox = pgTable(
  'outbox',
  {
    tenantId: uuid('tenant_id').notNull(),
    id: uuid('id').notNull().defaultRandom(),
    topic: text('topic', { enum: ['conversation-turns', 'ingest', 'channel-send'] }).notNull(),
    /** FIFO message group (the conversation ID for turns). */
    groupKey: text('group_key').notNull(),
    payload: jsonb('payload').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    dispatchedAt: timestamp('dispatched_at', { withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    index('outbox_pending_idx')
      .on(t.createdAt)
      .where(sql`${t.dispatchedAt} is null`),
  ],
);

const bytea = customType<{ data: Buffer }>({ dataType: () => 'bytea' });

/**
 * The audit log (ADR-014): one hash chain per tenant. Entries hold IDs, codes, numbers
 * and masked values only; personal data an entry needs lives in `audit_pii`. Appends go
 * through `audit_head_lock()` and a trigger that checks `seq` and `prev_hash` and moves
 * the head; no role can update or delete an entry (migration 0005).
 */
export const auditEntries = pgTable(
  'audit_entries',
  {
    tenantId: uuid('tenant_id').notNull(),
    /** Gap-free per tenant, from 1. */
    seq: bigint('seq', { mode: 'number' }).notNull(),
    ts: timestamp('ts', { withTimezone: true, precision: 3 }).notNull(),
    actorType: text('actor_type', {
      enum: ['agent', 'user', 'operator', 'system', 'visitor'],
    }).notNull(),
    actorRef: text('actor_ref'),
    eventType: text('event_type').notNull(),
    /** `type:id`, the primary subject first. */
    subjectRefs: text('subject_refs').array().notNull(),
    payload: jsonb('payload').notNull().default({}),
    piiRef: uuid('pii_ref'),
    piiCommitment: text('pii_commitment'),
    prevHash: text('prev_hash').notNull(),
    hash: text('hash').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.seq] }),
    index('audit_entries_tenant_ts_idx').on(t.tenantId, t.ts),
    index('audit_entries_subject_refs_idx').using('gin', t.subjectRefs),
    check(
      'audit_entries_actor_type_check',
      sql`${t.actorType} in ('agent', 'user', 'operator', 'system', 'visitor')`,
    ),
    check('audit_entries_pii_pair', sql`(${t.piiRef} is null) = (${t.piiCommitment} is null)`),
    check(
      'audit_entries_hash_format',
      sql`${t.hash} ~ '^[0-9a-f]{64}$' and ${t.prevHash} ~ '^[0-9a-f]{64}$' and (${t.piiCommitment} is null or ${t.piiCommitment} ~ '^[0-9a-f]{64}$')`,
    ),
    check('audit_entries_seq_positive', sql`${t.seq} > 0`),
  ],
);

/** Each tenant's chain head (ADR-014 decision 4). Only the audit functions touch it. */
export const auditHeads = pgTable('audit_heads', {
  tenantId: uuid('tenant_id').primaryKey(),
  seq: bigint('seq', { mode: 'number' }).notNull(),
  hash: text('hash').notNull(),
  /** The last `seq` written to the S3 Object Lock anchors. */
  anchoredSeq: bigint('anchored_seq', { mode: 'number' }).notNull().default(0),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Personal data an audit entry needs (ADR-014 decision 2). Deleted with the contact;
 * the entry keeps `pii_ref` and a salted commitment, so the chain still verifies.
 */
export const auditPii = pgTable(
  'audit_pii',
  {
    tenantId: uuid('tenant_id').notNull(),
    id: uuid('id').notNull().defaultRandom(),
    contactId: uuid('contact_id'),
    salt: bytea('salt').notNull(),
    data: jsonb('data').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    index('audit_pii_contact_idx').on(t.tenantId, t.contactId),
    foreignKey({
      name: 'audit_pii_contact_fk',
      columns: [t.tenantId, t.contactId],
      foreignColumns: [contacts.tenantId, contacts.id],
    }).onDelete('cascade'),
  ],
);

// ---- Identity (ADR-020; FEAT-005) ------------------------------------------------------

/**
 * A person who signs in (architecture §5.3 USER). Not tenant data: one user can belong
 * to several tenants through `memberships` (AUTH-04). Only the identity zone can read it.
 */
export const users = pgTable(
  'users',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** Trimmed and lower-cased. */
    email: text('email').notNull().unique(),
    /** Bound on the first Google sign-in; a later one must match (FEAT-005 §5.4). */
    googleSub: text('google_sub').unique(),
    status: text('status', { enum: ['active', 'disabled'] })
      .notNull()
      .default('active'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    lastSignInAt: timestamp('last_sign_in_at', { withTimezone: true }),
    /** The profile name shown to the team and, from FEAT-042, visitors (AUTH-05; FEAT-008 D1). */
    displayName: text('display_name'),
  },
  (t) => [
    check('users_status_ck', sql`${t.status} in ('active', 'disabled')`),
    check(
      'users_display_name_ck',
      sql`${t.displayName} is null or char_length(${t.displayName}) between 1 and 60`,
    ),
  ],
);

export const ROLES = ['owner', 'admin', 'agent'] as const;

/** A user's place in a tenant (MEMBERSHIP). The role is re-read on every request. */
export const memberships = pgTable(
  'memberships',
  {
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    role: text('role', { enum: ROLES }).notNull(),
    status: text('status', { enum: ['active', 'deactivated'] })
      .notNull()
      .default('active'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    /** The Owner's grant to an Agent to decide approvals (D3; FEAT-007). Never on other roles. */
    approvalRights: boolean('approval_rights').notNull().default(false),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.userId] }),
    index('memberships_user_idx').on(t.userId),
    // AUTH-06, FEAT-010 D3: at most one Owner per tenant; ownership_swap() demotes first.
    uniqueIndex('memberships_one_owner_uq')
      .on(t.tenantId)
      .where(sql`role = 'owner'`),
    check('memberships_role_ck', sql`${t.role} in ('owner', 'admin', 'agent')`),
    check('memberships_status_ck', sql`${t.status} in ('active', 'deactivated')`),
    check('memberships_rights_ck', sql`${t.approvalRights} = false or ${t.role} = 'agent'`),
  ],
);

export const TERMS_DOCUMENTS = ['tos', 'aup', 'dpa'] as const;

/** AUTH-08: who accepted which version of which document, and when. Insert-only. */
export const termsAcceptances = pgTable(
  'terms_acceptances',
  {
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    id: uuid('id').notNull().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    document: text('document', { enum: TERMS_DOCUMENTS }).notNull(),
    version: text('version').notNull(),
    acceptedAt: timestamp('accepted_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    index('terms_acceptances_document_idx').on(t.tenantId, t.document, t.acceptedAt.desc()),
    check('terms_acceptances_document_ck', sql`${t.document} in ('tos', 'aup', 'dpa')`),
  ],
);

/**
 * Server-side sessions (ADR-020): the cookie holds a random token, this table its
 * SHA-256. `active_tenant_id` is the user's current workspace, re-checked against
 * `memberships` on every request; it is not ownership, so the table isn't tenant-scoped.
 */
export const sessions = pgTable(
  'sessions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    tokenHash: bytea('token_hash').notNull().unique(),
    activeTenantId: uuid('active_tenant_id').references(() => tenants.id),
    authMethod: text('auth_method', { enum: ['magic_link', 'google'] }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    /** The last fresh authentication, for AUTH-03's 10-minute re-auth window (FEAT-006). */
    reauthAt: timestamp('reauth_at', { withTimezone: true }).notNull().defaultNow(),
    /** The second factor was passed on this session (ADR-020, FEAT-006 §5.2). */
    mfaAt: timestamp('mfa_at', { withTimezone: true }),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    /** The request's User-Agent, cut to 256 characters, for the devices list (FEAT-008 D6). */
    userAgent: text('user_agent'),
  },
  (t) => [
    index('sessions_user_live_idx')
      .on(t.userId)
      .where(sql`${t.revokedAt} is null`),
    check('sessions_auth_method_ck', sql`${t.authMethod} in ('magic_link', 'google')`),
  ],
);

/**
 * Magic links (ADR-020): the token's SHA-256 only. The token itself is
 * HMAC(MAGIC_LINK_SECRET, id), so a retry can re-derive it (FEAT-005 D6).
 */
export const magicLinks = pgTable(
  'magic_links',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    email: text('email').notNull(),
    tokenHash: bytea('token_hash').notNull().unique(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    consumedAt: timestamp('consumed_at', { withTimezone: true }),
    sentAt: timestamp('sent_at', { withTimezone: true }),
    sendAttempts: integer('send_attempts').notNull().default(0),
    nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }).notNull().defaultNow(),
    /** `reauth` links confirm a fresh authentication of one session (FEAT-006 §5.2). */
    purpose: text('purpose', { enum: ['sign_in', 'reauth'] })
      .notNull()
      .default('sign_in'),
    sessionId: uuid('session_id').references(() => sessions.id),
    /** A sign-in link that also joins this invitation on verify (FEAT-007 D4). No FK: tenant-scoped. */
    invitationId: uuid('invitation_id'),
    /** A sign-in link that continues to this approval link's landing on verify (FEAT-056 D1). */
    approvalLink: text('approval_link'),
  },
  (t) => [
    index('magic_links_unsent_idx')
      .on(t.nextAttemptAt)
      .where(sql`${t.sentAt} is null`),
    index('magic_links_created_idx').on(t.createdAt),
    check('magic_links_purpose_ck', sql`${t.purpose} in ('sign_in', 'reauth')`),
    check('magic_links_session_ck', sql`(${t.purpose} = 'reauth') = (${t.sessionId} is not null)`),
    check('magic_links_invitation_ck', sql`${t.purpose} = 'sign_in' or ${t.invitationId} is null`),
    check(
      'magic_links_approval_link_ck',
      sql`(${t.purpose} = 'sign_in' or ${t.approvalLink} is null) and (${t.invitationId} is null or ${t.approvalLink} is null)`,
    ),
  ],
);

/**
 * A pending sign-in email change (AUTH-05; FEAT-008 §4, D2): `users.email` changes only
 * when the link sent to `new_email` is opened. The token is HMAC(MAGIC_LINK_SECRET,
 * `email-change:{id}`); only its SHA-256 is stored. `taken` rows carry no link (D5).
 * One row sends two emails: the link to `new_email` (`sent_at`) and the notice to
 * `old_email` (`notice_sent_at`). Purged 7 days after it ends (D7).
 */
export const emailChanges = pgTable(
  'email_changes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    oldEmail: text('old_email').notNull(),
    newEmail: text('new_email').notNull(),
    tokenHash: bytea('token_hash').notNull().unique(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    confirmedAt: timestamp('confirmed_at', { withTimezone: true }),
    cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
    taken: boolean('taken').notNull().default(false),
    sentAt: timestamp('sent_at', { withTimezone: true }),
    noticeSentAt: timestamp('notice_sent_at', { withTimezone: true }),
    sendAttempts: integer('send_attempts').notNull().default(0),
    nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('email_changes_live_user_uq')
      .on(t.userId)
      .where(sql`${t.confirmedAt} is null and ${t.cancelledAt} is null`),
    index('email_changes_unsent_idx')
      .on(t.nextAttemptAt)
      .where(sql`${t.sentAt} is null or ${t.noticeSentAt} is null`),
  ],
);

export const INVITABLE_ROLES = ['admin', 'agent'] as const;

/**
 * A team invitation (AUTH-04, DSH-03; FEAT-007 §4): single-use, 7 days, bound to `email`.
 * The token is HMAC(MAGIC_LINK_SECRET, `invite:{id}`); only its SHA-256 is stored. A resend
 * revokes the row and inserts a new one. Purged 30 days after it ends (D9).
 */
export const invitations = pgTable(
  'invitations',
  {
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    id: uuid('id').notNull().defaultRandom().unique(),
    /** Trimmed and lower-cased. */
    email: text('email').notNull(),
    role: text('role', { enum: INVITABLE_ROLES }).notNull(),
    invitedBy: uuid('invited_by')
      .notNull()
      .references(() => users.id),
    tokenHash: bytea('token_hash').notNull().unique(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    acceptedAt: timestamp('accepted_at', { withTimezone: true }),
    acceptedBy: uuid('accepted_by').references(() => users.id),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    sentAt: timestamp('sent_at', { withTimezone: true }),
    sendAttempts: integer('send_attempts').notNull().default(0),
    nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    uniqueIndex('invitations_live_email_uq')
      .on(t.tenantId, t.email)
      .where(sql`${t.acceptedAt} is null and ${t.revokedAt} is null`),
    index('invitations_unsent_idx')
      .on(t.nextAttemptAt)
      .where(sql`${t.sentAt} is null`),
    check('invitations_role_ck', sql`${t.role} in ('admin', 'agent')`),
    check('invitations_accepted_ck', sql`(${t.acceptedAt} is null) = (${t.acceptedBy} is null)`),
  ],
);

/**
 * A user's second factor (AUTH-03, FEAT-006 §4): a TOTP secret sealed with AES-GCM
 * (AAD `mfa:{id}`). A person's table like `users`: no tenant_id, identity zone only.
 * At most one confirmed and one unconfirmed factor per user.
 */
export const mfaFactors = pgTable(
  'mfa_factors',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    kind: text('kind', { enum: ['totp'] })
      .notNull()
      .default('totp'),
    secretCiphertext: bytea('secret_ciphertext').notNull(),
    keyRef: text('key_ref').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    confirmedAt: timestamp('confirmed_at', { withTimezone: true }),
    /** The last accepted TOTP step: a code at or before it is a replay. */
    lastUsedStep: bigint('last_used_step', { mode: 'number' }),
    failedAttempts: integer('failed_attempts').notNull().default(0),
    lockedUntil: timestamp('locked_until', { withTimezone: true }),
  },
  (t) => [
    uniqueIndex('mfa_factors_confirmed_uq')
      .on(t.userId)
      .where(sql`${t.confirmedAt} is not null`),
    uniqueIndex('mfa_factors_pending_uq')
      .on(t.userId)
      .where(sql`${t.confirmedAt} is null`),
    check('mfa_factors_kind_ck', sql`${t.kind} in ('totp')`),
  ],
);

/** Single-use recovery codes (AUTH-03): SHA-256 of the normalised code only (FEAT-006 D5). */
export const recoveryCodes = pgTable(
  'recovery_codes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    codeHash: bytea('code_hash').notNull().unique(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    usedAt: timestamp('used_at', { withTimezone: true }),
  },
  (t) => [
    index('recovery_codes_unused_idx')
      .on(t.userId)
      .where(sql`${t.usedAt} is null`),
  ],
);

export const USAGE_PURPOSES = [
  'triage',
  'reply',
  'extract',
  'summarise',
  'judge',
  'embed',
] as const;

/**
 * The usage ledger (ADR-021, FEAT-004): one row per model or embedding call, IDs and
 * counts only. Feeds the cost governor (ADR-007 decision 3), and later DSH-08 and the
 * operator console. Writers insert; nobody updates or deletes.
 */
export const usageEvents = pgTable(
  'usage_events',
  {
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    id: uuid('id').notNull().defaultRandom(),
    conversationId: uuid('conversation_id'),
    /** The visitor message the turn answers. */
    turnId: uuid('turn_id'),
    /** A coaching turn's session (FEAT-027 §5.3): metered, never counted per conversation. */
    coachingSessionId: uuid('coaching_session_id'),
    purpose: text('purpose', { enum: USAGE_PURPOSES }).notNull(),
    model: text('model').notNull(),
    provider: text('provider').notNull(),
    providerModelId: text('provider_model_id').notNull(),
    inputTokens: integer('input_tokens').notNull().default(0),
    outputTokens: integer('output_tokens').notNull().default(0),
    cacheReadInputTokens: integer('cache_read_input_tokens').notNull().default(0),
    cacheWriteInputTokens: integer('cache_write_input_tokens').notNull().default(0),
    /** USD at the registry price when written (FEAT-004 D5). */
    costUsd: numeric('cost_usd', { precision: 14, scale: 10, mode: 'number' }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    index('usage_events_tenant_created_idx').on(t.tenantId, t.createdAt),
    check(
      'usage_events_counts_ck',
      sql`${t.inputTokens} >= 0 and ${t.outputTokens} >= 0 and ${t.cacheReadInputTokens} >= 0 and ${t.cacheWriteInputTokens} >= 0 and ${t.costUsd} >= 0`,
    ),
    check(
      'usage_events_purpose_ck',
      sql`${t.purpose} in ('triage', 'reply', 'extract', 'summarise', 'judge', 'embed')`,
    ),
    check(
      'usage_events_owner_ck',
      sql`${t.conversationId} is null or ${t.coachingSessionId} is null`,
    ),
  ],
);

export const CORRECTION_SOURCES = [
  'thumbs_down',
  'staff_reply',
  'staff_edit',
  'coaching',
  'oversight',
  'stale',
  'coverage_gap',
] as const;
export const CORRECTION_STATUSES = [
  'open',
  'accepted',
  'edited_and_accepted',
  'dismissed',
] as const;

/**
 * The corrections queue (ADR-010 decision 4). Proposals never edit facts; confirming one
 * does, through the KB's write path. FEAT-027 writes `coaching` rows; FEAT-018 adds the
 * other producers, the queue screen and replay.
 */
export const corrections = pgTable(
  'corrections',
  {
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    id: uuid('id').notNull().defaultRandom(),
    sourceType: text('source_type', { enum: CORRECTION_SOURCES }).notNull(),
    proposedBy: text('proposed_by', { enum: ['system', 'coaching', 'staff'] }).notNull(),
    conversationRef: uuid('conversation_ref'),
    coachingSessionId: uuid('coaching_session_id'),
    coachingMessageId: uuid('coaching_message_id'),
    factRefs: uuid('fact_refs')
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    proposedChange: jsonb('proposed_change').notNull(),
    /** What was accepted when the owner edited the fix (FEAT-018 D7); the proposal stays as proposed. */
    acceptedChange: jsonb('accepted_change'),
    status: text('status', { enum: CORRECTION_STATUSES }).notNull().default('open'),
    createdBy: uuid('created_by'),
    decidedBy: uuid('decided_by'),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    index('corrections_tenant_status_created_idx').on(t.tenantId, t.status, t.createdAt.desc()),
    index('corrections_tenant_status_decided_idx').on(t.tenantId, t.status, t.decidedAt.desc()),
    /** One open stale item per fact (ADR-010 "de-duplicated by fact"). */
    uniqueIndex('corrections_open_stale_uq')
      .on(t.tenantId, sql`(${t.factRefs}[1])`)
      .where(sql`${t.sourceType} = 'stale' and ${t.status} = 'open'`),
    /** One item per suggested reply (FEAT-045 §4): a retried send adds nothing. */
    uniqueIndex('corrections_reply_edit_uq')
      .on(t.tenantId, sql`(${t.proposedChange}->>'suggestionId')`)
      .where(sql`${t.proposedChange}->>'kind' = 'reply_edit'`),
    check(
      'corrections_accepted_change_ck',
      sql`(${t.status} = 'edited_and_accepted') = (${t.acceptedChange} is not null)`,
    ),
    check(
      'corrections_source_ck',
      sql`${t.sourceType} in ('thumbs_down', 'staff_reply', 'staff_edit', 'coaching', 'oversight', 'stale', 'coverage_gap')`,
    ),
    check('corrections_proposed_by_ck', sql`${t.proposedBy} in ('system', 'coaching', 'staff')`),
    check(
      'corrections_status_ck',
      sql`${t.status} in ('open', 'accepted', 'edited_and_accepted', 'dismissed')`,
    ),
    check('corrections_decided_ck', sql`(${t.status} = 'open') = (${t.decidedAt} is null)`),
    check(
      'corrections_coaching_ck',
      sql`${t.sourceType} <> 'coaching' or ${t.coachingSessionId} is not null`,
    ),
  ],
);

export const COACHING_ORIGINS = ['coach', 'setup', 'panel', 'replay', 'correction'] as const;
export const COACHING_MESSAGE_KINDS = [
  'question',
  'answer',
  'proposal',
  'after',
  'replay',
] as const;

/**
 * Coaching (AGT-17, ONB-05; FEAT-027 §4): the owner's playground chat with the assistant.
 * Shared by the tenant's Owner and Admins (D8). Dashboard trust zone only, never the
 * visitor role (ADR-009).
 */
export const coachingSessions = pgTable(
  'coaching_sessions',
  {
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    id: uuid('id').notNull().defaultRandom(),
    createdBy: uuid('created_by').notNull(),
    origin: text('origin', { enum: COACHING_ORIGINS }).notNull(),
    /** The first question, cut to 80 characters. */
    title: text('title'),
    /** A replay's conversation (FEAT-028 §4): replays go with their conversation (ADR-015). */
    replayConversationId: uuid('replay_conversation_id'),
    /** A replay's include-unreviewed choice, made once (FEAT-028 D6). */
    includeUnreviewed: boolean('include_unreviewed').notNull().default(false),
    /** A correction replay's correction (FEAT-018 §4): one replay per accepted correction. */
    correctionId: uuid('correction_id'),
    /** The visitor messages a correction replay re-answers, chosen at acceptance, newest first (D4). */
    replayQuestionIds: uuid('replay_question_ids')
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    /** All past questions that used the corrected facts, of which at most 20 replay. */
    replayMatched: integer('replay_matched'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    index('coaching_sessions_tenant_updated_idx').on(t.tenantId, t.updatedAt.desc(), t.id.desc()),
    index('coaching_sessions_tenant_replay_idx').on(
      t.tenantId,
      t.replayConversationId,
      t.createdAt.desc(),
    ),
    foreignKey({
      columns: [t.tenantId, t.replayConversationId],
      foreignColumns: [conversations.tenantId, conversations.id],
    }).onDelete('cascade'),
    foreignKey({
      columns: [t.tenantId, t.correctionId],
      foreignColumns: [corrections.tenantId, corrections.id],
    }),
    uniqueIndex('coaching_sessions_correction_uq').on(t.tenantId, t.correctionId),
    check(
      'coaching_sessions_origin_ck',
      sql`${t.origin} in ('coach', 'setup', 'panel', 'replay', 'correction')`,
    ),
    check(
      'coaching_sessions_correction_ck',
      sql`(${t.origin} = 'correction') = (${t.correctionId} is not null)`,
    ),
    check(
      'coaching_sessions_replay_ck',
      sql`(${t.origin} = 'replay') = (${t.replayConversationId} is not null)`,
    ),
  ],
);

/** A coaching session's content, masked at the edge (D9). */
export const coachingMessages = pgTable(
  'coaching_messages',
  {
    tenantId: uuid('tenant_id').notNull(),
    id: uuid('id').notNull().defaultRandom(),
    sessionId: uuid('session_id').notNull(),
    seq: integer('seq').notNull(),
    author: text('author', { enum: ['owner', 'agent'] }).notNull(),
    kind: text('kind', { enum: COACHING_MESSAGE_KINDS }).notNull(),
    body: text('body').notNull(),
    includeUnreviewed: boolean('include_unreviewed').notNull().default(false),
    outcome: text('outcome'),
    factIds: uuid('fact_ids')
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    /** The answer's explainer, built in code (D3). */
    explainer: jsonb('explainer'),
    correctionId: uuid('correction_id'),
    /** A replayed answer's original visitor message (FEAT-028 §4); no FK, it goes with its conversation. */
    replayOf: uuid('replay_of'),
    /** The replayed question's conversation: each answer goes with it (FEAT-018 D9, ADR-015). */
    replayConversationId: uuid('replay_conversation_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    foreignKey({
      columns: [t.tenantId, t.sessionId],
      foreignColumns: [coachingSessions.tenantId, coachingSessions.id],
    }).onDelete('cascade'),
    foreignKey({
      columns: [t.tenantId, t.replayConversationId],
      foreignColumns: [conversations.tenantId, conversations.id],
    }).onDelete('cascade'),
    uniqueIndex('coaching_messages_session_seq_uq').on(t.tenantId, t.sessionId, t.seq),
    uniqueIndex('coaching_messages_session_replay_uq').on(t.tenantId, t.sessionId, t.replayOf),
    check('coaching_messages_author_ck', sql`${t.author} in ('owner', 'agent')`),
    check(
      'coaching_messages_kind_ck',
      sql`${t.kind} in ('question', 'answer', 'proposal', 'after', 'replay')`,
    ),
    check('coaching_messages_replay_ck', sql`(${t.kind} = 'replay') = (${t.replayOf} is not null)`),
    check(
      'coaching_messages_replay_conversation_ck',
      sql`(${t.kind} = 'replay') = (${t.replayConversationId} is not null)`,
    ),
  ],
);

export const WIDGET_POSITIONS = ['right', 'left'] as const;
export const WIDGET_DETECT_STATUSES = ['none', 'queued', 'running', 'done', 'failed'] as const;
export const WIDGET_DETECT_FAILURES = ['unreachable', 'blocked', 'timeout', 'no_page'] as const;
export const WIDGET_LOGO_TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const;

/**
 * Website widget settings (ONB-07, CHN-14, CHN-02; FEAT-032 §4): one row per tenant, made
 * with the tenant. The channels module owns it. The visitor zone reads the look and writes
 * only the install check; the ingest zone writes only the detection result.
 */
export const widgetSettings = pgTable(
  'widget_settings',
  {
    tenantId: uuid('tenant_id')
      .primaryKey()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    position: text('position', { enum: WIDGET_POSITIONS }).notNull().default('right'),
    themeOverrides: jsonb('theme_overrides')
      .$type<Record<string, unknown>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    detectedTheme: jsonb('detected_theme').$type<Record<string, unknown>>(),
    detectStatus: text('detect_status', { enum: WIDGET_DETECT_STATUSES }).notNull().default('none'),
    detectFailure: text('detect_failure', { enum: WIDGET_DETECT_FAILURES }),
    detectRequestedAt: timestamp('detect_requested_at', { withTimezone: true }),
    logo: bytea('logo'),
    logoType: text('logo_type', { enum: WIDGET_LOGO_TYPES }),
    logoVersion: integer('logo_version').notNull().default(0),
    installSeenAt: timestamp('install_seen_at', { withTimezone: true }),
    installSeenOrigin: text('install_seen_origin'),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }),
    rejectedOrigin: text('rejected_origin'),
    rejectedAt: timestamp('rejected_at', { withTimezone: true }),
    /** Tracking mode (FEAT-029 §4, D8): off = not enabled; consent = enabled + consent mode. */
    trackingEnabled: boolean('tracking_enabled').notNull().default(true),
    trackingConsentMode: boolean('tracking_consent_mode').notNull().default(false),
    trackingUpdatedAt: timestamp('tracking_updated_at', { withTimezone: true }),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check('widget_settings_position_ck', sql`${t.position} in ('right', 'left')`),
    check('widget_settings_overrides_ck', sql`jsonb_typeof(${t.themeOverrides}) = 'object'`),
    check(
      'widget_settings_detected_ck',
      sql`${t.detectedTheme} is null or jsonb_typeof(${t.detectedTheme}) = 'object'`,
    ),
    check(
      'widget_settings_detect_ck',
      sql`${t.detectStatus} in ('none', 'queued', 'running', 'done', 'failed') and (${t.detectFailure} is null or (${t.detectStatus} = 'failed' and ${t.detectFailure} in ('unreachable', 'blocked', 'timeout', 'no_page')))`,
    ),
    check(
      'widget_settings_logo_ck',
      sql`(${t.logo} is null) = (${t.logoType} is null) and (${t.logoType} is null or ${t.logoType} in ('image/png', 'image/jpeg', 'image/webp')) and (${t.logo} is null or octet_length(${t.logo}) <= 102400)`,
    ),
  ],
);

export const WORDING_KINDS = ['privacy_notice', 'purpose_statement', 'marketing_consent'] as const;

/**
 * Privacy notice and purpose-statement wordings (GOV-14, LED-02; FEAT-058 §4, D3). Append-only:
 * a consent record will name a row by id, so `app_dashboard` may insert but never update or
 * delete. `content` is shaped by `@kaki/governance` (`NoticeContent`, `PurposeContent`).
 */
export const wordingVersions = pgTable(
  'wording_versions',
  {
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    id: uuid('id').notNull().defaultRandom(),
    kind: text('kind', { enum: WORDING_KINDS }).notNull(),
    seq: integer('seq').notNull(),
    content: jsonb('content').$type<Record<string, unknown>>().notNull(),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    uniqueIndex('wording_versions_kind_seq_uq').on(t.tenantId, t.kind, t.seq),
    check('wording_versions_kind_ck', sql`${t.kind} in (${inList(WORDING_KINDS)})`),
    check('wording_versions_seq_ck', sql`${t.seq} >= 1`),
    check('wording_versions_content_ck', sql`jsonb_typeof(${t.content}) = 'object'`),
  ],
);

/**
 * The tenant's current privacy wordings (FEAT-058 §4): one row per tenant, absent until the
 * first save, with an optimistic `version` like assistant settings. The composite FKs keep a
 * pointer inside the tenant (ADR-005).
 */
export const privacySettings = pgTable(
  'privacy_settings',
  {
    tenantId: uuid('tenant_id')
      .primaryKey()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    version: integer('version').notNull().default(1),
    noticeWordingId: uuid('notice_wording_id'),
    purposeWordingId: uuid('purpose_wording_id'),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'privacy_settings_notice_fk',
      columns: [t.tenantId, t.noticeWordingId],
      foreignColumns: [wordingVersions.tenantId, wordingVersions.id],
    }),
    foreignKey({
      name: 'privacy_settings_purpose_fk',
      columns: [t.tenantId, t.purposeWordingId],
      foreignColumns: [wordingVersions.tenantId, wordingVersions.id],
    }),
  ],
);

export const CHANNEL_KINDS = [
  'widget',
  'email',
  'telegram',
  'messenger',
  'instagram',
  'whatsapp',
] as const;
export const CHANNEL_STATES = ['live', 'offline'] as const;
export const CHANNEL_OFFLINE_MODES = ['hidden', 'message'] as const;
export const CHANNEL_HEALTH = ['ok', 'degraded', 'unknown'] as const;
export const CHANNEL_HEALTH_REASONS = [
  'credential_revoked',
  'credential_invalid',
  'unreachable',
  'send_rejected',
] as const;

/**
 * One connection per channel kind per tenant (CHN-01, ONB-10, CHN-12; FEAT-034 §4, D1). A
 * trigger on `tenants` creates the widget row offline and hidden. The credential columns are
 * sealed (`@kaki/channels` `SecretSealer`) and not granted to the dashboard zone.
 */
export const channelConnections = pgTable(
  'channel_connections',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    kind: text('kind', { enum: CHANNEL_KINDS }).notNull(),
    state: text('state', { enum: CHANNEL_STATES }).notNull().default('offline'),
    stateChangedAt: timestamp('state_changed_at', { withTimezone: true }),
    stateChangedBy: uuid('state_changed_by'),
    offlineMode: text('offline_mode', { enum: CHANNEL_OFFLINE_MODES }).notNull().default('hidden'),
    offlineMessageEn: text('offline_message_en'),
    offlineMessageZh: text('offline_message_zh'),
    health: text('health', { enum: CHANNEL_HEALTH }).notNull().default('unknown'),
    healthReason: text('health_reason', { enum: CHANNEL_HEALTH_REASONS }),
    healthFailures: integer('health_failures').notNull().default(0),
    healthCheckedAt: timestamp('health_checked_at', { withTimezone: true }),
    degradedSince: timestamp('degraded_since', { withTimezone: true }),
    credentialCiphertext: bytea('credential_ciphertext'),
    credentialKeyRef: text('credential_key_ref'),
    /** AI replies per conversation per 24 h (CHN-10; FEAT-036 §4); null = no cap. */
    aiReplyCap: smallint('ai_reply_cap'),
    /** Taken offline by a plan downgrade (DSH-07, FEAT-067 §4, D1); setup is kept. */
    planPausedAt: timestamp('plan_paused_at', { withTimezone: true }),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('channel_connections_kind_uq').on(t.tenantId, t.kind),
    uniqueIndex('channel_connections_tenant_id_uq').on(t.tenantId, t.id),
    check(
      'channel_connections_kind_ck',
      sql`${t.kind} in ('widget', 'email', 'telegram', 'messenger', 'instagram', 'whatsapp')`,
    ),
    check('channel_connections_state_ck', sql`${t.state} in ('live', 'offline')`),
    check(
      'channel_connections_offline_mode_ck',
      sql`${t.offlineMode} in ('hidden', 'message') and (${t.kind} in ('widget', 'email', 'telegram') or ${t.offlineMode} = 'message')`,
    ),
    check(
      'channel_connections_offline_message_ck',
      sql`(${t.offlineMessageEn} is null or char_length(${t.offlineMessageEn}) between 1 and 300) and (${t.offlineMessageZh} is null or char_length(${t.offlineMessageZh}) between 1 and 300)`,
    ),
    check(
      'channel_connections_health_ck',
      sql`${t.health} in ('ok', 'degraded', 'unknown') and (${t.healthReason} is null or ${t.healthReason} in ('credential_revoked', 'credential_invalid', 'unreachable', 'send_rejected')) and ${t.healthFailures} >= 0`,
    ),
    check(
      'channel_connections_reply_cap_ck',
      sql`${t.aiReplyCap} is null or ${t.aiReplyCap} between 1 and 50`,
    ),
    check(
      'channel_connections_credential_ck',
      sql`(${t.credentialCiphertext} is null) = (${t.credentialKeyRef} is null)`,
    ),
    check(
      'channel_connections_plan_paused_ck',
      sql`${t.planPausedAt} is null or (${t.state} = 'offline' and ${t.kind} <> 'widget')`,
    ),
  ],
);

export const COMMITMENT_KEYS = [
  'delivery_guarantee',
  'refund',
  'legal_advice',
  'medical_advice',
] as const;

/**
 * Boundary rules (APR-01; FEAT-054 §4, D1). Immutable versions: each save inserts the next
 * `version`, the highest is in force and no row means the safe defaults. The primary key is the
 * concurrency check. `app_dashboard` may insert but never update or delete; the visitor role
 * only reads. `created_by` has no FK into the identity zone (as the audit's actor IDs).
 */
export const boundaryRules = pgTable(
  'boundary_rules',
  {
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    version: integer('version').notNull(),
    allowedTopics: text('allowed_topics')
      .array()
      .notNull()
      .default(sql`'{}'`),
    blockedTopics: text('blocked_topics')
      .array()
      .notNull()
      .default(sql`'{}'`),
    maxDiscountPct: smallint('max_discount_pct').notNull().default(0),
    quotesNeedApproval: boolean('quotes_need_approval').notNull().default(true),
    forbiddenCommitments: text('forbidden_commitments')
      .array()
      .notNull()
      .default(sql`'{delivery_guarantee,refund,legal_advice,medical_advice}'`),
    customCommitments: text('custom_commitments')
      .array()
      .notNull()
      .default(sql`'{}'`),
    /** Business minutes an approval may wait before it escalates (APR-04; FEAT-055 §4). */
    approvalSlaMinutes: smallint('approval_sla_minutes').notNull().default(120),
    createdBy: uuid('created_by').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.version] }),
    check('boundary_rules_version_ck', sql`${t.version} > 0`),
    check('boundary_rules_discount_ck', sql`${t.maxDiscountPct} between 0 and 100`),
    check(
      'boundary_rules_commitments_ck',
      sql`${t.forbiddenCommitments} <@ array['delivery_guarantee','refund','legal_advice','medical_advice']::text[] and ${t.forbiddenCommitments} @> array['legal_advice','medical_advice']::text[]`,
    ),
    check('boundary_rules_sla_ck', sql`${t.approvalSlaMinutes} between 15 and 2880`),
    check(
      'boundary_rules_sizes_ck',
      sql`cardinality(${t.allowedTopics}) <= 25 and cardinality(${t.blockedTopics}) <= 25 and cardinality(${t.customCommitments}) <= 10`,
    ),
  ],
);

/**
 * Wizard progress and the first go-live, one row per tenant (ONB-02, ONB-08, ONB-09; FEAT-035 §4).
 * No row means never started: step `profile`, nothing done, never live. `steps` maps a step to
 * `done` or `skipped` (D6, last write wins). `first_live_at` set means the go-live gate no longer
 * applies (D4). `first_live_by` has no FK into the identity zone (as the audit's actor IDs).
 * `app_dashboard` may select, insert and update; nobody deletes.
 */
export const onboardingProgress = pgTable(
  'onboarding_progress',
  {
    tenantId: uuid('tenant_id')
      .primaryKey()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    currentStep: text('current_step').notNull().default('profile'),
    steps: jsonb('steps')
      .$type<Record<string, 'done' | 'skipped'>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    firstLiveAt: timestamp('first_live_at', { withTimezone: true }),
    firstLiveBy: uuid('first_live_by'),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check(
      'onboarding_progress_step_ck',
      sql`${t.currentStep} in ('profile', 'sources', 'review', 'rules', 'test', 'website', 'go_live')`,
    ),
    check('onboarding_progress_steps_ck', sql`jsonb_typeof(${t.steps}) = 'object'`),
  ],
);

export const ALERT_EVENTS = [
  'escalation',
  'approval_pending',
  'hot_lead',
  'consent_withdrawn',
  'channel_degraded',
] as const;
/** Where an alert goes (FEAT-037 D8): one `notifications` row per recipient per channel. */
export const NOTIFICATION_CHANNELS = ['email', 'telegram'] as const;
/**
 * `escalation_reminder` is muted with `escalation` (FEAT-044 D6) and `approval_undeliverable`
 * with `approval_pending` (FEAT-055 §4), so neither is an alert event.
 */
export const NOTIFICATION_KINDS = [
  ...ALERT_EVENTS,
  'escalation_reminder',
  'approval_undeliverable',
  'test',
  // FEAT-061 D8: a legal deadline, never muted, so not an alert event.
  'dsr_due_soon',
  // FEAT-062 §5.6: the requester asked for it, never muted, so not an alert event.
  'export_ready',
  'export_failed',
  // FEAT-010 D10: ownership and deletion, never muted, so not alert events.
  'ownership_transfer_requested',
  'ownership_transfer_answered',
  'tenant_deletion_scheduled',
  'tenant_deletion_reminder',
  // FEAT-067 D8: plan usage and downgrades, Owner only, never muted.
  'plan_usage',
  'plan_downgrade_scheduled',
  'plan_downgrade_applied',
] as const;
export const NOTIFICATION_STATUSES = [
  'pending',
  'held',
  'sent',
  'skipped',
  'cancelled',
  'failed',
] as const;
export const NOTIFICATION_SUBJECTS = [
  'conversation',
  'approval',
  'lead',
  'user',
  'channel',
  'data_request',
  'export',
  'ownership_transfer',
  'tenant',
  'plan',
] as const;

/**
 * A member's alert preferences in one business (DSH-09; FEAT-052 §4, D4). Stores opt-outs:
 * `email_muted` lists the events turned off for email, so an event added later is on. No row
 * means the defaults (every event on, quiet hours 22:00–08:00 Singapore time). Quiet-hour
 * bounds are minutes after midnight SGT; the window may wrap midnight.
 */
export const notificationPrefs = pgTable(
  'notification_prefs',
  {
    tenantId: uuid('tenant_id').notNull(),
    userId: uuid('user_id').notNull(),
    emailMuted: text('email_muted')
      .array()
      .notNull()
      .default(sql`'{}'`),
    /** Events turned off for Telegram (FEAT-037 §4). */
    telegramMuted: text('telegram_muted')
      .array()
      .notNull()
      .default(sql`'{}'`),
    quietEnabled: boolean('quiet_enabled').notNull().default(true),
    quietStart: smallint('quiet_start').notNull().default(1320),
    quietEnd: smallint('quiet_end').notNull().default(480),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.userId] }),
    foreignKey({
      columns: [t.tenantId, t.userId],
      foreignColumns: [memberships.tenantId, memberships.userId],
    }).onDelete('cascade'),
    check(
      'notification_prefs_muted_ck',
      sql`${t.emailMuted} <@ array['escalation','approval_pending','hot_lead','consent_withdrawn','channel_degraded']::text[] and ${t.telegramMuted} <@ array['escalation','approval_pending','hot_lead','consent_withdrawn','channel_degraded']::text[]`,
    ),
    check(
      'notification_prefs_quiet_ck',
      sql`${t.quietStart} between 0 and 1439 and ${t.quietEnd} between 0 and 1439 and ${t.quietStart} <> ${t.quietEnd}`,
    ),
  ],
);

/**
 * One alert to one member (LED-04; FEAT-052 §4, D2): the durable timer the scheduler polls.
 * Written by a producer's `notify` in its own transaction; preferences and quiet hours apply at
 * send time (D3). IDs and codes only, never visitor data (D12). Purged 30 days after it ends.
 */
export const notifications = pgTable(
  'notifications',
  {
    tenantId: uuid('tenant_id').notNull(),
    id: uuid('id').notNull().defaultRandom(),
    userId: uuid('user_id').notNull(),
    kind: text('kind', { enum: NOTIFICATION_KINDS }).notNull(),
    urgent: boolean('urgent').notNull().default(false),
    subjectType: text('subject_type', { enum: NOTIFICATION_SUBJECTS }).notNull(),
    subjectId: uuid('subject_id').notNull(),
    dedupeKey: text('dedupe_key').notNull(),
    channel: text('channel', { enum: NOTIFICATION_CHANNELS }).notNull().default('email'),
    status: text('status', { enum: NOTIFICATION_STATUSES }).notNull().default('pending'),
    skipReason: text('skip_reason', { enum: ['muted', 'inactive', 'no_channel'] }),
    /** Sent inside a digest. */
    digest: boolean('digest').notNull().default(false),
    attempts: integer('attempts').notNull().default(0),
    nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }).notNull().defaultNow(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    heldAt: timestamp('held_at', { withTimezone: true }),
    sentAt: timestamp('sent_at', { withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    uniqueIndex('notifications_dedupe_uq').on(t.tenantId, t.userId, t.channel, t.dedupeKey),
    index('notifications_due_idx')
      .on(t.nextAttemptAt)
      .where(sql`${t.status} in ('pending', 'held')`),
    foreignKey({
      columns: [t.tenantId, t.userId],
      foreignColumns: [memberships.tenantId, memberships.userId],
    }).onDelete('cascade'),
    check('notifications_kind_ck', sql`${t.kind} in (${inList(NOTIFICATION_KINDS)})`),
    check('notifications_subject_ck', sql`${t.subjectType} in (${inList(NOTIFICATION_SUBJECTS)})`),
    check('notifications_channel_ck', sql`${t.channel} in ('email', 'telegram')`),
    check(
      'notifications_status_ck',
      sql`${t.status} in ('pending', 'held', 'sent', 'skipped', 'cancelled', 'failed')`,
    ),
    check(
      'notifications_skip_ck',
      sql`(${t.skipReason} is null or ${t.skipReason} in ('muted', 'inactive', 'no_channel')) and (${t.skipReason} is not null) = (${t.status} = 'skipped')`,
    ),
  ],
);

export const ESCALATION_SOURCES = [
  'visitor_button',
  'visitor_asked',
  'unverified',
  'approval_sla',
  'data_request',
  'reply_cap',
  'delivery_failed',
] as const;
export const ESCALATION_RESOLUTIONS = ['claimed', 'closed', 'returned'] as const;
export const ESCALATION_MODES = ['round_robin', 'person'] as const;

/**
 * A request for a person on one conversation (INB-05, UC-23; FEAT-044 §4). At most one open
 * (unresolved) escalation per conversation. `next_reminder_at` is the durable reminder timer
 * (ADR-012); `transition` (@kaki/inbox) resolves it on every move out of `escalated`.
 */
export const escalations = pgTable(
  'escalations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id').notNull(),
    conversationId: uuid('conversation_id').notNull(),
    source: text('source', { enum: ESCALATION_SOURCES }).notNull(),
    urgent: boolean('urgent').notNull(),
    afterHours: boolean('after_hours').notNull(),
    assigneeUserId: uuid('assignee_user_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    reminders: integer('reminders').notNull().default(0),
    nextReminderAt: timestamp('next_reminder_at', { withTimezone: true }),
    reminderQueuedAt: timestamp('reminder_queued_at', { withTimezone: true }),
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
    resolution: text('resolution', { enum: ESCALATION_RESOLUTIONS }),
    resolvedBy: uuid('resolved_by'),
  },
  (t) => [
    foreignKey({
      columns: [t.tenantId, t.conversationId],
      foreignColumns: [conversations.tenantId, conversations.id],
    }),
    uniqueIndex('escalations_open_uq')
      .on(t.tenantId, t.conversationId)
      .where(sql`${t.resolvedAt} is null`),
    index('escalations_due_idx')
      .on(t.nextReminderAt)
      .where(sql`${t.resolvedAt} is null`),
    index('escalations_assignee_idx')
      .on(t.tenantId, t.assigneeUserId)
      .where(sql`${t.resolvedAt} is null`),
    /** FEAT-065: Home's escalation KPI per window. */
    index('escalations_tenant_created_idx').on(t.tenantId, t.createdAt),
    check('escalations_source_ck', sql`${t.source} in (${inList(ESCALATION_SOURCES)})`),
    check(
      'escalations_resolution_ck',
      sql`(${t.resolution} is null or ${t.resolution} in ('claimed', 'closed', 'returned')) and (${t.resolvedAt} is null) = (${t.resolution} is null)`,
    ),
    check('escalations_reminders_ck', sql`${t.reminders} >= 0`),
  ],
);

/** A tenant's escalation routing (INB-05; FEAT-044 §4, D4). No row = round-robin, 10 minutes. */
export const escalationRouting = pgTable(
  'escalation_routing',
  {
    tenantId: uuid('tenant_id').primaryKey(),
    mode: text('mode', { enum: ESCALATION_MODES }).notNull().default('round_robin'),
    personUserId: uuid('person_user_id'),
    reminderMinutes: integer('reminder_minutes').notNull().default(10),
    /** The round-robin cursor. */
    lastAssignedUserId: uuid('last_assigned_user_id'),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    updatedBy: uuid('updated_by'),
  },
  (t) => [
    check('escalation_routing_mode_ck', sql`${t.mode} in ('round_robin', 'person')`),
    check(
      'escalation_routing_person_ck',
      sql`${t.mode} <> 'person' or ${t.personUserId} is not null`,
    ),
    check('escalation_routing_minutes_ck', sql`${t.reminderMinutes} between 1 and 240`),
  ],
);

export const SUGGESTION_OUTCOMES = ['ready', 'no_checked_answer', 'unavailable'] as const;
export const SUGGESTION_STATUSES = ['open', 'sent', 'sent_edited', 'superseded'] as const;

/**
 * AI-suggested replies for staff (INB-03; FEAT-045 §4). Dashboard zone only (ADR-009): the
 * visitor zone never sees drafts. `sent_message_id`'s FK is hand-written in 0046
 * (`on delete set null (sent_message_id)`, so `tenant_id` is kept).
 */
export const suggestions = pgTable(
  'suggestions',
  {
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    id: uuid('id').notNull().defaultRandom(),
    conversationId: uuid('conversation_id').notNull(),
    /** The visitor message the draft answers. */
    forMessageId: uuid('for_message_id').notNull(),
    requestedBy: uuid('requested_by').notNull(),
    outcome: text('outcome', { enum: SUGGESTION_OUTCOMES }).notNull(),
    body: text('body'),
    factIds: uuid('fact_ids')
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    language: text('language', { enum: ['en', 'zh'] }).notNull(),
    status: text('status', { enum: SUGGESTION_STATUSES }).notNull().default('open'),
    sentMessageId: uuid('sent_message_id'),
    usedAt: timestamp('used_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    foreignKey({
      columns: [t.tenantId, t.conversationId],
      foreignColumns: [conversations.tenantId, conversations.id],
    }).onDelete('cascade'),
    foreignKey({
      columns: [t.tenantId, t.forMessageId],
      foreignColumns: [messages.tenantId, messages.id],
    }).onDelete('cascade'),
    index('suggestions_conversation_idx').on(t.tenantId, t.conversationId, t.createdAt.desc()),
    check(
      'suggestions_outcome_ck',
      sql`${t.outcome} in ('ready', 'no_checked_answer', 'unavailable')`,
    ),
    check('suggestions_body_ck', sql`(${t.outcome} = 'ready') = (${t.body} is not null)`),
    check('suggestions_language_ck', sql`${t.language} in ('en', 'zh')`),
    check(
      'suggestions_status_ck',
      sql`${t.status} in ('open', 'sent', 'sent_edited', 'superseded')`,
    ),
    check(
      'suggestions_used_ck',
      sql`(${t.status} in ('sent', 'sent_edited')) = (${t.usedAt} is not null)`,
    ),
  ],
);

// ---- Leads and consent (LED-01, LED-02, LED-08, LED-09; FEAT-049 §4) -------------------

export const CONSENT_PURPOSES = ['enquiry', 'marketing'] as const;
/** `withdrawn` (LED-07; FEAT-051 §4): a contact's consent state per purpose is its latest row. */
export const CONSENT_DECISIONS = ['agreed', 'declined', 'withdrawn'] as const;
export const CONSENT_CHANNELS = ['widget', 'dashboard'] as const;
export const LEAD_STATUSES = ['new', 'contacted', 'won', 'lost'] as const;
/** Lead score bands (LED-03; FEAT-050 §5.1, D2). */
export const LEAD_SCORES = ['hot', 'warm', 'cold'] as const;
/** Why a lead scored as it did (FEAT-050 §5.1); stored in `leads.score_reasons`. */
export const SCORE_REASON_CODES = [
  'keyword',
  'budget_met',
  'budget_below',
  'wants_to_order',
  'both_contacts',
  'need_given',
  'timing_given',
  'returning',
] as const;

/**
 * A person who left their details (ADR-015: personal data lives only in contact-keyed
 * tables). Email lower-cased, phone `+65XXXXXXXX`. These are display values only: identifiers
 * are matched through `contact_identities` (FEAT-039 D4), so two contacts may show one email.
 */
export const contacts = pgTable(
  'contacts',
  {
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    id: uuid('id').notNull().defaultRandom(),
    name: text('name'),
    email: text('email'),
    phone: text('phone'),
    /** One Telegram user is one contact per business (FEAT-037 D5). */
    telegramId: bigint('telegram_id', { mode: 'number' }),
    telegramUsername: text('telegram_username'),
    mergedInto: uuid('merged_into'),
    mergedAt: timestamp('merged_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    /** Set when this contact was merged into another (FEAT-039 §4); undo clears it. */
    foreignKey({
      name: 'contacts_merged_into_fk',
      columns: [t.tenantId, t.mergedInto],
      foreignColumns: [t.tenantId, t.id],
    }),
    check('contacts_merged_ck', sql`(${t.mergedInto} is null) = (${t.mergedAt} is null)`),
    check(
      'contacts_telegram_ck',
      sql`${t.telegramUsername} is null or char_length(${t.telegramUsername}) between 1 and 32`,
    ),
    /** Contact search (FEAT-049 §5.5), read through `inbox_contact_hits()`. */
    index('contacts_name_trgm_idx').using('gin', t.tenantId, t.name.op('gin_trgm_ops')),
    index('contacts_email_trgm_idx').using('gin', t.tenantId, t.email.op('gin_trgm_ops')),
    index('contacts_phone_trgm_idx').using('gin', t.tenantId, t.phone.op('gin_trgm_ops')),
    check('contacts_name_ck', sql`${t.name} is null or char_length(${t.name}) between 1 and 120`),
    check('contacts_phone_ck', sql`${t.phone} is null or ${t.phone} ~ '^[+]65[3689][0-9]{7}$'`),
    check(
      'contacts_email_ck',
      sql`${t.email} is null or (char_length(${t.email}) <= 254 and ${t.email} = lower(${t.email}) and ${t.email} ~ '^[^@[:space:]]+@[^@[:space:]]+$')`,
    ),
  ],
);

/**
 * Consent decisions (LED-02, LED-08; FEAT-049 D5). Append-only, no PII: `contact_id` is set
 * once when the visitor submits their details; a declined row never has one.
 */
export const consents = pgTable(
  'consents',
  {
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    id: uuid('id').notNull().defaultRandom(),
    contactId: uuid('contact_id'),
    conversationId: uuid('conversation_id'),
    purpose: text('purpose', { enum: CONSENT_PURPOSES }).notNull(),
    decision: text('decision', { enum: CONSENT_DECISIONS }).notNull(),
    /** Null exactly on a withdrawal (FEAT-051 §4). */
    wordingId: uuid('wording_id'),
    channel: text('channel', { enum: CONSENT_CHANNELS }).notNull(),
    /** The staff member who recorded a dashboard withdrawal (UC-28 1a). */
    recordedBy: uuid('recorded_by'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    foreignKey({
      name: 'consents_contact_fk',
      columns: [t.tenantId, t.contactId],
      foreignColumns: [contacts.tenantId, contacts.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'consents_conversation_fk',
      columns: [t.tenantId, t.conversationId],
      foreignColumns: [conversations.tenantId, conversations.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'consents_wording_fk',
      columns: [t.tenantId, t.wordingId],
      foreignColumns: [wordingVersions.tenantId, wordingVersions.id],
    }),
    index('consents_conversation_idx').on(t.tenantId, t.conversationId, t.createdAt),
    index('consents_contact_idx').on(t.tenantId, t.contactId),
    index('consents_contact_latest_idx').on(t.tenantId, t.contactId, t.purpose, t.createdAt.desc()),
    check('consents_purpose_ck', sql`${t.purpose} in (${inList(CONSENT_PURPOSES)})`),
    check('consents_decision_ck', sql`${t.decision} in (${inList(CONSENT_DECISIONS)})`),
    check('consents_channel_ck', sql`${t.channel} in (${inList(CONSENT_CHANNELS)})`),
    check(
      'consents_declined_ck',
      sql`${t.decision} in ('agreed', 'withdrawn') or ${t.contactId} is null or ${t.purpose} = 'marketing'`,
    ),
    check('consents_wording_ck', sql`(${t.decision} = 'withdrawn') = (${t.wordingId} is null)`),
    check(
      'consents_recorded_by_ck',
      sql`(${t.channel} = 'dashboard') = (${t.recordedBy} is not null)`,
    ),
    check('consents_withdrawn_ck', sql`${t.decision} <> 'withdrawn' or ${t.contactId} is not null`),
  ],
);

/** A lead (LED-01, LED-09): one open lead per contact; every lead names its enquiry consent. */
export const leads = pgTable(
  'leads',
  {
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    id: uuid('id').notNull().defaultRandom(),
    contactId: uuid('contact_id').notNull(),
    consentId: uuid('consent_id').notNull(),
    conversationId: uuid('conversation_id'),
    status: text('status', { enum: LEAD_STATUSES }).notNull().default('new'),
    need: text('need'),
    budget: text('budget'),
    preferredTime: text('preferred_time'),
    captures: integer('captures').notNull().default(1),
    /** FEAT-050 §4: the score, its points and reasons, all set or all null (not scored yet). */
    score: text('score', { enum: LEAD_SCORES }),
    scorePoints: integer('score_points'),
    scoreReasons:
      jsonb('score_reasons').$type<
        { code: (typeof SCORE_REASON_CODES)[number]; points: number; detail: string | null }[]
      >(),
    scoredAt: timestamp('scored_at', { withTimezone: true }),
    /** Set once the hot-lead alert was written (D3: one alert per lead, ever). */
    hotAlertedAt: timestamp('hot_alerted_at', { withTimezone: true }),
    /** Compare-and-set for status changes (D4). */
    version: integer('version').notNull().default(1),
    statusChangedAt: timestamp('status_changed_at', { withTimezone: true }),
    supersededBy: uuid('superseded_by'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    foreignKey({
      name: 'leads_contact_fk',
      columns: [t.tenantId, t.contactId],
      foreignColumns: [contacts.tenantId, contacts.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'leads_consent_fk',
      columns: [t.tenantId, t.consentId],
      foreignColumns: [consents.tenantId, consents.id],
    }),
    foreignKey({
      name: 'leads_conversation_fk',
      columns: [t.tenantId, t.conversationId],
      foreignColumns: [conversations.tenantId, conversations.id],
    }).onDelete('set null'),
    /** LED-09: at most one open lead per contact. */
    uniqueIndex('leads_one_open_uq')
      .on(t.tenantId, t.contactId)
      .where(sql`${t.status} in ('new', 'contacted') and ${t.supersededBy} is null`),
    /** FEAT-065: Home's leads KPI per window. */
    index('leads_tenant_created_idx').on(t.tenantId, t.createdAt),
    /** FEAT-039 D6: a merged contact's second open lead points at the survivor's. */
    foreignKey({
      name: 'leads_superseded_by_fk',
      columns: [t.tenantId, t.supersededBy],
      foreignColumns: [t.tenantId, t.id],
    }),
    index('leads_conversation_idx').on(t.tenantId, t.conversationId),
    index('leads_tenant_updated_idx').on(t.tenantId, t.updatedAt.desc()),
    /** The leads list (FEAT-050 §5.3): status tab, newest first, keyset on (updated_at, id). */
    index('leads_tenant_status_updated_idx').on(t.tenantId, t.status, t.updatedAt.desc(), t.id),
    check('leads_status_ck', sql`${t.status} in (${inList(LEAD_STATUSES)})`),
    check('leads_captures_ck', sql`${t.captures} >= 1`),
    check('leads_score_ck', sql`${t.score} is null or ${t.score} in (${inList(LEAD_SCORES)})`),
    check(
      'leads_score_reasons_ck',
      sql`${t.scoreReasons} is null or jsonb_typeof(${t.scoreReasons}) = 'array'`,
    ),
    check(
      'leads_scored_ck',
      sql`(${t.score} is null and ${t.scorePoints} is null and ${t.scoreReasons} is null and ${t.scoredAt} is null) or (${t.score} is not null and ${t.scorePoints} is not null and ${t.scoreReasons} is not null and ${t.scoredAt} is not null)`,
    ),
    check('leads_version_ck', sql`${t.version} >= 1`),
    check(
      'leads_text_ck',
      sql`(${t.need} is null or char_length(${t.need}) <= 1000) and (${t.budget} is null or char_length(${t.budget}) <= 120) and (${t.preferredTime} is null or char_length(${t.preferredTime}) <= 120)`,
    ),
  ],
);

export const IDENTITY_KINDS = ['email', 'phone', 'telegram'] as const;
export const IDENTITY_SOURCES = ['email', 'telegram', 'lead_form', 'link'] as const;

/**
 * A contact's identifiers (CHN-08; FEAT-039 §4, D4): contacts are matched only here. A value
 * the channel vouches for is verified (one owner per tenant); typed lead-form values never are.
 */
export const contactIdentities = pgTable(
  'contact_identities',
  {
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    id: uuid('id').notNull().defaultRandom(),
    contactId: uuid('contact_id').notNull(),
    kind: text('kind', { enum: IDENTITY_KINDS }).notNull(),
    /** Email lower-case, phone `+65…`, Telegram user ID as text. */
    value: text('value').notNull(),
    source: text('source', { enum: IDENTITY_SOURCES }).notNull(),
    verifiedAt: timestamp('verified_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    foreignKey({
      name: 'contact_identities_contact_fk',
      columns: [t.tenantId, t.contactId],
      foreignColumns: [contacts.tenantId, contacts.id],
    }).onDelete('cascade'),
    uniqueIndex('contact_identities_verified_uq')
      .on(t.tenantId, t.kind, t.value)
      .where(sql`${t.verifiedAt} is not null`),
    /** One unverified mailbox contact per From address (D3). */
    uniqueIndex('contact_identities_email_uq')
      .on(t.tenantId, t.value)
      .where(sql`${t.kind} = 'email' and ${t.source} = 'email' and ${t.verifiedAt} is null`),
    uniqueIndex('contact_identities_row_uq').on(t.tenantId, t.contactId, t.kind, t.value, t.source),
    index('contact_identities_lookup_idx').on(t.tenantId, t.kind, t.value),
    check('contact_identities_kind_ck', sql`${t.kind} in (${inList(IDENTITY_KINDS)})`),
    check('contact_identities_source_ck', sql`${t.source} in (${inList(IDENTITY_SOURCES)})`),
    check(
      'contact_identities_telegram_ck',
      sql`${t.kind} <> 'telegram' or (${t.source} in ('telegram', 'link') and ${t.verifiedAt} is not null and ${t.value} ~ '^[0-9]{1,20}$')`,
    ),
    /** A handoff link proves the identifier (FEAT-038 §4): always verified. */
    check('contact_identities_link_ck', sql`${t.source} <> 'link' or ${t.verifiedAt} is not null`),
    check(
      'contact_identities_lead_form_ck',
      sql`${t.source} <> 'lead_form' or ${t.verifiedAt} is null`,
    ),
    check(
      'contact_identities_phone_ck',
      sql`${t.kind} <> 'phone' or ${t.value} ~ '^[+]65[3689][0-9]{7}$'`,
    ),
    check(
      'contact_identities_email_ck',
      sql`${t.kind} <> 'email' or (char_length(${t.value}) <= 254 and ${t.value} = lower(${t.value}) and ${t.value} ~ '^[^@[:space:]]+@[^@[:space:]]+$')`,
    ),
  ],
);

/**
 * A merge of one contact into another (CHN-08; FEAT-039 §4, §5.3). `moved` lists every moved
 * row ID by table and the survivor display columns filled, so undo is exact (D7).
 */
export const contactMerges = pgTable(
  'contact_merges',
  {
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    id: uuid('id').notNull().defaultRandom(),
    survivorId: uuid('survivor_id').notNull(),
    mergedId: uuid('merged_id').notNull(),
    automatic: boolean('automatic').notNull(),
    byUserId: uuid('by_user_id'),
    moved: jsonb('moved').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    undoneAt: timestamp('undone_at', { withTimezone: true }),
    undoneBy: uuid('undone_by'),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    foreignKey({
      name: 'contact_merges_survivor_fk',
      columns: [t.tenantId, t.survivorId],
      foreignColumns: [contacts.tenantId, contacts.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'contact_merges_merged_fk',
      columns: [t.tenantId, t.mergedId],
      foreignColumns: [contacts.tenantId, contacts.id],
    }).onDelete('cascade'),
    index('contact_merges_survivor_idx').on(t.tenantId, t.survivorId, t.createdAt.desc()),
    index('contact_merges_merged_idx').on(t.tenantId, t.mergedId),
    check('contact_merges_distinct_ck', sql`${t.survivorId} <> ${t.mergedId}`),
    check('contact_merges_moved_ck', sql`jsonb_typeof(${t.moved}) = 'object'`),
  ],
);

/** Lead fields and the marketing opt-in (SCR-APP-043; FEAT-049 §4, D3). Absent = defaults. */
export const leadSettings = pgTable(
  'lead_settings',
  {
    tenantId: uuid('tenant_id')
      .primaryKey()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    version: integer('version').notNull().default(1),
    fields: jsonb('fields').$type<{ key: string; mode: string }[]>().notNull(),
    marketingEnabled: boolean('marketing_enabled').notNull().default(false),
    marketingWordingId: uuid('marketing_wording_id'),
    /** Owner-set scoring criteria (LED-03; FEAT-050 §4, D2). */
    qualification: jsonb('qualification')
      .$type<{ keywords: string[]; minBudget: number | null }>()
      .notNull()
      .default({ keywords: [], minBudget: null }),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'lead_settings_marketing_fk',
      columns: [t.tenantId, t.marketingWordingId],
      foreignColumns: [wordingVersions.tenantId, wordingVersions.id],
    }),
    check('lead_settings_fields_ck', sql`jsonb_typeof(${t.fields}) = 'array'`),
    check('lead_settings_qualification_ck', sql`jsonb_typeof(${t.qualification}) = 'object'`),
    check(
      'lead_settings_marketing_ck',
      sql`not ${t.marketingEnabled} or ${t.marketingWordingId} is not null`,
    ),
  ],
);

export const APPROVAL_KINDS = ['quote', 'discount', 'commitment'] as const;
export const APPROVAL_STATUSES = [
  'pending',
  'approved',
  'edited_approved',
  'rejected',
  'expired',
  'undeliverable',
] as const;

/**
 * A drafted quote, discount or commitment waiting for a person (APR-02, APR-04, APR-06;
 * FEAT-055 §4). At most one pending approval per conversation (D4). The due columns are the
 * timers (D10): `approvals_queue_due()` clears `urgent_at`, sets `escalated_at` and queues
 * the expiry. `decided_by` has no FK into the identity zone (as the audit's actor IDs); it is
 * null on an `approved` row sent at once with no decider (D3). The visitor zone inserts and
 * reads; the dashboard decides; nobody else updates (expiry goes through `approval_expire`).
 */
export const approvals = pgTable(
  'approvals',
  {
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    id: uuid('id').notNull().defaultRandom(),
    conversationId: uuid('conversation_id').notNull(),
    kind: text('kind', { enum: APPROVAL_KINDS }).notNull(),
    status: text('status', { enum: APPROVAL_STATUSES }).notNull().default('pending'),
    /** Triage's `items`/`quantity`/`date` strings and the parsed `discountPct`. */
    request: jsonb('request').$type<Record<string, unknown>>().notNull(),
    /** `ApprovalTerms`. */
    draft: jsonb('draft').$type<Record<string, unknown>>().notNull(),
    final: jsonb('final').$type<Record<string, unknown>>(),
    /** The product facts used, at draft time: id, version, name, price, unit, GST. */
    prices: jsonb('prices').$type<Record<string, unknown>[]>().notNull(),
    rulesVersion: integer('rules_version'),
    aboveMax: boolean('above_max').notNull().default(false),
    afterHours: boolean('after_hours').notNull().default(false),
    slaDueAt: timestamp('sla_due_at', { withTimezone: true }).notNull(),
    urgentAt: timestamp('urgent_at', { withTimezone: true }),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    escalatedAt: timestamp('escalated_at', { withTimezone: true }),
    decidedBy: uuid('decided_by'),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    reason: text('reason'),
    deliveredMessageId: uuid('delivered_message_id'),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    foreignKey({
      name: 'approvals_conversation_fk',
      columns: [t.tenantId, t.conversationId],
      foreignColumns: [conversations.tenantId, conversations.id],
    }),
    /** D4: one pending approval per conversation. */
    uniqueIndex('approvals_one_pending_uq')
      .on(t.tenantId, t.conversationId)
      .where(sql`${t.status} = 'pending'`),
    index('approvals_queue_idx').on(t.tenantId, t.status, t.slaDueAt),
    /** Insights approval analytics by creation date (FEAT-066 §4). */
    index('approvals_tenant_created_idx').on(t.tenantId, t.createdAt),
    check('approvals_kind_ck', sql`${t.kind} in (${inList(APPROVAL_KINDS)})`),
    check('approvals_status_ck', sql`${t.status} in (${inList(APPROVAL_STATUSES)})`),
    check(
      'approvals_decided_ck',
      sql`(${t.decidedAt} is null) = (${t.status} in ('pending', 'expired')) and (${t.decidedBy} is null or ${t.decidedAt} is not null)`,
    ),
    check(
      'approvals_reason_ck',
      sql`(${t.status} <> 'rejected' or char_length(btrim(coalesce(${t.reason}, ''))) > 0) and (${t.reason} is null or char_length(${t.reason}) <= 500)`,
    ),
    check(
      'approvals_json_ck',
      sql`jsonb_typeof(${t.request}) = 'object' and jsonb_typeof(${t.draft}) = 'object' and jsonb_typeof(${t.prices}) = 'array' and (${t.final} is null or jsonb_typeof(${t.final}) = 'object')`,
    ),
    check('approvals_version_ck', sql`${t.version} > 0`),
  ],
);

/**
 * The nonce of a used approval link (APR-03; FEAT-056 §4, ADR-013 §5). The token is stateless;
 * its nonce is stored only on first use, so the primary key decides a race. Rows are deleted
 * lazily after `expires_at` (the token's own expiry) by the next open in that tenant (D5).
 * `user_id` has no FK into the identity zone (as `approvals.decided_by`).
 */
export const usedLinkNonces = pgTable(
  'used_link_nonces',
  {
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    nonce: text('nonce').notNull(),
    approvalId: uuid('approval_id').notNull(),
    userId: uuid('user_id').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    usedAt: timestamp('used_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.nonce] }),
    foreignKey({
      name: 'used_link_nonces_approval_fk',
      columns: [t.tenantId, t.approvalId],
      foreignColumns: [approvals.tenantId, approvals.id],
    }).onDelete('cascade'),
    index('used_link_nonces_expiry_idx').on(t.tenantId, t.expiresAt),
    check('used_link_nonces_nonce_ck', sql`length(${t.nonce}) between 16 and 64`),
  ],
);

/**
 * The email channel's settings (CHN-04; FEAT-036 §4). One row per tenant. `forwarding_local`
 * is globally unique (the inbound route) and never changes after setup. The custom sending
 * domain is used only while `domain_state = 'verified'` (D4).
 */
export const EMAIL_DOMAIN_STATES = ['pending', 'verified', 'failing'] as const;
export const emailSettings = pgTable(
  'email_settings',
  {
    tenantId: uuid('tenant_id')
      .primaryKey()
      .references(() => tenants.id),
    connectionId: uuid('connection_id').notNull(),
    forwardingLocal: text('forwarding_local').notNull(),
    domainAddress: text('domain_address'),
    domain: text('domain'),
    domainState: text('domain_state', { enum: EMAIL_DOMAIN_STATES }),
    dkimTokens: text('dkim_tokens')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    mailFromDomain: text('mail_from_domain'),
    domainCheckedAt: timestamp('domain_checked_at', { withTimezone: true }),
    domainVerifiedAt: timestamp('domain_verified_at', { withTimezone: true }),
    domainFailingSince: timestamp('domain_failing_since', { withTimezone: true }),
    lastReceivedAt: timestamp('last_received_at', { withTimezone: true }),
    /** Gmail's forwarding confirmation (D5): `{ code, link, receivedAt }`. */
    forwardingConfirmation: jsonb('forwarding_confirmation').$type<Record<string, unknown>>(),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('email_settings_forwarding_local_uq').on(t.forwardingLocal),
    foreignKey({
      name: 'email_settings_connection_fk',
      columns: [t.tenantId, t.connectionId],
      foreignColumns: [channelConnections.tenantId, channelConnections.id],
    }),
    check('email_settings_local_ck', sql`${t.forwardingLocal} ~ '^[a-z0-9][a-z0-9-]{0,62}$'`),
    check(
      'email_settings_domain_ck',
      sql`(${t.domain} is null) = (${t.domainAddress} is null) and (${t.domain} is null) = (${t.domainState} is null) and (${t.domainState} is null or ${t.domainState} in (${inList(EMAIL_DOMAIN_STATES)}))`,
    ),
    check(
      'email_settings_confirmation_ck',
      sql`${t.forwardingConfirmation} is null or jsonb_typeof(${t.forwardingConfirmation}) = 'object'`,
    ),
    check('email_settings_version_ck', sql`${t.version} > 0`),
  ],
);

/** Why an inbound email got no conversation (CHN-10; FEAT-036 §3 `EmailIgnoreReason`). */
export const EMAIL_IGNORE_REASONS = [
  'auto_reply',
  'bounce',
  'bulk',
  'list',
  'spam',
  'unsafe',
  'echo',
  'loop',
] as const;
/** Why a Telegram update got no conversation (CHN-05; FEAT-037 §3 `TelegramIgnoreReason`). */
export const TELEGRAM_IGNORE_REASONS = ['group', 'unsupported', 'staff_chat'] as const;
export const INBOUND_IGNORE_REASONS = [
  ...EMAIL_IGNORE_REASONS,
  ...TELEGRAM_IGNORE_REASONS,
] as const;

/**
 * One row per inbound provider event (ADR-011): the redelivery guard and the page's ignored
 * counts. No headers, addresses or body (ADR-015). Purged after 30 days.
 */
export const inboundEvents = pgTable(
  'inbound_events',
  {
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    id: uuid('id').notNull().defaultRandom(),
    connectionId: uuid('connection_id').notNull(),
    providerEventId: text('provider_event_id').notNull(),
    receivedAt: timestamp('received_at', { withTimezone: true }).notNull().defaultNow(),
    outcome: text('outcome', { enum: ['accepted', 'ignored', 'failed'] }).notNull(),
    ignoreReason: text('ignore_reason', { enum: INBOUND_IGNORE_REASONS }),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    uniqueIndex('inbound_events_provider_uq').on(t.tenantId, t.connectionId, t.providerEventId),
    index('inbound_events_received_idx').on(t.tenantId, t.receivedAt.desc()),
    check(
      'inbound_events_outcome_ck',
      sql`${t.outcome} in ('accepted', 'ignored', 'failed') and (${t.outcome} = 'ignored') = (${t.ignoreReason} is not null) and (${t.ignoreReason} is null or ${t.ignoreReason} in (${inList(INBOUND_IGNORE_REASONS)}))`,
    ),
    check('inbound_events_provider_ck', sql`char_length(${t.providerEventId}) between 1 and 200`),
  ],
);

/** RFC 5322 Message-IDs of a conversation's mail, both ways: threading and echo detection (§5.1). */
export const emailMessages = pgTable(
  'email_messages',
  {
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    rfcMessageId: text('rfc_message_id').notNull(),
    conversationId: uuid('conversation_id').notNull(),
    messageId: uuid('message_id'),
    direction: text('direction', { enum: ['in', 'out'] }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.rfcMessageId] }),
    foreignKey({
      name: 'email_messages_conversation_fk',
      columns: [t.tenantId, t.conversationId],
      foreignColumns: [conversations.tenantId, conversations.id],
    }).onDelete('cascade'),
    index('email_messages_conversation_idx').on(t.tenantId, t.conversationId, t.createdAt.desc()),
    index('email_messages_message_idx').on(t.tenantId, t.messageId),
    check('email_messages_direction_ck', sql`${t.direction} in ('in', 'out')`),
    check('email_messages_id_ck', sql`char_length(${t.rfcMessageId}) between 1 and 998`),
  ],
);

/** A conversation's email thread: the subject and the References chain the next reply carries. */
export const emailThreads = pgTable(
  'email_threads',
  {
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    conversationId: uuid('conversation_id').notNull(),
    subject: text('subject').notNull(),
    references: text('references')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    lastInboundId: text('last_inbound_id'),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.conversationId] }),
    foreignKey({
      name: 'email_threads_conversation_fk',
      columns: [t.tenantId, t.conversationId],
      foreignColumns: [conversations.tenantId, conversations.id],
    }).onDelete('cascade'),
    check('email_threads_subject_ck', sql`char_length(${t.subject}) <= 200`),
    check('email_threads_references_ck', sql`cardinality(${t.references}) <= 20`),
  ],
);

export const DELIVERY_STATUSES = ['pending', 'sent', 'failed'] as const;
export const DELIVERY_FAILED_REASONS = ['bounced', 'rejected', 'timed_out', 'blocked'] as const;

/**
 * One delivery per staff, agent or system message in an adapter-channel conversation (D2),
 * written by the `messages_channel_delivery` trigger in the writer's transaction (ADR-012).
 */
export const messageDeliveries = pgTable(
  'message_deliveries',
  {
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    messageId: uuid('message_id').notNull(),
    conversationId: uuid('conversation_id').notNull(),
    connectionId: uuid('connection_id').notNull(),
    status: text('status', { enum: DELIVERY_STATUSES }).notNull().default('pending'),
    attempts: integer('attempts').notNull().default(0),
    firstAttemptAt: timestamp('first_attempt_at', { withTimezone: true }).notNull().defaultNow(),
    nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }),
    failedReason: text('failed_reason', { enum: DELIVERY_FAILED_REASONS }),
    externalId: text('external_id'),
    sentAt: timestamp('sent_at', { withTimezone: true }),
    version: integer('version').notNull().default(1),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.messageId] }),
    foreignKey({
      name: 'message_deliveries_message_fk',
      columns: [t.tenantId, t.messageId],
      foreignColumns: [messages.tenantId, messages.id],
    }).onDelete('cascade'),
    index('message_deliveries_due_idx')
      .on(t.nextAttemptAt)
      .where(sql`${t.status} = 'pending'`),
    index('message_deliveries_conversation_idx').on(t.tenantId, t.conversationId),
    check(
      'message_deliveries_status_ck',
      sql`${t.status} in (${inList(DELIVERY_STATUSES)}) and (${t.status} = 'failed') = (${t.failedReason} is not null) and (${t.failedReason} is null or ${t.failedReason} in (${inList(DELIVERY_FAILED_REASONS)})) and (${t.status} <> 'sent' or ${t.sentAt} is not null)`,
    ),
    check('message_deliveries_attempts_ck', sql`${t.attempts} >= 0 and ${t.version} > 0`),
  ],
);

export const ATTACHMENT_STATUSES = ['scanning', 'clean', 'rejected'] as const;
export const ATTACHMENT_REJECT_REASONS = [
  'unsupported_type',
  'too_large',
  'malware',
  'encrypted',
  'too_many',
] as const;

/** An inbound email's attachments (CHN-04, KB-11; FEAT-036 §5.2 step 4, D9). */
export const emailAttachments = pgTable(
  'email_attachments',
  {
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    id: uuid('id').notNull().defaultRandom(),
    conversationId: uuid('conversation_id').notNull(),
    messageId: uuid('message_id').notNull(),
    name: text('name').notNull(),
    contentType: text('content_type'),
    size: integer('size').notNull(),
    status: text('status', { enum: ATTACHMENT_STATUSES }).notNull().default('scanning'),
    rejectReason: text('reject_reason', { enum: ATTACHMENT_REJECT_REASONS }),
    objectKey: text('object_key'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    foreignKey({
      name: 'email_attachments_message_fk',
      columns: [t.tenantId, t.messageId],
      foreignColumns: [messages.tenantId, messages.id],
    }).onDelete('cascade'),
    index('email_attachments_message_idx').on(t.tenantId, t.messageId),
    index('email_attachments_conversation_idx').on(t.tenantId, t.conversationId),
    check(
      'email_attachments_status_ck',
      sql`${t.status} in (${inList(ATTACHMENT_STATUSES)}) and (${t.status} = 'rejected') = (${t.rejectReason} is not null) and (${t.rejectReason} is null or ${t.rejectReason} in (${inList(ATTACHMENT_REJECT_REASONS)})) and (${t.objectKey} is null or ${t.status} = 'clean')`,
    ),
    check(
      'email_attachments_name_ck',
      sql`char_length(${t.name}) between 1 and 200 and ${t.size} >= 0`,
    ),
  ],
);

/** Tables with `tenant_id` + forced RLS. The cross-tenant suite asserts this list is complete. */
/**
 * The business's Telegram bot (CHN-05; FEAT-037 §4, D3, D6). The token and webhook secret are
 * sealed in `channel_connections.credential_ciphertext`; only the secret's sha256 is here, so
 * receiving never unseals. `bot_id` is unique across tenants: one business per bot.
 */
export const telegramSettings = pgTable(
  'telegram_settings',
  {
    tenantId: uuid('tenant_id')
      .primaryKey()
      .references(() => tenants.id),
    connectionId: uuid('connection_id').notNull(),
    botId: bigint('bot_id', { mode: 'number' }).notNull(),
    botUsername: text('bot_username').notNull(),
    botName: text('bot_name').notNull(),
    webhookSecretHash: bytea('webhook_secret_hash').notNull(),
    lastReceivedAt: timestamp('last_received_at', { withTimezone: true }),
    connectedBy: uuid('connected_by'),
    connectedAt: timestamp('connected_at', { withTimezone: true }).notNull().defaultNow(),
    version: integer('version').notNull().default(1),
  },
  (t) => [
    uniqueIndex('telegram_settings_bot_uq').on(t.botId),
    foreignKey({
      name: 'telegram_settings_connection_fk',
      columns: [t.tenantId, t.connectionId],
      foreignColumns: [channelConnections.tenantId, channelConnections.id],
    }),
    check(
      'telegram_settings_bot_ck',
      sql`char_length(${t.botUsername}) between 1 and 64 and char_length(${t.botName}) between 1 and 128 and octet_length(${t.webhookSecretHash}) = 32`,
    ),
    check('telegram_settings_version_ck', sql`${t.version} > 0`),
  ],
);

/** A customer's private chat with the bot (FEAT-037 §4): the chat to reply to, and blocks. */
export const telegramChats = pgTable(
  'telegram_chats',
  {
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    chatId: bigint('chat_id', { mode: 'number' }).notNull(),
    /** The bot the chat is with: a different bot's chats mean nothing to a new one (§5.2). */
    botId: bigint('bot_id', { mode: 'number' }).notNull(),
    contactId: uuid('contact_id').notNull(),
    conversationId: uuid('conversation_id'),
    lastInboundAt: timestamp('last_inbound_at', { withTimezone: true }).notNull().defaultNow(),
    blockedAt: timestamp('blocked_at', { withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.chatId] }),
    index('telegram_chats_conversation_idx').on(t.tenantId, t.conversationId),
    foreignKey({
      name: 'telegram_chats_contact_fk',
      columns: [t.tenantId, t.contactId],
      foreignColumns: [contacts.tenantId, contacts.id],
    }).onDelete('cascade'),
  ],
);

/**
 * A member's Telegram link for alerts (LED-04, DSH-09; FEAT-037 D1). The dashboard zone sees
 * only the member's own row; the visitor zone (the webhook, the alert sender) links, unlinks
 * and reads the chat. The one-time code is stored as its sha256.
 */
export const telegramAlertLinks = pgTable(
  'telegram_alert_links',
  {
    tenantId: uuid('tenant_id').notNull(),
    userId: uuid('user_id').notNull(),
    chatId: bigint('chat_id', { mode: 'number' }),
    telegramName: text('telegram_name'),
    codeHash: bytea('code_hash'),
    codeExpiresAt: timestamp('code_expires_at', { withTimezone: true }),
    linkedAt: timestamp('linked_at', { withTimezone: true }),
    staffNoticeAt: timestamp('staff_notice_at', { withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.userId] }),
    uniqueIndex('telegram_alert_links_chat_uq')
      .on(t.tenantId, t.chatId)
      .where(sql`${t.chatId} is not null`),
    uniqueIndex('telegram_alert_links_code_uq')
      .on(t.codeHash)
      .where(sql`${t.codeHash} is not null`),
    foreignKey({
      columns: [t.tenantId, t.userId],
      foreignColumns: [memberships.tenantId, memberships.userId],
    }).onDelete('cascade'),
    check(
      'telegram_alert_links_state_ck',
      sql`(${t.chatId} is null) = (${t.linkedAt} is null) and (${t.codeHash} is null) = (${t.codeExpiresAt} is null) and (${t.telegramName} is null or char_length(${t.telegramName}) between 1 and 64)`,
    ),
  ],
);

export const HANDOFF_CHANNELS = ['telegram', 'email'] as const;

/**
 * A one-time link that moves a widget conversation to Telegram or email (CHN-07; FEAT-038 §4).
 * The code is HMAC-signed from `id` (D4), so no code is stored; single use and expiry live here.
 * Purged 7 days after expiry by `handoff_links_purge()` (ADR-015).
 */
export const handoffLinks = pgTable(
  'handoff_links',
  {
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    id: uuid('id').notNull().defaultRandom(),
    conversationId: uuid('conversation_id').notNull(),
    contactId: uuid('contact_id').notNull(),
    channel: text('channel', { enum: HANDOFF_CHANNELS }).notNull(),
    /** The address typed for the email path, lower-cased; proven only when the link is used. */
    email: text('email'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    usedAt: timestamp('used_at', { withTimezone: true }),
    usedChatId: bigint('used_chat_id', { mode: 'number' }),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    index('handoff_links_conversation_idx').on(t.tenantId, t.conversationId, t.createdAt),
    foreignKey({
      name: 'handoff_links_conversation_fk',
      columns: [t.tenantId, t.conversationId],
      foreignColumns: [conversations.tenantId, conversations.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'handoff_links_contact_fk',
      columns: [t.tenantId, t.contactId],
      foreignColumns: [contacts.tenantId, contacts.id],
    }).onDelete('cascade'),
    check('handoff_links_channel_ck', sql`${t.channel} in (${inList(HANDOFF_CHANNELS)})`),
    check(
      'handoff_links_email_ck',
      sql`(${t.email} is not null) = (${t.channel} = 'email') and (${t.email} is null or (char_length(${t.email}) <= 254 and ${t.email} = lower(${t.email})))`,
    ),
    check('handoff_links_expiry_ck', sql`${t.expiresAt} > ${t.createdAt}`),
  ],
);

/**
 * A conversation's structured memory: older messages folded by the `summarise` job (AGT-12;
 * FEAT-026 §4). Append-only, one row per fold keyed by `upto_seq` (D3); cascades with the
 * conversation (ADR-015).
 */
export const conversationSummaries = pgTable(
  'conversation_summaries',
  {
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    id: uuid('id').notNull().defaultRandom(),
    conversationId: uuid('conversation_id').notNull(),
    /** The last message seq folded into `memory`. */
    uptoSeq: bigint('upto_seq', { mode: 'number' }).notNull(),
    memory: jsonb('memory').$type<Record<string, unknown>>().notNull(),
    messagesFolded: integer('messages_folded').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    // Also serves "latest at or before" (a backward index scan), so no second index.
    uniqueIndex('conversation_summaries_upto_uq').on(t.tenantId, t.conversationId, t.uptoSeq),
    foreignKey({
      name: 'conversation_summaries_conversation_fk',
      columns: [t.tenantId, t.conversationId],
      foreignColumns: [conversations.tenantId, conversations.id],
    }).onDelete('cascade'),
    check(
      'conversation_summaries_memory_ck',
      sql`jsonb_typeof(${t.memory}) = 'object' and octet_length(${t.memory}::text) <= 4000`,
    ),
    check('conversation_summaries_folded_ck', sql`${t.messagesFolded} > 0 and ${t.uptoSeq} > 0`),
  ],
);

/**
 * One first-party page view by a widget visitor (CHN-03, AGT-05; FEAT-029 §4). `id` is the
 * client's view ID, so a retried beacon is one row; `engage` raises dwell and scroll. No contact
 * ID: events stay pseudonymous (D8). Purged after 180 days by `visitor_events_purge()` (D6).
 */
export const visitorEvents = pgTable(
  'visitor_events',
  {
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    id: uuid('id').notNull(),
    visitorId: uuid('visitor_id').notNull(),
    sessionId: uuid('session_id').notNull(),
    path: text('path').notNull(),
    /** The external referrer's host only. */
    referrer: text('referrer'),
    utm: jsonb('utm').$type<Record<string, string>>(),
    dwellMs: integer('dwell_ms').notNull().default(0),
    scrollPct: smallint('scroll_pct').notNull().default(0),
    /** Collected under an accepted consent prompt (consent mode). */
    consented: boolean('consented').notNull(),
    viewedAt: timestamp('viewed_at', { withTimezone: true }).notNull(),
    receivedAt: timestamp('received_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    index('visitor_events_visitor_idx').on(t.tenantId, t.visitorId, t.viewedAt.desc()),
    check('visitor_events_path_ck', sql`left(${t.path}, 1) = '/' and length(${t.path}) <= 512`),
    check('visitor_events_referrer_ck', sql`${t.referrer} is null or length(${t.referrer}) <= 253`),
    check('visitor_events_utm_ck', sql`${t.utm} is null or jsonb_typeof(${t.utm}) = 'object'`),
    check(
      'visitor_events_engage_ck',
      sql`${t.dwellMs} between 0 and 86400000 and ${t.scrollPct} between 0 and 100`,
    ),
  ],
);

/** A widget visitor's answer to the consent-mode tracking prompt (PDPA evidence; FEAT-029 §4). */
export const visitorTrackingChoices = pgTable(
  'visitor_tracking_choices',
  {
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    visitorId: uuid('visitor_id').notNull(),
    choice: text('choice', { enum: ['accepted', 'declined'] }).notNull(),
    /** The prompt wording version shown (the widget strings' `trackingPromptVersion`). */
    wording: text('wording').notNull(),
    decidedAt: timestamp('decided_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.visitorId] }),
    check('visitor_tracking_choices_choice_ck', sql`${t.choice} in ('accepted', 'declined')`),
    check('visitor_tracking_choices_wording_ck', sql`length(${t.wording}) between 1 and 32`),
  ],
);

/** PDPA request kinds, statuses and sources (GOV-05; FEAT-061 §3). */
export const DSR_TYPES = ['access', 'correction', 'deletion'] as const;
export const DSR_STATUSES = ['open', 'verified', 'completed', 'unverified', 'closed'] as const;
export const DSR_CLOSED_STATUSES = ['completed', 'unverified', 'closed'] as const;
export const DSR_SOURCES = ['dashboard', 'conversation'] as const;
export const DSR_VERIFY_METHODS = [
  'verified_channel',
  'email_reply',
  'phone_call',
  'in_person',
  'other',
] as const;

/**
 * A data-subject request (GOV-05, UC-30; FEAT-061 §4): due 30 calendar days after it was
 * received. The record outlives a deletion with the requester's details masked (D3). No FK to
 * the conversation: the request outlives it. One live request per conversation (D6).
 */
export const dsrRequests = pgTable(
  'dsr_requests',
  {
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    id: uuid('id').notNull().defaultRandom(),
    type: text('type', { enum: DSR_TYPES }).notNull(),
    status: text('status', { enum: DSR_STATUSES }).notNull().default('open'),
    source: text('source', { enum: DSR_SOURCES }).notNull(),
    receivedOn: date('received_on', { mode: 'string' }).notNull(),
    dueOn: date('due_on', { mode: 'string' })
      .notNull()
      .generatedAlwaysAs(sql`received_on + 30`),
    requesterName: text('requester_name'),
    requesterEmail: text('requester_email'),
    requesterPhone: text('requester_phone'),
    requesterTelegramId: text('requester_telegram_id'),
    requesterErasedAt: timestamp('requester_erased_at', { withTimezone: true }),
    note: text('note'),
    conversationId: uuid('conversation_id'),
    contactId: uuid('contact_id'),
    verifyMethod: text('verify_method', { enum: DSR_VERIFY_METHODS }),
    verifyNote: text('verify_note'),
    verifiedBy: uuid('verified_by'),
    verifiedAt: timestamp('verified_at', { withTimezone: true }),
    closeReason: text('close_reason'),
    closedBy: uuid('closed_by'),
    closedAt: timestamp('closed_at', { withTimezone: true }),
    outcome: jsonb('outcome').$type<Record<string, unknown>>(),
    objectsPending: integer('objects_pending').notNull().default(0),
    objectsDoneAt: timestamp('objects_done_at', { withTimezone: true }),
    dueAlertedAt: timestamp('due_alerted_at', { withTimezone: true }),
    /** Null: opened from a conversation (D6). */
    createdBy: uuid('created_by'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    version: integer('version').notNull().default(1),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    index('dsr_requests_status_due_idx').on(t.tenantId, t.status, t.dueOn),
    uniqueIndex('dsr_requests_conversation_uq')
      .on(t.tenantId, t.conversationId)
      .where(sql`status in ('open', 'verified')`),
    check('dsr_requests_type_ck', sql`${t.type} in (${inList(DSR_TYPES)})`),
    check('dsr_requests_status_ck', sql`${t.status} in (${inList(DSR_STATUSES)})`),
    check('dsr_requests_source_ck', sql`${t.source} in (${inList(DSR_SOURCES)})`),
    check(
      'dsr_requests_method_ck',
      sql`${t.verifyMethod} is null or ${t.verifyMethod} in (${inList(DSR_VERIFY_METHODS)})`,
    ),
    check(
      'dsr_requests_closed_ck',
      sql`(${t.status} in (${inList(DSR_CLOSED_STATUSES)})) = (${t.closedAt} is not null)`,
    ),
    check(
      'dsr_requests_verified_ck',
      sql`${t.status} <> 'verified' or (${t.verifyMethod} is not null and ${t.verifiedAt} is not null)`,
    ),
    check(
      'dsr_requests_reason_ck',
      sql`${t.status} not in ('unverified', 'closed') or ${t.closeReason} is not null`,
    ),
    check(
      'dsr_requests_identifier_ck',
      sql`${t.requesterErasedAt} is not null or ${t.source} = 'conversation' or ${t.requesterEmail} is not null or ${t.requesterPhone} is not null or ${t.requesterTelegramId} is not null`,
    ),
    check(
      'dsr_requests_phone_ck',
      sql`${t.requesterErasedAt} is not null or ${t.requesterPhone} is null or ${t.requesterPhone} ~ '^[+]65[3689][0-9]{7}$'`,
    ),
    check(
      'dsr_requests_telegram_ck',
      sql`${t.requesterErasedAt} is not null or ${t.requesterTelegramId} is null or ${t.requesterTelegramId} ~ '^[0-9]{1,20}$'`,
    ),
    check(
      'dsr_requests_text_ck',
      sql`coalesce(length(${t.note}), 0) <= 500 and coalesce(length(${t.verifyNote}), 0) <= 500 and coalesce(length(${t.closeReason}), 0) <= 500 and coalesce(length(${t.requesterName}), 0) <= 120`,
    ),
    check('dsr_requests_objects_ck', sql`${t.objectsPending} >= 0`),
  ],
);

/** GOV-06 periods (FEAT-059 D5): a fixed list, months. */
export const RETENTION_PERIOD_MONTHS = [6, 12, 18, 24, 36, 60, 84, 120] as const;

/**
 * Retention periods and the daily purge's run state (GOV-06; FEAT-059 §4). The dashboard
 * writes the periods (compare-and-set on `version`, 0 = never saved); the run columns are
 * written only by the `retention_*` functions owned by `kaki_retention_purge`.
 */
export const retentionSettings = pgTable(
  'retention_settings',
  {
    tenantId: uuid('tenant_id')
      .primaryKey()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    conversationMonths: integer('conversation_months').notNull().default(24),
    leadMonths: integer('lead_months').notNull().default(24),
    version: integer('version').notNull().default(0),
    updatedBy: uuid('updated_by'),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    lastRunOn: date('last_run_on', { mode: 'string' }),
    lastRunAt: timestamp('last_run_at', { withTimezone: true }),
    lastCounts: jsonb('last_counts').$type<Record<string, number>>(),
    runComplete: boolean('run_complete').notNull().default(false),
  },
  (t) => [
    check(
      'retention_settings_months_ck',
      sql`${t.conversationMonths} in (6, 12, 18, 24, 36, 60, 84, 120) and ${t.leadMonths} in (6, 12, 18, 24, 36, 60, 84, 120)`,
    ),
    check('retention_settings_version_ck', sql`${t.version} >= 0`),
  ],
);

/** GOV-12 export lifecycle (FEAT-062 §3). */
export const EXPORT_STATUSES = ['queued', 'running', 'ready', 'failed', 'expired'] as const;
export const EXPORT_STEPS = [
  'settings',
  'kb',
  'conversations',
  'contacts',
  'leads',
  'consents',
  'tracking',
  'requests',
  'audit',
  'files',
  'finishing',
] as const;
export const EXPORT_FAILURES = ['too_large', 'internal', 'timed_out'] as const;

/**
 * Full tenant exports (GOV-12; FEAT-062 §4). The dashboard inserts a request and counts
 * downloads; the export zone (`app_export`) writes progress and the result; the sweep
 * (`tenant_exports_sweep()`, `kaki_export_timer`) expires and times them out. Metadata only.
 */
export const tenantExports = pgTable(
  'tenant_exports',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    requestedBy: uuid('requested_by').notNull(),
    status: text('status', { enum: EXPORT_STATUSES }).notNull().default('queued'),
    step: text('step', { enum: EXPORT_STEPS }),
    progressDone: integer('progress_done'),
    progressTotal: integer('progress_total'),
    attempt: integer('attempt').notNull().default(0),
    requestedAt: timestamp('requested_at', { withTimezone: true }).notNull().defaultNow(),
    startedAt: timestamp('started_at', { withTimezone: true }),
    readyAt: timestamp('ready_at', { withTimezone: true }),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    failedAt: timestamp('failed_at', { withTimezone: true }),
    failure: text('failure', { enum: EXPORT_FAILURES }),
    objectKey: text('object_key'),
    bytes: bigint('bytes', { mode: 'number' }),
    counts: jsonb('counts').$type<Record<string, number>>(),
    downloads: integer('downloads').notNull().default(0),
  },
  (t) => [
    uniqueIndex('tenant_exports_live_uq')
      .on(t.tenantId)
      .where(sql`status in ('queued', 'running')`),
    index('tenant_exports_requested_idx').on(t.tenantId, t.requestedAt.desc()),
    check('tenant_exports_status_ck', sql`${t.status} in (${inList(EXPORT_STATUSES)})`),
    check(
      'tenant_exports_step_ck',
      sql`${t.step} is null or ${t.step} in (${inList(EXPORT_STEPS)})`,
    ),
    check(
      'tenant_exports_failure_ck',
      sql`${t.failure} is null or ${t.failure} in (${inList(EXPORT_FAILURES)})`,
    ),
    check(
      'tenant_exports_ready_ck',
      sql`(${t.status} = 'ready') = (${t.objectKey} is not null and ${t.readyAt} is not null and ${t.expiresAt} is not null) or ${t.status} = 'expired'`,
    ),
    check('tenant_exports_failed_ck', sql`(${t.status} = 'failed') = (${t.failure} is not null)`),
    check('tenant_exports_counts_ck', sql`${t.downloads} >= 0 and ${t.attempt} >= 0`),
  ],
);

/** Operator audit actions (DSH-06, FEAT-070 §5.3). */
export const OPS_AUDIT_ACTIONS = [
  'operator.signed_in',
  'operator.code_failed',
  'operator.locked',
  'operator.enrolled',
  'operator.recovery_code_used',
  'operator.recovery_codes_regenerated',
  'operator.step_up',
  'operator.signed_out',
  'operator.signed_out_everywhere',
  'operator.added',
  'operator.disabled',
  'operator.two_step_reset',
  'tenant.viewed',
  'tenant.plan_changed',
  'tenant.suspended',
  'tenant.unsuspended',
  // FEAT-063 §3: support sessions and every read under one.
  'support.session_started',
  'support.session_ended',
  'support.viewed',
  // FEAT-071 §3.
  'alert.acknowledged',
  // FEAT-072 §3: the security incident register.
  'incident.recorded',
  'incident.updated',
  'incident.status_changed',
  'incident.tenant_added',
  'incident.tenant_assessed',
  'incident.notice_queued',
  'incident.noted',
  // FEAT-073 §3: legal document versions.
  'legal.published',
  'legal.withdrawn',
] as const;

/**
 * Platform Operators (ADR-020, FEAT-070 D2): our own staff, not tenant members. Platform
 * tables, not tenant-scoped; only the `operator` zone (`app_operator`) reads them.
 */
export const operators = pgTable(
  'operators',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    email: text('email').notNull().unique(),
    displayName: text('display_name').notNull(),
    status: text('status', { enum: ['active', 'disabled'] })
      .notNull()
      .default('active'),
    totpSecretCiphertext: bytea('totp_secret_ciphertext'),
    totpKeyRef: text('totp_key_ref'),
    totpConfirmedAt: timestamp('totp_confirmed_at', { withTimezone: true }),
    /** The last accepted TOTP step: a code at or before it is a replay. */
    lastUsedStep: bigint('last_used_step', { mode: 'number' }),
    failedAttempts: integer('failed_attempts').notNull().default(0),
    lockedUntil: timestamp('locked_until', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    lastSignInAt: timestamp('last_sign_in_at', { withTimezone: true }),
  },
  (t) => [
    check('operators_status_ck', sql`${t.status} in ('active', 'disabled')`),
    check(
      'operators_email_ck',
      sql`${t.email} = lower(btrim(${t.email})) and length(${t.email}) between 3 and 254`,
    ),
    check('operators_name_ck', sql`length(btrim(${t.displayName})) between 1 and 60`),
    check(
      'operators_totp_ck',
      sql`(${t.totpSecretCiphertext} is null) = (${t.totpKeyRef} is null) and (${t.totpConfirmedAt} is null or ${t.totpSecretCiphertext} is not null)`,
    ),
  ],
);

/** Operator sign-in links: the token's SHA-256 only (token = HMAC(OPERATOR_LINK_SECRET, id)). */
export const operatorLinks = pgTable(
  'operator_links',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    operatorId: uuid('operator_id')
      .notNull()
      .references(() => operators.id, { onDelete: 'cascade' }),
    tokenHash: bytea('token_hash').notNull().unique(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    consumedAt: timestamp('consumed_at', { withTimezone: true }),
  },
  (t) => [index('operator_links_operator_idx').on(t.operatorId)],
);

/** Operator sessions (FEAT-070 D4): 8 h absolute, 30 min idle; step-up within 10 min. */
export const operatorSessions = pgTable(
  'operator_sessions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    operatorId: uuid('operator_id')
      .notNull()
      .references(() => operators.id, { onDelete: 'cascade' }),
    tokenHash: bytea('token_hash').notNull().unique(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    twoStepAt: timestamp('two_step_at', { withTimezone: true }),
    stepUpAt: timestamp('step_up_at', { withTimezone: true }),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    ip: inet('ip'),
    userAgent: text('user_agent'),
  },
  (t) => [
    index('operator_sessions_live_idx')
      .on(t.operatorId)
      .where(sql`${t.revokedAt} is null`),
    check(
      'operator_sessions_user_agent_ck',
      sql`${t.userAgent} is null or length(${t.userAgent}) <= 256`,
    ),
  ],
);

/** Operator recovery codes: SHA-256 of the normalised code only, single use. */
export const operatorRecoveryCodes = pgTable(
  'operator_recovery_codes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    operatorId: uuid('operator_id')
      .notNull()
      .references(() => operators.id, { onDelete: 'cascade' }),
    codeHash: bytea('code_hash').notNull().unique(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    usedAt: timestamp('used_at', { withTimezone: true }),
  },
  (t) => [
    index('operator_recovery_codes_unused_idx')
      .on(t.operatorId)
      .where(sql`${t.usedAt} is null`),
  ],
);

/**
 * Platform-wide operator audit (FEAT-070 D9): append-only by grants and a trigger.
 * `target_tenant_id` has no FK and is deliberately not `tenant_id`: the record outlives a
 * tenant and the table is not tenant-scoped.
 */
export const operatorAudit = pgTable(
  'operator_audit',
  {
    seq: bigint('seq', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
    actor: text('actor', { enum: ['operator', 'cli'] }).notNull(),
    operatorId: uuid('operator_id').references(() => operators.id),
    action: text('action', { enum: OPS_AUDIT_ACTIONS }).notNull(),
    targetTenantId: uuid('target_tenant_id'),
    detail: jsonb('detail')
      .$type<Record<string, unknown>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    ip: inet('ip'),
  },
  (t) => [
    index('operator_audit_operator_idx').on(t.operatorId, t.seq),
    index('operator_audit_tenant_idx').on(t.targetTenantId, t.seq),
    index('operator_audit_action_idx').on(t.action, t.seq),
    check('operator_audit_actor_ck', sql`${t.actor} in ('operator', 'cli')`),
    check(
      'operator_audit_action_ck',
      sql.raw(
        `"operator_audit"."action" in (${OPS_AUDIT_ACTIONS.map((a) => `'${a}'`).join(', ')})`,
      ),
    ),
  ],
);

/** Operator alert kinds (GOV-13, FEAT-071 §3); the same list as contracts `OPS_ALERT_KINDS`. */
export const OPS_ALERT_KINDS = [
  'spend_spike',
  'conversation_limit',
  'message_limit',
  'automation_suspect',
  // FEAT-072 §3: a tenant notice not sent 12 h after confirmation; a notice that failed for 24 h.
  'incident_notice_due',
  'incident_notice_failed',
] as const;

/**
 * Spend spikes and abuse flags for the operators (GOV-13, FEAT-071 §4). A platform table like
 * `operator_audit`: not tenant-scoped, no FK to tenants (a purge leaves the PII-free row),
 * numbers only in `detail`. Written only through the `kaki_ops_alerts` functions; `app_operator`
 * reads it and sets the acknowledgement.
 */
export const operatorAlerts = pgTable(
  'operator_alerts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    kind: text('kind', { enum: OPS_ALERT_KINDS }).notNull(),
    targetTenantId: uuid('target_tenant_id').notNull(),
    /** `spend:<tenant>:<sgt-day>` or `<kind>:<tenant>:<sgt-hour>`. */
    dedupeKey: text('dedupe_key').notNull().unique(),
    detail: jsonb('detail').$type<Record<string, unknown>>().notNull(),
    raisedAt: timestamp('raised_at', { withTimezone: true }).notNull().defaultNow(),
    emailedAt: timestamp('emailed_at', { withTimezone: true }),
    acknowledgedAt: timestamp('acknowledged_at', { withTimezone: true }),
    acknowledgedBy: uuid('acknowledged_by').references(() => operators.id),
  },
  (t) => [
    index('operator_alerts_open_idx').on(t.acknowledgedAt.asc().nullsFirst(), t.raisedAt.desc()),
    index('operator_alerts_tenant_idx').on(t.targetTenantId, t.raisedAt.desc()),
    check('operator_alerts_kind_ck', sql`${t.kind} in (${inList(OPS_ALERT_KINDS)})`),
    check(
      'operator_alerts_ack_ck',
      sql`(${t.acknowledgedAt} is null) = (${t.acknowledgedBy} is null)`,
    ),
  ],
);

/** Security incidents (GOV-10, UC-38; FEAT-072 §3); the same lists as in contracts. */
export const INCIDENT_STATUSES = ['suspected', 'assessing', 'confirmed', 'closed'] as const;
export const INCIDENT_OUTCOMES = ['breach', 'not_breach'] as const;
export const INCIDENT_SOURCES = [
  'operator_alert',
  'tenant_report',
  'sub_processor',
  'staff',
  'other',
] as const;
export const INCIDENT_DATA_CATEGORIES = [
  'contact_details',
  'conversation_content',
  'uploaded_files',
  'lead_details',
  'staff_accounts',
  'other',
] as const;
export const INCIDENT_TENANT_STATES = ['possible', 'affected', 'not_affected'] as const;
export const INCIDENT_NOTICE_KINDS = ['initial', 'update'] as const;
export const INCIDENT_EVENT_KINDS = [
  'recorded',
  'updated',
  'status_changed',
  'tenant_added',
  'tenant_affected',
  'tenant_not_affected',
  'notice_queued',
  'notice_sent',
  'notice_failed',
  'note',
  'closed',
] as const;

/**
 * The security incident register (GOV-10; FEAT-072 §4, D1): platform tables like
 * `operator_alerts`, not tenant-scoped, no FK to tenants (a purge leaves the record, which holds
 * no personal data: D6). `app_operator` writes them; the scheduler only through `kaki_incidents`
 * functions. Operator text is stored after `piiMask`.
 */
export const incidentRefCounters = pgTable('incident_ref_counters', {
  year: integer('year').primaryKey(),
  last: integer('last').notNull().default(0),
});

export const incidents = pgTable(
  'incidents',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** `INC-<SGT year>-<3-digit seq>` from `incident_next_ref()`. */
    ref: text('ref').notNull().unique(),
    title: text('title').notNull(),
    status: text('status', { enum: INCIDENT_STATUSES }).notNull().default('suspected'),
    outcome: text('outcome', { enum: INCIDENT_OUTCOMES }),
    source: text('source', { enum: INCIDENT_SOURCES }).notNull(),
    detectedAt: timestamp('detected_at', { withTimezone: true }).notNull(),
    occurredFrom: timestamp('occurred_from', { withTimezone: true }),
    occurredTo: timestamp('occurred_to', { withTimezone: true }),
    summary: text('summary').notNull(),
    cause: text('cause'),
    dataCategories: text('data_categories')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    harm: text('harm'),
    containment: text('containment'),
    tenantSteps: text('tenant_steps'),
    closedNote: text('closed_note'),
    closedAt: timestamp('closed_at', { withTimezone: true }),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => operators.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    version: integer('version').notNull().default(1),
  },
  (t) => [
    index('incidents_status_detected_idx').on(t.status, t.detectedAt.desc()),
    check('incidents_status_ck', sql`${t.status} in (${inList(INCIDENT_STATUSES)})`),
    check(
      'incidents_outcome_ck',
      sql`${t.outcome} is null or ${t.outcome} in (${inList(INCIDENT_OUTCOMES)})`,
    ),
    check('incidents_source_ck', sql`${t.source} in (${inList(INCIDENT_SOURCES)})`),
    check(
      'incidents_categories_ck',
      sql`${t.dataCategories} <@ array[${inList(INCIDENT_DATA_CATEGORIES)}]::text[]`,
    ),
    check(
      'incidents_occurred_ck',
      sql`${t.occurredFrom} is null or ${t.occurredTo} is null or ${t.occurredFrom} <= ${t.occurredTo}`,
    ),
    check(
      'incidents_closed_ck',
      sql`(${t.status} = 'closed') = (${t.outcome} is not null and ${t.closedAt} is not null)`,
    ),
    check('incidents_ref_ck', sql`${t.ref} ~ '^INC-[0-9]{4}-[0-9]{3,}$'`),
    check(
      'incidents_text_ck',
      sql`char_length(${t.title}) between 1 and 120 and char_length(${t.summary}) between 1 and 4000`,
    ),
    check('incidents_version_ck', sql`${t.version} > 0`),
  ],
);

export const incidentTenants = pgTable(
  'incident_tenants',
  {
    incidentId: uuid('incident_id')
      .notNull()
      .references(() => incidents.id),
    targetTenantId: uuid('target_tenant_id').notNull(),
    state: text('state', { enum: INCIDENT_TENANT_STATES }).notNull().default('possible'),
    addedAt: timestamp('added_at', { withTimezone: true }).notNull().defaultNow(),
    addedBy: uuid('added_by')
      .notNull()
      .references(() => operators.id),
    /** Set once, the first time the tenant is marked affected (D3): the 24-hour clock. */
    confirmedAt: timestamp('confirmed_at', { withTimezone: true }),
    assessedBy: uuid('assessed_by').references(() => operators.id),
    individuals: integer('individuals'),
  },
  (t) => [
    primaryKey({ columns: [t.incidentId, t.targetTenantId] }),
    check('incident_tenants_state_ck', sql`${t.state} in (${inList(INCIDENT_TENANT_STATES)})`),
    check(
      'incident_tenants_individuals_ck',
      sql`${t.individuals} is null or ${t.individuals} between 0 and 10000000`,
    ),
    check(
      'incident_tenants_confirmed_ck',
      sql`${t.state} <> 'affected' or ${t.confirmedAt} is not null`,
    ),
  ],
);

export const incidentNotices = pgTable(
  'incident_notices',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    incidentId: uuid('incident_id').notNull(),
    targetTenantId: uuid('target_tenant_id').notNull(),
    kind: text('kind', { enum: INCIDENT_NOTICE_KINDS }).notNull(),
    /** The exact subject and text sent, frozen at queue time (D4). */
    subject: text('subject').notNull(),
    body: text('body').notNull(),
    queuedAt: timestamp('queued_at', { withTimezone: true }).notNull().defaultNow(),
    queuedBy: uuid('queued_by')
      .notNull()
      .references(() => operators.id),
    nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }).notNull().defaultNow(),
    attempts: integer('attempts').notNull().default(0),
    sentAt: timestamp('sent_at', { withTimezone: true }),
    recipients: integer('recipients'),
    failedAt: timestamp('failed_at', { withTimezone: true }),
  },
  (t) => [
    foreignKey({
      name: 'incident_notices_tenant_fk',
      columns: [t.incidentId, t.targetTenantId],
      foreignColumns: [incidentTenants.incidentId, incidentTenants.targetTenantId],
    }),
    uniqueIndex('incident_notices_one_unsent_uq')
      .on(t.incidentId, t.targetTenantId)
      .where(sql`${t.sentAt} is null and ${t.failedAt} is null`),
    index('incident_notices_due_idx')
      .on(t.nextAttemptAt)
      .where(sql`${t.sentAt} is null and ${t.failedAt} is null`),
    check('incident_notices_kind_ck', sql`${t.kind} in (${inList(INCIDENT_NOTICE_KINDS)})`),
    check(
      'incident_notices_sent_ck',
      sql`(${t.sentAt} is null) = (${t.recipients} is null) and not (${t.sentAt} is not null and ${t.failedAt} is not null)`,
    ),
    check('incident_notices_attempts_ck', sql`${t.attempts} >= 0`),
  ],
);

/** The incident's append-only timeline (FEAT-072 §4): grants and a trigger. */
export const incidentEvents = pgTable(
  'incident_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    incidentId: uuid('incident_id')
      .notNull()
      .references(() => incidents.id),
    at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
    kind: text('kind', { enum: INCIDENT_EVENT_KINDS }).notNull(),
    operatorId: uuid('operator_id').references(() => operators.id),
    targetTenantId: uuid('target_tenant_id'),
    noticeId: uuid('notice_id').references(() => incidentNotices.id),
    note: text('note'),
  },
  (t) => [
    index('incident_events_incident_idx').on(t.incidentId, t.at.desc()),
    check('incident_events_kind_ck', sql`${t.kind} in (${inList(INCIDENT_EVENT_KINDS)})`),
    check(
      'incident_events_note_ck',
      sql`${t.note} is null or char_length(${t.note}) between 1 and 4000`,
    ),
  ],
);

/** Legal documents (AUTH-08, GOV-07; FEAT-073 §4). The same lists as the db checks. */
export const LEGAL_DOCUMENTS = ['tos', 'aup', 'dpa', 'subprocessors'] as const;
export const LEGAL_NOTICE_KINDS = ['notice', 'withdrawn'] as const;

/**
 * Published legal document versions (FEAT-073 §4, D1): a platform table, not tenant-scoped.
 * Rows are immutable (a trigger allows only one withdrawal before `effective_at`, never a
 * delete). The version in effect is the newest non-withdrawn row with `effective_at <= now`.
 */
export const legalDocuments = pgTable(
  'legal_documents',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    document: text('document', { enum: LEGAL_DOCUMENTS }).notNull(),
    /** Per document, `max + 1` under a per-document advisory lock. */
    seq: integer('seq').notNull(),
    version: text('version').notNull(),
    title: text('title').notNull(),
    summary: text('summary').notNull(),
    /** Plain text for terms (D7); null for the sub-processor list. */
    body: text('body'),
    /** The sub-processor list and transfers (`SubProcessorSnapshot`); sub-processors only. */
    snapshot: jsonb('snapshot').$type<Record<string, unknown>>(),
    material: boolean('material').notNull(),
    needsNotice: boolean('needs_notice').notNull(),
    /** The texts emailed, frozen at publish (D5). */
    noticeSubject: text('notice_subject'),
    noticeBody: text('notice_body'),
    withdrawalBody: text('withdrawal_body'),
    publishedAt: timestamp('published_at', { withTimezone: true }).notNull().defaultNow(),
    publishedBy: uuid('published_by').references(() => operators.id),
    effectiveAt: timestamp('effective_at', { withTimezone: true }).notNull(),
    withdrawnAt: timestamp('withdrawn_at', { withTimezone: true }),
    withdrawnBy: uuid('withdrawn_by').references(() => operators.id),
  },
  (t) => [
    uniqueIndex('legal_documents_version_uq').on(t.document, t.version),
    uniqueIndex('legal_documents_seq_uq').on(t.document, t.seq),
    index('legal_documents_effective_idx').on(t.document, t.effectiveAt.desc()),
    check('legal_documents_document_ck', sql`${t.document} in (${inList(LEGAL_DOCUMENTS)})`),
    check('legal_documents_version_ck', sql`${t.version} ~ '^[0-9A-Za-z][0-9A-Za-z.-]{0,31}$'`),
    check(
      'legal_documents_kind_ck',
      sql`(${t.document} = 'subprocessors') = (${t.snapshot} is not null) and (${t.document} <> 'subprocessors' or (${t.body} is null and ${t.material} = false))`,
    ),
    check(
      'legal_documents_text_ck',
      sql`char_length(${t.summary}) between 1 and 2000 and (${t.body} is null or char_length(${t.body}) <= 200000)`,
    ),
    check(
      'legal_documents_notice_ck',
      sql`${t.needsNotice} = false or (${t.noticeSubject} is not null and ${t.noticeBody} is not null and ${t.withdrawalBody} is not null)`,
    ),
    check(
      'legal_documents_withdrawn_ck',
      sql`(${t.withdrawnAt} is null) = (${t.withdrawnBy} is null)`,
    ),
  ],
);

/**
 * Tenant emails for a legal version (FEAT-073 §4, D5): one row per tenant and kind, written by
 * `legal_notice_fanout()`, sent by the scheduler through the `legal_notice*` functions.
 */
export const legalNotices = pgTable(
  'legal_notices',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    versionId: uuid('version_id')
      .notNull()
      .references(() => legalDocuments.id),
    targetTenantId: uuid('target_tenant_id').notNull(),
    kind: text('kind', { enum: LEGAL_NOTICE_KINDS }).notNull(),
    /** `{owner}` for terms, `{owner,admin}` for the sub-processor list. */
    roles: text('roles').array().notNull(),
    queuedAt: timestamp('queued_at', { withTimezone: true }).notNull().defaultNow(),
    nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }).notNull().defaultNow(),
    attempts: integer('attempts').notNull().default(0),
    sentAt: timestamp('sent_at', { withTimezone: true }),
    recipients: integer('recipients'),
    failedAt: timestamp('failed_at', { withTimezone: true }),
    cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
  },
  (t) => [
    uniqueIndex('legal_notices_one_uq').on(t.versionId, t.targetTenantId, t.kind),
    index('legal_notices_due_idx')
      .on(t.nextAttemptAt)
      .where(sql`${t.sentAt} is null and ${t.failedAt} is null and ${t.cancelledAt} is null`),
    check('legal_notices_kind_ck', sql`${t.kind} in (${inList(LEGAL_NOTICE_KINDS)})`),
    check('legal_notices_roles_ck', sql`${t.roles} <@ array['owner', 'admin']::text[]`),
    check(
      'legal_notices_sent_ck',
      sql`(${t.sentAt} is null) = (${t.recipients} is null) and num_nonnulls(${t.sentAt}, ${t.failedAt}, ${t.cancelledAt}) <= 1`,
    ),
    check('legal_notices_attempts_ck', sql`${t.attempts} >= 0`),
  ],
);

/** Support access (DSH-06, UC-33; FEAT-063 §3): the areas an Owner can open to support. */
export const SUPPORT_AREAS = ['conversations', 'knowledge'] as const;
/** Grant lengths in hours (FEAT-063 D1). */
export const SUPPORT_HOURS = [1, 4, 24] as const;
/** Why a support session ended (FEAT-063 §3, D4). */
export const SUPPORT_END_REASONS = [
  'operator',
  'signed_out',
  'expired',
  'revoked',
  'idle',
] as const;

/**
 * Support access grants (FEAT-063 §4): an Owner's time-limited, read-only grant to support.
 * One live grant per tenant (advisory lock in `createGrant`); the first operator to open a
 * session binds it (D2) and their display name is copied here (D8), since the dashboard
 * zone has no read on `operators`.
 */
export const supportGrants = pgTable(
  'support_grants',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    areas: text('areas').array().notNull(),
    hours: integer('hours').notNull(),
    note: text('note'),
    grantedBy: uuid('granted_by').references(() => users.id, { onDelete: 'set null' }),
    grantedAt: timestamp('granted_at', { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    revokedBy: uuid('revoked_by').references(() => users.id, { onDelete: 'set null' }),
    operatorId: uuid('operator_id').references(() => operators.id, { onDelete: 'set null' }),
    operatorName: text('operator_name'),
  },
  (t) => [
    index('support_grants_tenant_granted_idx').on(t.tenantId, t.grantedAt.desc()),
    check(
      'support_grants_areas_ck',
      sql`cardinality(${t.areas}) between 1 and 2 and ${t.areas} <@ array[${inList(SUPPORT_AREAS)}]::text[]`,
    ),
    check('support_grants_hours_ck', sql`${t.hours} in (1, 4, 24)`),
    check('support_grants_note_ck', sql`${t.note} is null or length(${t.note}) <= 500`),
    check('support_grants_expiry_ck', sql`${t.expiresAt} > ${t.grantedAt}`),
    check('support_grants_revoked_ck', sql`${t.revokedBy} is null or ${t.revokedAt} is not null`),
  ],
);

/**
 * Support sessions (FEAT-063 §4, D4): one operator's use of a grant, tied to their console
 * session. `support_access_open()` checks the open row on every content row the operator reads.
 */
export const supportSessions = pgTable(
  'support_sessions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    grantId: uuid('grant_id')
      .notNull()
      .references(() => supportGrants.id, { onDelete: 'cascade' }),
    operatorId: uuid('operator_id')
      .notNull()
      .references(() => operators.id),
    operatorName: text('operator_name').notNull(),
    operatorSessionId: uuid('operator_session_id')
      .notNull()
      .references(() => operatorSessions.id, { onDelete: 'cascade' }),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).notNull().defaultNow(),
    endedAt: timestamp('ended_at', { withTimezone: true }),
    endReason: text('end_reason', { enum: SUPPORT_END_REASONS }),
  },
  (t) => [
    uniqueIndex('support_sessions_open_uq')
      .on(t.grantId, t.operatorId)
      .where(sql`ended_at is null`),
    index('support_sessions_grant_idx').on(t.tenantId, t.grantId),
    index('support_sessions_operator_open_idx')
      .on(t.operatorId)
      .where(sql`ended_at is null`),
    check(
      'support_sessions_end_ck',
      sql`(${t.endedAt} is null) = (${t.endReason} is null) and (${t.endReason} is null or ${t.endReason} in (${inList(SUPPORT_END_REASONS)}))`,
    ),
  ],
);

/** Ownership transfer states as stored; `expired` is computed from `expires_at` (FEAT-010 §4). */
export const TRANSFER_STATUSES = ['pending', 'accepted', 'declined', 'cancelled'] as const;
export const TRANSFER_CANCEL_REASONS = ['owner', 'member_changed', 'deletion', 'expired'] as const;

/**
 * Ownership transfers (AUTH-06, FEAT-010 §4, D1): one pending per tenant, 7 days to answer.
 * The role swap happens only in `ownership_swap()`.
 */
export const ownershipTransfers = pgTable(
  'ownership_transfers',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    fromUser: uuid('from_user')
      .notNull()
      .references(() => users.id),
    toUser: uuid('to_user')
      .notNull()
      .references(() => users.id),
    status: text('status', { enum: TRANSFER_STATUSES }).notNull().default('pending'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    answeredAt: timestamp('answered_at', { withTimezone: true }),
    cancelReason: text('cancel_reason', { enum: TRANSFER_CANCEL_REASONS }),
  },
  (t) => [
    uniqueIndex('ownership_transfers_pending_uq')
      .on(t.tenantId)
      .where(sql`status = 'pending'`),
    index('ownership_transfers_tenant_created_idx').on(t.tenantId, t.createdAt.desc()),
    check('ownership_transfers_status_ck', sql`${t.status} in (${inList(TRANSFER_STATUSES)})`),
    check(
      'ownership_transfers_cancel_ck',
      sql`(${t.status} = 'cancelled') = (${t.cancelReason} is not null) and (${t.cancelReason} is null or ${t.cancelReason} in (${inList(TRANSFER_CANCEL_REASONS)}))`,
    ),
    check('ownership_transfers_users_ck', sql`${t.fromUser} <> ${t.toUser}`),
    check('ownership_transfers_expiry_ck', sql`${t.expiresAt} > ${t.createdAt}`),
  ],
);

/**
 * The record of a purged tenant (AUTH-07, FEAT-010 §4, D16): platform data, **no PII** (no
 * name, slug, email or user ID) and no FK, since the tenant row is gone. Written only by
 * `tenant_purge()`.
 */
export const tenantDeletions = pgTable('tenant_deletions', {
  /** Not `tenant_id`: the row outlives the tenant and is not tenant-scoped (no RLS). */
  deletedTenantId: uuid('deleted_tenant_id').primaryKey(),
  requestedAt: timestamp('requested_at', { withTimezone: true }).notNull(),
  deleteAfter: timestamp('delete_after', { withTimezone: true }).notNull(),
  purgeStartedAt: timestamp('purge_started_at', { withTimezone: true }).notNull(),
  purgedAt: timestamp('purged_at', { withTimezone: true }).notNull().defaultNow(),
  chainSeq: bigint('chain_seq', { mode: 'number' }).notNull(),
  chainHash: text('chain_hash').notNull(),
  chainOk: boolean('chain_ok').notNull(),
  archiveKey: text('archive_key').notNull(),
  rows: jsonb('rows').$type<Record<string, number>>().notNull(),
  objects: jsonb('objects').$type<Record<string, number>>().notNull(),
});

export const DOWNGRADE_STATES = ['pending', 'applied', 'cancelled'] as const;
export const DOWNGRADE_APPLIED_BY = ['owner', 'scheduler'] as const;
export const PLAN_METRICS = ['conversations', 'pages', 'files', 'channels'] as const;

/**
 * A plan change over the target's limits (DSH-07, FEAT-067 §4, D4): pending for 7 days while
 * the Owner chooses what to keep (`keep_*` null = the default selection), then applied by the
 * Owner or the scheduler through `plan_downgrade_apply()`. One pending row per tenant.
 */
export const planDowngrades = pgTable(
  'plan_downgrades',
  {
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    id: uuid('id').primaryKey().defaultRandom(),
    fromPlan: text('from_plan', { enum: PLAN_TIERS }).notNull(),
    toPlan: text('to_plan', { enum: PLAN_TIERS }).notNull(),
    state: text('state', { enum: DOWNGRADE_STATES }).notNull().default('pending'),
    requestedBy: uuid('requested_by').references((): AnyPgColumn => operators.id, {
      onDelete: 'set null',
    }),
    requestedAt: timestamp('requested_at', { withTimezone: true }).notNull().defaultNow(),
    effectiveAt: timestamp('effective_at', { withTimezone: true }).notNull(),
    keepSourceIds: uuid('keep_source_ids').array(),
    keepChannelIds: uuid('keep_channel_ids').array(),
    chosenBy: uuid('chosen_by').references(() => users.id, { onDelete: 'set null' }),
    chosenAt: timestamp('chosen_at', { withTimezone: true }),
    appliedAt: timestamp('applied_at', { withTimezone: true }),
    appliedBy: text('applied_by', { enum: DOWNGRADE_APPLIED_BY }),
    pausedSources: integer('paused_sources'),
    pausedChannels: integer('paused_channels'),
    version: integer('version').notNull().default(1),
  },
  (t) => [
    uniqueIndex('plan_downgrades_pending_uq')
      .on(t.tenantId)
      .where(sql`state = 'pending'`),
    uniqueIndex('plan_downgrades_tenant_id_uq').on(t.tenantId, t.id),
    index('plan_downgrades_due_idx')
      .on(t.effectiveAt)
      .where(sql`state = 'pending'`),
    check('plan_downgrades_state_ck', sql`${t.state} in (${inList(DOWNGRADE_STATES)})`),
    check(
      'plan_downgrades_plans_ck',
      sql`${t.fromPlan} in (${inList(PLAN_TIERS)}) and ${t.toPlan} in (${inList(PLAN_TIERS)}) and ${t.fromPlan} <> ${t.toPlan}`,
    ),
    check(
      'plan_downgrades_applied_ck',
      sql`(${t.state} = 'applied') = (${t.appliedAt} is not null and ${t.appliedBy} is not null and ${t.pausedSources} is not null and ${t.pausedChannels} is not null) and (${t.appliedBy} is null or ${t.appliedBy} in (${inList(DOWNGRADE_APPLIED_BY)}))`,
    ),
    check(
      'plan_downgrades_chosen_ck',
      sql`(${t.chosenAt} is null) = (${t.keepSourceIds} is null) and (${t.keepSourceIds} is null) = (${t.keepChannelIds} is null)`,
    ),
    check('plan_downgrades_effective_ck', sql`${t.effectiveAt} >= ${t.requestedAt}`),
  ],
);

/**
 * Usage alerts already sent (DSH-08, FEAT-067 §4, D8): one row per metric, level and period
 * (`YYYY-MM` for conversations, `stock` otherwise; stock rows are deleted when usage falls
 * back below the level). Written only by `plan_usage_sweep()`.
 */
export const planUsageAlerts = pgTable(
  'plan_usage_alerts',
  {
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    metric: text('metric', { enum: PLAN_METRICS }).notNull(),
    level: smallint('level').notNull(),
    period: text('period').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.metric, t.level, t.period] }),
    check('plan_usage_alerts_metric_ck', sql`${t.metric} in (${inList(PLAN_METRICS)})`),
    check('plan_usage_alerts_level_ck', sql`${t.level} in (80, 100)`),
    check(
      'plan_usage_alerts_period_ck',
      sql`${t.period} = 'stock' or ${t.period} ~ '^[0-9]{4}-[0-9]{2}$'`,
    ),
  ],
);

export const TENANT_SCOPED_TABLES = [
  'tenants',
  'conversations',
  'messages',
  'outbox',
  'audit_entries',
  'audit_heads',
  'audit_pii',
  'business_profiles',
  'holidays',
  'assistant_settings',
  'facts',
  'fact_versions',
  'kb_chunks',
  'kb_sources',
  'kb_source_pages',
  'kb_staged_facts',
  'memberships',
  'terms_acceptances',
  'usage_events',
  'coaching_sessions',
  'coaching_messages',
  'corrections',
  'widget_settings',
  'wording_versions',
  'privacy_settings',
  'channel_connections',
  'boundary_rules',
  'onboarding_progress',
  'invitations',
  'conversation_owners',
  'notification_prefs',
  'notifications',
  'escalations',
  'escalation_routing',
  'suggestions',
  'contacts',
  'consents',
  'leads',
  'lead_settings',
  'approvals',
  'used_link_nonces',
  'email_settings',
  'inbound_events',
  'email_messages',
  'email_threads',
  'message_deliveries',
  'email_attachments',
  'telegram_settings',
  'telegram_chats',
  'telegram_alert_links',
  'contact_identities',
  'contact_merges',
  'handoff_links',
  'conversation_summaries',
  'visitor_events',
  'visitor_tracking_choices',
  'dsr_requests',
  'retention_settings',
  'tenant_exports',
  'support_grants',
  'support_sessions',
  'ownership_transfers',
  'plan_downgrades',
  'plan_usage_alerts',
] as const;
