import { z } from 'zod';
import { isEmail, LEAD_FIELD_KEYS, normaliseSgPhone } from './lead-check.js';
import {
  AUDIT_ACTOR_TYPES,
  AUDIT_BREAK_REASONS,
  AUDIT_GROUP_KEYS,
  AUDIT_PAGE_MAX,
  type AuditGroupKey,
} from './audit.js';

export * from './lead-check.js';
export * from './signals.js';

// ---- Shared shapes ---------------------------------------------------------------

/** Values triage read from the visitor's message, already validated; the form shows them for the visitor to confirm (FEAT-049 §3). */
export const LeadPrefill = z.object({
  name: z.string().optional(),
  phone: z.string().optional(),
  email: z.string().optional(),
});
export type LeadPrefill = z.infer<typeof LeadPrefill>;

/** One quote line (FEAT-055 §3): a product fact's, or one the approver added (`factId` null). */
export const ApprovalLine = z
  .object({
    factId: z.uuid().nullable(),
    factVersion: z.number().int().nullable(),
    label: z.string().trim().min(1).max(120),
    unit: z.string().max(40).nullable(),
    quantity: z.number().int().min(1).max(100_000),
    unitPriceCents: z.number().int().min(0).max(100_000_000),
  })
  .strict();
export type ApprovalLine = z.infer<typeof ApprovalLine>;
/** Integer cents, from `totalsOf` (`@kaki/contracts/quote`). */
export const ApprovalTotals = z.object({
  subtotalCents: z.number().int(),
  discountCents: z.number().int(),
  totalCents: z.number().int(),
  gst: z.enum(['inclusive', 'exclusive', 'none']),
});
export type ApprovalTotals = z.infer<typeof ApprovalTotals>;

/**
 * A widget card on a message (SCR-WGT-003; FEAT-049 §3, D1). FEAT-055 adds `quote`: an
 * approved quote, built in code from the approver's values (D2); the body carries the same
 * text for other channels.
 */
export const MessageCard = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('consent'), prefill: LeadPrefill }),
  z.object({ kind: z.literal('lead_form'), consentId: z.uuid(), prefill: LeadPrefill }),
  z.object({
    kind: z.literal('quote'),
    approvalId: z.uuid(),
    lines: z.array(ApprovalLine).max(20),
    discountPct: z.number().int().min(0).max(100),
    totals: ApprovalTotals,
    note: z.string().max(500),
  }),
  /**
   * The consent-withdrawal confirm card (LED-07; FEAT-051 §3): `offers` = the contact's latest
   * marketing answer is agreed, so the card also offers "Just stop offers" (D1).
   */
  z.object({ kind: z.literal('withdraw'), offers: z.boolean() }),
  /** "Where would you like to continue?" (CHN-07; FEAT-038 §3): only the business's live channels. */
  z.object({ kind: z.literal('handoff'), telegram: z.boolean(), email: z.boolean() }),
  /**
   * On the `handoff_moved` notice (FEAT-038 §5.5): the chat continues on `channel`. `url` opens
   * the business's bot (Telegram); `sentTo` is the masked address (email).
   */
  z.object({
    kind: z.literal('moved'),
    channel: z.enum(['telegram', 'email']),
    url: z.url().nullable(),
    sentTo: z.string().max(260).nullable(),
  }),
]);
export type MessageCard = z.infer<typeof MessageCard>;

export const MessageAuthor = z.enum(['visitor', 'agent', 'staff', 'system']);

/** Where a conversation happens (FEAT-036 §3). */
export const ConversationChannel = z.enum(['widget', 'email', 'telegram']);
export type ConversationChannel = z.infer<typeof ConversationChannel>;

/**
 * A staff, agent or system message's delivery on an adapter channel (NFR-17; FEAT-036 §3):
 * `sending` until the channel accepts it, `failed` after a bounce, a rejection or 24 hours.
 */
export const MessageDelivery = z.object({
  status: z.enum(['sending', 'sent', 'failed']),
  /** `blocked`: the customer blocked the Telegram bot (FEAT-037 §5.4). */
  failedReason: z.enum(['bounced', 'rejected', 'timed_out', 'blocked']).nullable(),
  sentAt: z.iso.datetime({ offset: true }).nullable(),
});
export type MessageDelivery = z.infer<typeof MessageDelivery>;

/** An inbound email's attachment (CHN-04, KB-11; FEAT-036 §3): staff download a `clean` one. */
export const MessageAttachment = z.object({
  id: z.uuid(),
  name: z.string(),
  contentType: z.string().nullable(),
  size: z.number().int().min(0),
  status: z.enum(['scanning', 'clean', 'rejected']),
  rejectReason: z
    .enum(['unsupported_type', 'too_large', 'malware', 'encrypted', 'too_many'])
    .nullable(),
});
export type MessageAttachment = z.infer<typeof MessageAttachment>;

export const Message = z.object({
  id: z.uuid(),
  conversationId: z.uuid(),
  seq: z.number().int(),
  author: MessageAuthor,
  body: z.string(),
  /** The visitor message an agent or system reply answers (groups SSE segments). */
  inReplyTo: z.uuid().nullable(),
  /** The AI disclosure carried by the first agent or system message (AGT-11). */
  disclosure: z.string().nullable(),
  /** A system notice shown with this message, server-rendered (AGT-09 after hours, FEAT-023). */
  notice: z.string().nullable(),
  /**
   * What the notice is (FEAT-025): `chat_ended` closes the widget's composer; `staff_joined`
   * and `staff_left` mark a take-over and hand-back (FEAT-043); `escalated` is the visitor's
   * "I've asked the team to join" notice (FEAT-044); `lead_captured` confirms the visitor's
   * details reached the team (FEAT-049). FEAT-055 adds `approval_waiting` (the team is
   * checking a request), `approval_rejected` and `approval_expired`. FEAT-051 adds
   * `consent_withdrawn` (the visitor's withdrawal is recorded).
   */
  noticeKind: z
    .enum([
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
      // FEAT-071: the visitor is sending faster than the per-conversation limit (GOV-13).
      'rate_limited',
    ])
    .nullable(),
  /** A consent or lead-form card under an agent reply (FEAT-049); absent or null: none. */
  card: MessageCard.nullable().optional(),
  /**
   * The visitor-facing name on staff messages and staff notices, snapshotted at take-over
   * (FEAT-043 D3): the display name only, never an email; null otherwise or without one.
   */
  authorName: z.string().nullable(),
  /** The reply's language as the agent decided it (FEAT-033): sets the widget's chrome locale. Null on visitor and staff messages. */
  language: z.enum(['en', 'zh']).nullable(),
  /** The delivery on an adapter channel (FEAT-036); absent or null for the widget and visitor rows. */
  delivery: MessageDelivery.nullable().optional(),
  /** An inbound email's attachments (FEAT-036); absent: none. */
  attachments: z.array(MessageAttachment).optional(),
  createdAt: z.iso.datetime({ offset: true }),
});
export type Message = z.infer<typeof Message>;

/** The INB-08 lifecycle states; `ai` is "AI handling" (FEAT-042 D1). */
export const ConversationStatus = z.enum([
  'ai',
  'escalated',
  'human',
  'waiting_approval',
  'closed',
]);
export type ConversationStatus = z.infer<typeof ConversationStatus>;
/** Why a conversation closed (FEAT-042 §3). */
export const CloseReason = z.enum(['staff', 'inactive', 'visitor', 'abuse']);
export type CloseReason = z.infer<typeof CloseReason>;

/** What started an escalation (INB-05, CHN-13; FEAT-044 §3). */
export const EscalationSource = z.enum([
  'visitor_button',
  'visitor_asked',
  'unverified',
  'approval_sla',
  'data_request',
  'reply_cap',
  'delivery_failed',
]);
export type EscalationSource = z.infer<typeof EscalationSource>;

/** The open escalation on a conversation (FEAT-044 §3); its assignee's staff-facing name. */
export const OpenEscalation = z.object({
  id: z.uuid(),
  assignee: z.object({ userId: z.uuid(), name: z.string() }).nullable(),
  since: z.iso.datetime({ offset: true }),
  source: EscalationSource,
  urgent: z.boolean(),
  afterHours: z.boolean(),
  reminders: z.number().int().min(0),
});
export type OpenEscalation = z.infer<typeof OpenEscalation>;

export const ConversationSummary = z.object({
  id: z.uuid(),
  channel: ConversationChannel,
  /** The email thread's subject (FEAT-036); null on other channels. */
  subject: z.string().nullable().optional(),
  status: ConversationStatus,
  lastMessageAt: z.iso.datetime({ offset: true }),
  lastMessage: z.string().nullable(),
  /** When the conversation was first flagged for staff, and why (AGT-13, FEAT-025). */
  flaggedAt: z.iso.datetime({ offset: true }).nullable(),
  flagReasons: z.array(z.enum(['abuse', 'crisis'])),
  closeReason: CloseReason.nullable(),
  closedAt: z.iso.datetime({ offset: true }).nullable(),
  /** Who has taken it over (INB-09; FEAT-043): the staff-facing name. Null: nobody. */
  owner: z.object({ userId: z.uuid(), name: z.string() }).nullable(),
  /** The open escalation (INB-05; FEAT-044); null when there is none. */
  escalation: OpenEscalation.nullable(),
});
export type ConversationSummary = z.infer<typeof ConversationSummary>;

export const ErrorBody = z.object({ error: z.string(), message: z.string() });

// ---- Lead capture shapes the widget config carries (FEAT-049 §3; routes at the end) -----

export const LeadFieldKey = z.enum(LEAD_FIELD_KEYS);
export type LeadFieldKey = z.infer<typeof LeadFieldKey>;
export const LeadFieldMode = z.enum(['off', 'optional', 'required']);
export type LeadFieldMode = z.infer<typeof LeadFieldMode>;
export const LeadFieldSetting = z.object({ key: LeadFieldKey, mode: LeadFieldMode });
export type LeadFieldSetting = z.infer<typeof LeadFieldSetting>;

/** Every key once, in `LeadFieldKey` order; phone and email must not both be off (D6). */
export const LeadFields = z
  .array(LeadFieldSetting)
  .length(LEAD_FIELD_KEYS.length)
  .superRefine((fields, ctx) => {
    if (fields.some((f, i) => f.key !== LEAD_FIELD_KEYS[i]))
      ctx.addIssue({ code: 'custom', message: 'order' });
    const off = (k: string) => fields.find((f) => f.key === k)?.mode === 'off';
    if (off('phone') && off('email')) ctx.addIssue({ code: 'custom', message: 'phone_or_email' });
  });
export type LeadFields = z.infer<typeof LeadFields>;

/**
 * What the visitor typed; '' means left empty. Formats and required fields are checked by
 * `checkLead` against the business's settings, so a 422 can name each field.
 */
export const LeadInput = z.strictObject({
  name: z.string().max(1000).default(''),
  phone: z.string().max(1000).default(''),
  email: z.string().max(1000).default(''),
  need: z.string().max(4000).default(''),
  budget: z.string().max(1000).default(''),
  preferredTime: z.string().max(1000).default(''),
});
export type LeadInput = z.infer<typeof LeadInput>;

const VisitorText = z.object({ en: z.string(), zh: z.string() });

/** In `WidgetConfigResponse`: null when no purpose statement is saved (fail closed, LED-02). */
export const LeadCaptureConfig = z.object({
  purpose: z.object({ wordingId: z.uuid(), text: VisitorText }),
  /** CONSENT_PROMPT, resolved per locale. */
  prompt: VisitorText,
  /** Null: the business doesn't ask (D3). */
  marketing: z.object({ wordingId: z.uuid(), text: VisitorText }).nullable(),
  /** The enabled fields, in order. */
  fields: z.array(LeadFieldSetting.extend({ mode: z.enum(['optional', 'required']) })),
});
export type LeadCaptureConfig = z.infer<typeof LeadCaptureConfig>;

// ---- Widget API (api role; ADR-016 decision 6) -----------------------------------

/** A colour as `#rrggbb`, lower-cased on parse (FEAT-032 §3). */
export const Hex = z
  .string()
  .regex(/^#[0-9a-fA-F]{6}$/)
  .transform((h) => h.toLowerCase());
export const FontChoice = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('site') }).strict(),
  z.object({ kind: z.literal('system') }).strict(),
  z
    .object({
      kind: z.literal('custom'),
      family: z
        .string()
        .trim()
        .min(1)
        .max(100)
        .regex(/^[\w \-,'"]+$/),
    })
    .strict(),
]);
export type FontChoice = z.infer<typeof FontChoice>;
/** The owner's overrides; an absent key follows the site (CHN-14, D5: clamped too). */
export const ThemeOverrides = z
  .object({
    accent: Hex.optional(),
    font: FontChoice.optional(),
    radius: z.int().min(0).max(20).optional(),
    scheme: z.enum(['light', 'dark']).optional(),
  })
  .strict();
export type ThemeOverrides = z.infer<typeof ThemeOverrides>;
/** What the server-side detection found on the tenant's site (ADR-016 decision 5). */
export const DetectedTheme = z.object({
  accent: Hex.nullable(),
  font: z.string().max(200).nullable(),
  radius: z.number().min(0).nullable(),
  scheme: z.enum(['light', 'dark']),
  url: z.string(),
  detectedAt: z.iso.datetime({ offset: true }),
});
export type DetectedTheme = z.infer<typeof DetectedTheme>;
export const WidgetPosition = z.enum(['right', 'left']);
export type WidgetPosition = z.infer<typeof WidgetPosition>;
export const WidgetTheme = z.object({
  position: WidgetPosition,
  overrides: ThemeOverrides,
  detected: DetectedTheme.nullable(),
  logoUrl: z.url().nullable(),
});
export type WidgetTheme = z.infer<typeof WidgetTheme>;

export const WidgetConfigQuery = z.object({ key: z.string().min(1).max(100) });
// ---- Web context (AGT-05, CHN-03; FEAT-029 §3) -----------------------------------

/** Stored as two booleans on `widget_settings` (FEAT-029 §4): off, on, or consent mode (D8). */
export const TrackingMode = z.enum(['off', 'on', 'consent']);
export type TrackingMode = z.infer<typeof TrackingMode>;
/** A page path only: no origin, query or fragment (FEAT-029 §5.2). */
export const PagePath = z.string().trim().min(1).max(512).regex(/^\//);
export const Utm = z
  .object({
    source: z.string().max(100).optional(),
    medium: z.string().max(100).optional(),
    campaign: z.string().max(100).optional(),
    term: z.string().max(100).optional(),
    content: z.string().max(100).optional(),
  })
  .strict();
export type Utm = z.infer<typeof Utm>;
export const TrackEvent = z.discriminatedUnion('type', [
  z
    .object({
      type: z.literal('view'),
      id: z.uuid(),
      sessionId: z.uuid(),
      path: PagePath,
      /** The external referrer's host only. */
      referrer: z.string().max(253).optional(),
      utm: Utm.optional(),
      at: z.iso.datetime({ offset: true }),
    })
    .strict(),
  z
    .object({
      type: z.literal('engage'),
      id: z.uuid(),
      dwellMs: z.number().int().min(0).max(86_400_000),
      scroll: z.number().int().min(0).max(100),
    })
    .strict(),
]);
export type TrackEvent = z.infer<typeof TrackEvent>;
/** `POST /widget/v1/events`: the token travels in the body because `sendBeacon` can't set headers. */
export const TrackBody = z
  .object({ token: z.string().max(2048), events: z.array(TrackEvent).min(1).max(20) })
  .strict();
export type TrackBody = z.infer<typeof TrackBody>;
/** The tracking prompt's wording version, stored with the visitor's answer (PDPA evidence). */
export const TRACKING_PROMPT_VERSION = 'tracking-v1';
/** `POST /widget/v1/tracking-choice` (consent mode only). */
export const TrackingChoiceBody = z.object({ choice: z.enum(['accepted', 'declined']) }).strict();
export type TrackingChoiceBody = z.infer<typeof TrackingChoiceBody>;
/** `PUT /api/v1/widget/tracking`. */
export const WidgetTrackingBody = z.object({ mode: TrackingMode }).strict();
export type WidgetTrackingBody = z.infer<typeof WidgetTrackingBody>;
/** The sidebar's Intent block (INB-04): what this conversation may use (FEAT-029 §5.5, §5.7). */
export const WebContext = z.object({
  /** `page_only` when tracking is off or not consented. */
  scope: z.enum(['full', 'page_only']),
  /** The latest visitor message's page. */
  currentPage: PagePath.nullable(),
  viewed: z
    .array(
      z.object({ path: PagePath, dwellMs: z.number().int(), at: z.iso.datetime({ offset: true }) }),
    )
    .max(10),
  source: z.object({ utm: Utm.nullable(), referrer: z.string().nullable() }).nullable(),
  returning: z.boolean(),
});
export type WebContext = z.infer<typeof WebContext>;

export const WidgetConfigResponse = z.object({
  token: z.string(),
  visitorId: z.uuid(),
  /** Base URL of the realtime role, for the SSE stream. */
  realtimeUrl: z.url(),
  /** Lazy panel chunk to load on first open. */
  panelUrl: z.url(),
  /** The tenant's assistant name, or "Assistant" (FEAT-024). */
  botName: z.string(),
  /** The empty-chat greeting per panel language, already resolved to the default (FEAT-024). */
  greeting: z.object({ en: z.string(), zh: z.string() }),
  /** The widget's look: position, overrides, stored detection, logo (FEAT-032). */
  theme: WidgetTheme,
  /** The tenant's privacy notice (GOV-14; FEAT-058): its own https link, the hosted template page, or null (no link). */
  privacyNoticeUrl: z.url().nullable(),
  /** Visitor controls (CHN-13): `talkToPerson` is on whenever the widget is live and the AI not paused (FEAT-044). */
  controls: z.object({ talkToPerson: z.boolean() }),
  /**
   * Whether the widget channel is live (ONB-10; FEAT-034). Offline: `hidden` → the loader
   * doesn't mount; `message` → the panel shows the resolved text and the business contacts.
   */
  availability: z.discriminatedUnion('live', [
    z.object({ live: z.literal(true) }),
    z.object({
      live: z.literal(false),
      mode: z.enum(['hidden', 'message']),
      message: z.object({ en: z.string(), zh: z.string() }),
      contact: z.object({ email: z.string().nullable(), phone: z.string().nullable() }),
    }),
  ]),
  /**
   * Lead capture (LED-01, LED-02; FEAT-049): the purpose and marketing wordings and fields for
   * the consent card and form; null without a saved purpose statement. Also sent while not live
   * or paused, for the fallback contact form.
   */
  leadCapture: LeadCaptureConfig.nullable().default(null),
  /** Kill switch (GOV-08; FEAT-057): null while the AI runs. Paused → the panel shows this notice above the composer. */
  aiPaused: z
    .object({
      message: z.object({ en: z.string(), zh: z.string() }),
      contact: z.object({ email: z.string().nullable(), phone: z.string().nullable() }),
    })
    .nullable(),
  /**
   * Continue elsewhere (CHN-07; FEAT-038 §3): Telegram is connected, live and has a bot
   * username; email is connected and live.
   */
  handoff: z
    .object({ telegram: z.boolean(), email: z.boolean() })
    .default({ telegram: false, email: false }),
  /** Page tracking (CHN-03; FEAT-029 §3): `consent` → the tracker waits for the panel's prompt. */
  tracking: z.object({ mode: TrackingMode }).default({ mode: 'off' }),
});
export type WidgetConfigResponse = z.infer<typeof WidgetConfigResponse>;

export const CreateConversationResponse = z.object({ conversationId: z.uuid() });

export const SendMessageBody = z.object({
  text: z.string().trim().min(1).max(4000),
  clientMessageId: z.string().min(8).max(64),
  /** The page the visitor is on, path only (FEAT-029 §3); stored on the message in every mode. */
  page: PagePath.optional(),
});
export const SendMessageResponse = z.object({ message: Message });

// ---- Widget API: visitor controls (CHN-13; FEAT-033 §3) ---------------------------

/** `POST /widget/v1/conversations/:id/end`: idempotent, the conversation is closed. */
export const EndConversationResponse = z.object({ status: z.literal('closed') });
export type EndConversationResponse = z.infer<typeof EndConversationResponse>;

// ---- Dashboard API (api role) ----------------------------------------------------

export const Role = z.enum(['owner', 'admin', 'agent']);
export type Role = z.infer<typeof Role>;

/** The signed-in user; role and tenant are null until they have a workspace (FEAT-005 D10). */
export const Me = z.object({
  /** `displayName` is the profile name (AUTH-05; FEAT-008), null until set. */
  user: z.object({ id: z.uuid(), email: z.string(), displayName: z.string().nullable() }),
  role: Role.nullable(),
  tenant: z
    .object({
      id: z.uuid(),
      name: z.string(),
      /** FEAT-010: `deleting` while the business is scheduled for deletion (AUTH-07). */
      status: z.enum(['active', 'suspended', 'deleting']),
      /** FEAT-010 §3: the schedule while `deleting`; null otherwise. */
      deletion: z
        .object({
          requestedAt: z.iso.datetime({ offset: true }),
          deleteAfter: z.iso.datetime({ offset: true }),
        })
        .nullable()
        .default(null),
      /** FEAT-067 §3: the plan for banner 2 on every page (DSH-07). */
      plan: z
        .object({
          tier: z.enum(['starter', 'growth', 'pro']),
          state: z.enum(['trial', 'trial_ended', 'assigned']),
          trialEndsAt: z.iso.datetime({ offset: true }).nullable(),
          pending: z
            .object({
              to: z.enum(['starter', 'growth', 'pro']),
              effectiveAt: z.iso.datetime({ offset: true }),
            })
            .nullable(),
        })
        .nullable()
        .default(null),
    })
    .nullable(),
  /** Owner, Admin, or an Agent with the Owner's grant (D3; FEAT-007 §3). FEAT-055 reads it. */
  canApprove: z.boolean(),
  /** Owner or Admin: may take a conversation from its owner (FEAT-043 D1). */
  canReassign: z.boolean(),
  /**
   * A live support-access grant, for every member's banner (FEAT-063 §3, D7); `inUse` while
   * an operator's session is open and not idle. Null when none is live.
   */
  supportAccess: z
    .object({
      areas: z.array(z.enum(['conversations', 'knowledge'])),
      expiresAt: z.iso.datetime({ offset: true }),
      inUse: z.boolean(),
    })
    .nullable()
    .default(null),
  /** FEAT-010 §3: a pending ownership transfer to this member in this workspace (Home notice). */
  incomingTransfer: z
    .object({
      id: z.uuid(),
      fromName: z.string().nullable(),
      expiresAt: z.iso.datetime({ offset: true }),
    })
    .nullable()
    .default(null),
});
export type Me = z.infer<typeof Me>;

// ---- Dashboard API: sign-in and workspaces (FEAT-005 design §3) ---------------------

export const TermsDocument = z.enum(['tos', 'aup', 'dpa']);
export type TermsDocument = z.infer<typeof TermsDocument>;

export const AuthOptions = z.object({
  /** Whether "Continue with Google" is offered (GOOGLE_CLIENT_ID is set). */
  google: z.boolean(),
  /** The documents a new Owner accepts, at their current versions (AUTH-08). */
  terms: z.array(z.object({ document: TermsDocument, title: z.string(), version: z.string() })),
});
export type AuthOptions = z.infer<typeof AuthOptions>;

export const MagicLinkRequest = z.object({
  email: z.string().trim().toLowerCase().max(254).pipe(z.email()),
  /** An invitation token from SCR-APP-004: the link then joins it on verify (FEAT-007 D4). */
  invitation: z.string().max(100).optional(),
  /** An approval link's token from the `/approve` landing: verify hands it back (FEAT-056 D1). */
  approvalLink: z.string().max(1000).optional(),
});
/** The same for every well-formed address (AUTH-01); `delayed` when email is slow (UC-01 2c). */
export const MagicLinkResponse = z.object({ delayed: z.boolean() });

export const MagicLinkVerifyBody = z.object({ token: z.string().max(100) });
/**
 * Where the dashboard goes next. FEAT-006: `mfa` (the code challenge), `mfa-enrol` (forced
 * enrolment) and `reauthed` (a re-auth link was confirmed; "go back to your tab").
 */
export const MagicLinkVerifyResponse = z.object({
  next: z.enum(['app', 'create-workspace', 'mfa', 'mfa-enrol', 'reauthed']),
  /** Only for a sign-in link requested from an approval link's landing (FEAT-056 D1). */
  approvalLink: z.string().optional(),
});
export type MagicLinkVerifyResponse = z.infer<typeof MagicLinkVerifyResponse>;

export const CreateWorkspaceBody = z.object({
  businessName: z.string().trim().min(1).max(120),
  /** The versions the user was shown and agreed to (AUTH-08). */
  accepted: z.object({
    tos: z.string().min(1).max(40),
    aup: z.string().min(1).max(40),
    dpa: z.string().min(1).max(40),
  }),
});
export type CreateWorkspaceBody = z.infer<typeof CreateWorkspaceBody>;
export const CreateWorkspaceResponse = z.object({
  tenant: z.object({ id: z.uuid(), name: z.string(), status: z.enum(['active', 'suspended']) }),
});

// ---- Dashboard API: facts (KB-07; FEAT-022 §3.2, FEAT-011 §3) -----------------------

export const FactStatus = z.enum([
  'needs_review',
  'approved',
  'rejected',
  'conflicted',
  'disabled',
]);
export type FactStatus = z.infer<typeof FactStatus>;
export const GstTreatment = z.enum(['inclusive', 'exclusive', 'unknown']);

/** SGD as typed: dollars with up to two decimals, like 55 or 55.00. */
export const Money = z
  .string()
  .trim()
  .regex(/^\d{1,7}(\.\d{1,2})?$/, 'Enter the price in dollars and cents, like 55.00');

const optionalText = (max: number) =>
  z.preprocess(
    (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
    z.string().trim().max(max).optional(),
  );

export const ProductValueInput = z.object({
  name: z.string().trim().min(1).max(200),
  price: Money,
  unit: optionalText(60),
});
export const FaqValueInput = z.object({
  question: z.string().trim().min(1).max(300),
  answer: z.string().trim().min(1).max(2000),
});
export const PolicyKind = z.enum(['refund', 'delivery', 'booking', 'payment', 'other']);
export type PolicyKind = z.infer<typeof PolicyKind>;
export const PolicyValueInput = z.object({
  kind: PolicyKind,
  title: z.string().trim().min(1).max(120),
  details: z.string().trim().min(1).max(2000),
});
export const PromotionValueInput = z.object({
  title: z.string().trim().min(1).max(120),
  details: z.string().trim().min(1).max(2000),
  price: z.preprocess(
    (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
    Money.optional(),
  ),
});
/** Manual entries: the owner always chooses the GST treatment of a price (KB-15). */
export const ManualGstTreatment = z.enum(['inclusive', 'exclusive']);

/** A calendar day in Singapore, `YYYY-MM-DD` (FEAT-011 D3); a real day, not 2026-02-30. */
export const SgDate = z.string().refine((s) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return false;
  const t = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return t.toISOString().slice(0, 10) === s;
}, 'Enter a date like 2026-10-31');

export const FactType = z.enum(['product', 'faq', 'policy', 'promotion']);
export type FactType = z.infer<typeof FactType>;

const promotionRules = (
  b: {
    value: { price?: string | undefined };
    gstTreatment?: unknown;
    validFrom?: string | null | undefined;
    validUntil?: string | undefined;
  },
  ctx: z.RefinementCtx,
) => {
  if (b.value.price !== undefined && !b.gstTreatment)
    ctx.addIssue({
      code: 'custom',
      path: ['gstTreatment'],
      message: 'Choose whether the price includes GST',
    });
  if (b.value.price === undefined && b.gstTreatment)
    ctx.addIssue({
      code: 'custom',
      path: ['gstTreatment'],
      message: 'A promotion without a price has no GST treatment',
    });
  if (b.validFrom && b.validUntil && b.validFrom > b.validUntil)
    ctx.addIssue({
      code: 'custom',
      path: ['validUntil'],
      message: 'The end date must be on or after the start date',
    });
};

export const CreateFactBody = z.discriminatedUnion('type', [
  z
    .object({
      type: z.literal('product'),
      value: ProductValueInput,
      gstTreatment: ManualGstTreatment,
    })
    .strict(),
  z
    .object({
      type: z.literal('faq'),
      value: FaqValueInput,
      gstTreatment: z.null().optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal('policy'),
      value: PolicyValueInput,
      gstTreatment: z.null().optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal('promotion'),
      value: PromotionValueInput,
      gstTreatment: ManualGstTreatment.nullable().optional(),
      validFrom: SgDate.nullable().optional(),
      validUntil: SgDate,
    })
    .strict()
    .superRefine(promotionRules),
]);
export type CreateFactBody = z.infer<typeof CreateFactBody>;

/** `value` is checked against the fact's own type by the route; validity is for promotions. */
export const UpdateFactBody = z
  .object({
    version: z.int().min(1),
    value: z.record(z.string(), z.unknown()).optional(),
    gstTreatment: ManualGstTreatment.optional(),
    validFrom: SgDate.nullable().optional(),
    validUntil: SgDate.optional(),
    status: z.enum(['approved', 'disabled']).optional(),
  })
  .strict()
  .refine(
    (b) =>
      b.value !== undefined ||
      b.gstTreatment !== undefined ||
      b.validFrom !== undefined ||
      b.validUntil !== undefined ||
      b.status !== undefined,
    { message: 'Nothing to change' },
  );
export type UpdateFactBody = z.infer<typeof UpdateFactBody>;

const factBase = {
  id: z.uuid(),
  status: FactStatus,
  version: z.int(),
  source: z.string(),
  updatedAt: z.iso.datetime({ offset: true }),
  /** Promotions: the first and last day they run, in Singapore (null for other types). */
  validFrom: SgDate.nullable(),
  validUntil: SgDate.nullable(),
  /** Facts from a source (FEAT-012): its ID, the extractor's confidence, where it was found. */
  sourceId: z.uuid().nullable(),
  confidence: z.number().min(0).max(1).nullable(),
  provenance: z.lazy(() => Provenance).nullable(),
};
export const Fact = z.discriminatedUnion('type', [
  z.object({
    ...factBase,
    type: z.literal('product'),
    value: z.object({
      name: z.string(),
      price: Money,
      unit: z.string().optional(),
      /** From an imported spreadsheet (FEAT-016 D8): shown, never quoted (architecture Q6). */
      sku: z.string().optional(),
      stock: z.int().min(0).optional(),
      stockAsOf: z.string().optional(),
    }),
    gstTreatment: GstTreatment,
  }),
  z.object({
    ...factBase,
    type: z.literal('faq'),
    value: z.object({ question: z.string(), answer: z.string() }),
    gstTreatment: z.null(),
  }),
  z.object({
    ...factBase,
    type: z.literal('policy'),
    value: z.object({ kind: PolicyKind, title: z.string(), details: z.string() }),
    gstTreatment: z.null(),
  }),
  z.object({
    ...factBase,
    type: z.literal('promotion'),
    value: z.object({ title: z.string(), details: z.string(), price: Money.optional() }),
    gstTreatment: GstTreatment.nullable(),
  }),
]);
export type Fact = z.infer<typeof Fact>;

export const FactListQuery = z.object({
  status: FactStatus.optional(),
  type: FactType.optional(),
  /** Priced facts whose GST treatment needs review (KB-15). */
  gst: z.literal('unknown').optional(),
  /** The facts one source produced (FEAT-012 §3.2). */
  sourceId: z.uuid().optional(),
  q: z.string().trim().max(100).optional(),
  cursor: z.string().min(1).max(200).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
});
export type FactListQuery = z.infer<typeof FactListQuery>;
export const FactList = z.object({ facts: z.array(Fact), nextCursor: z.string().nullable() });
export const FactResponse = z.object({ fact: Fact });

// ---- Dashboard API: knowledge sources (KB-01, KB-12, KB-13; FEAT-012 §3) ------------

export const SourceKind = z.enum(['website', 'file', 'spreadsheet', 'chat']);
export const SourceStatus = z.enum(['queued', 'processing', 'ready', 'failed']);
export type SourceStatus = z.infer<typeof SourceStatus>;
/** `map`: waiting for the owner's column mapping (FEAT-016 D3); `import`: applying it. */
export const SourceStage = z.enum([
  'scan',
  'parse',
  'map',
  'import',
  'crawl',
  'extract',
  'promote',
]);
export const SourceFailure = z.enum([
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
  // Spreadsheets (FEAT-016 §3.1).
  'no_rows',
  'no_valid_rows',
  // Chat exports (FEAT-017 §3.1): not an export we can read (UC-11 2a), or no business message.
  'chat_format',
  'business_not_found',
]);
export type SourceFailure = z.infer<typeof SourceFailure>;
export const PageStatus = z.enum(['included', 'excluded', 'failed', 'skipped']);
export type PageStatus = z.infer<typeof PageStatus>;
export const PageReason = z.enum([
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
  // Spreadsheet rows (FEAT-016 §5.5).
  'empty_row',
  'no_name',
  'no_price',
  'bad_price',
  'not_sgd',
  'bad_stock',
  'too_long',
]);
export type PageReason = z.infer<typeof PageReason>;

/**
 * Where in a file a page is (FEAT-015 §3.1): its pages, slides, parts, or the image; or a
 * spreadsheet's row (FEAT-016), numbered as in the sheet; or a chat export's conversation
 * part (FEAT-017).
 */
export const FileLocation = z.object({
  unit: z.enum(['page', 'slide', 'part', 'image', 'row', 'chat']),
  number: z.int().min(1),
});
export type FileLocation = z.infer<typeof FileLocation>;

export const Provenance = z.object({
  sourceId: z.uuid(),
  /** A web page's URL, or a file page's locator (`page/3`, `slide/2`, `part/1`, `image/1`). */
  url: z.string(),
  title: z.string().nullable(),
  quote: z.string(),
  start: z.int().min(0),
  end: z.int().min(0),
  /** Set for facts from files. */
  location: FileLocation.nullable(),
});
export type Provenance = z.infer<typeof Provenance>;

export const FileType = z.enum([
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
]);
export type FileType = z.infer<typeof FileType>;

export const Source = z.object({
  id: z.uuid(),
  kind: SourceKind,
  status: SourceStatus,
  stage: SourceStage.nullable(),
  /** The domain, e.g. "kakibakery.sg", or the file's name. */
  name: z.string(),
  /** Websites only; null for files. */
  url: z.string().nullable(),
  domain: z.string().nullable(),
  subdomains: z.array(z.string()),
  pageLimit: z.int().nullable(),
  failure: SourceFailure.nullable(),
  /** Failed for a reason a retry can fix; files rejected by the safety checks can't be (D7). */
  retryable: z.boolean(),
  /** Files only (FEAT-015): `type` is what the bytes showed, null until the scan. */
  file: z
    .object({
      name: z.string(),
      sizeBytes: z.int(),
      type: FileType.nullable(),
      ocrPages: z.int(),
      scannedAt: z.iso.datetime({ offset: true }).nullable(),
    })
    .nullable(),
  /** Spreadsheets only (FEAT-016 §3.1), once the parse has read the sheet. */
  sheet: z.lazy(() => SheetLayout).nullable(),
  /** Chat exports only (FEAT-017 §3.1), once the parse has read and redacted the export. */
  chat: z.lazy(() => ChatSummary).nullable(),
  counts: z.object({
    pagesFound: z.int(),
    pagesIncluded: z.int(),
    pagesExcluded: z.int(),
    pagesFailed: z.int(),
    pagesSkipped: z.int(),
    pagesExtracted: z.int(),
    facts: z.int(),
    factsNeedingReview: z.int(),
  }),
  attestedAt: z.iso.datetime({ offset: true }).nullable(),
  createdAt: z.iso.datetime({ offset: true }),
  updatedAt: z.iso.datetime({ offset: true }),
  finishedAt: z.iso.datetime({ offset: true }).nullable(),
  version: z.int(),
});
export type Source = z.infer<typeof Source>;

export const SourcePage = z.object({
  id: z.uuid(),
  url: z.string(),
  title: z.string().nullable(),
  status: PageStatus,
  reason: PageReason.nullable(),
  httpStatus: z.int().nullable(),
  facts: z.int(),
  /** 0..1 when the page was read by OCR (FEAT-015). */
  ocrConfidence: z.number().min(0).max(1).nullable(),
  /** A spreadsheet row's cells, masked (FEAT-016); null for other pages. */
  cells: z.array(z.string()).nullable(),
});
export type SourcePage = z.infer<typeof SourcePage>;

/** The file names an upload may have (KB-02); the bytes decide what a file is (FEAT-015 D5). */
export const FILE_EXTENSIONS = ['.pdf', '.docx', '.pptx', '.txt', '.jpg', '.jpeg', '.png'] as const;
/** Spreadsheets imported row by row (KB-03; FEAT-016). */
export const SHEET_EXTENSIONS = ['.xlsx', '.csv'] as const;
/** Chat exports mined for suggested FAQs (KB-04; FEAT-017): WhatsApp .txt or .zip, Telegram .json. */
export const CHAT_EXTENSIONS = ['.txt', '.zip', '.json'] as const;
/** What `POST /kb/uploads` accepts: files, spreadsheets and chat exports share the upload path. */
export const UPLOAD_EXTENSIONS = [
  ...new Set([...FILE_EXTENSIONS, ...SHEET_EXTENSIONS, ...CHAT_EXTENSIONS]),
] as readonly string[];
/** KB-02: up to 25 MB each. */
export const MAX_FILE_BYTES = 25 * 1024 * 1024;
const FileName = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .refine((n) => !/[/\\\p{Cc}]/u.test(n), { message: 'Not a file name' });

const WebsiteSourceBody = z
  .object({
    kind: z.literal('website'),
    url: z.string().trim().min(1).max(2000),
    subdomains: z.array(z.string().trim().min(1).max(253)).max(20).optional(),
    attested: z.boolean().optional(),
  })
  .strict();
/**
 * An uploaded file becomes a source once its PUT is done (FEAT-015 §3.2, D2); a
 * spreadsheet the same way, with its own kind (FEAT-016 §3.2).
 */
const fileBody = <K extends 'file' | 'spreadsheet'>(kind: K) =>
  z
    .object({
      kind: z.literal(kind),
      uploadId: z.uuid(),
      fileName: FileName,
      /** As declared for the upload; the scan stores the object's real size. */
      sizeBytes: z.int().min(1),
    })
    .strict();
const FileSourceBody = fileBody('file');
const SpreadsheetSourceBody = fileBody('spreadsheet');
/**
 * A chat export (FEAT-017 §3.2): `fileName` is checked for its extension and never stored
 * (it usually names the customer); `businessNames` are how the business appears in the chat.
 */
const ChatSourceBody = z
  .object({
    kind: z.literal('chat'),
    uploadId: z.uuid(),
    fileName: FileName,
    sizeBytes: z.int().min(1),
    businessNames: z.array(z.string().trim().min(1).max(100)).min(1).max(5),
  })
  .strict();
/** `attested` is checked by the route, so a missing one gets its own error (UC-03 4b). */
export const CreateSourceBody = z.discriminatedUnion('kind', [
  WebsiteSourceBody,
  FileSourceBody,
  SpreadsheetSourceBody,
  ChatSourceBody,
]);
export type CreateSourceBody = z.infer<typeof CreateSourceBody>;

/** A presigned upload to the quarantine bucket (KB-11; FEAT-015 §3.2). */
export const UploadRequestBody = z
  .object({ fileName: FileName, sizeBytes: z.int().min(1) })
  .strict();
export type UploadRequestBody = z.infer<typeof UploadRequestBody>;
export const UploadTicket = z.object({
  uploadId: z.uuid(),
  url: z.string(),
  /** Headers the PUT must send as they are (the signed length). */
  headers: z.record(z.string(), z.string()),
  expiresAt: z.iso.datetime({ offset: true }),
});
export type UploadTicket = z.infer<typeof UploadTicket>;
export const RetrySourceBody = z.object({ version: z.int().min(1) }).strict();
export const SourceList = z.object({
  sources: z.array(Source),
  pageLimit: z.int(),
  /** How many file sources the plan holds, and the size limit (FEAT-015). */
  fileLimit: z.int(),
  maxFileBytes: z.int(),
});
export type SourceList = z.infer<typeof SourceList>;
export const SourceResponse = z.object({ source: Source });
export const SourceDetail = z.object({ source: Source, pages: z.array(SourcePage) });
export type SourceDetail = z.infer<typeof SourceDetail>;

// ---- Dashboard API: chat-history import (KB-04; FEAT-017 §3) ------------------------

export const ChatFormat = z.enum(['whatsapp', 'telegram']);
export type ChatFormat = z.infer<typeof ChatFormat>;
/** What the parse read and removed; counts only (NFR-11). */
export const ChatSummary = z.object({
  format: ChatFormat,
  from: SgDate,
  to: SgDate,
  messages: z.int(),
  messagesSkipped: z.int(),
  businessMessages: z.int(),
  conversations: z.int(),
  exchanges: z.int(),
  redacted: z.object({
    names: z.int(),
    phones: z.int(),
    emails: z.int(),
    ids: z.int(),
    addresses: z.int(),
  }),
  exportDeletedAt: z.iso.datetime({ offset: true }).nullable(),
});
export type ChatSummary = z.infer<typeof ChatSummary>;

// ---- Dashboard API: spreadsheet import (KB-03; FEAT-016 §3) -------------------------

/** The fields a column can map to; product and service both name the fact (§3.1). */
export const SheetField = z.enum(['product', 'service', 'price', 'unit', 'sku', 'stock']);
export type SheetField = z.infer<typeof SheetField>;
export const SHEET_FIELDS = SheetField.options;
/** Field → 0-based column index; checked against the sheet by the route (`bad_mapping`). */
export const ColumnMapping = z
  .object(
    Object.fromEntries(SHEET_FIELDS.map((f) => [f, z.int().min(0).max(49).optional()])) as Record<
      SheetField,
      z.ZodOptional<z.ZodInt>
    >,
  )
  .strict();
export type ColumnMapping = z.infer<typeof ColumnMapping>;
/** The import's GST choice (UC-10 step 4); `unknown` holds a registered tenant's prices back. */
export const SheetGst = GstTreatment;
export type SheetGst = z.infer<typeof SheetGst>;

export const SheetLayout = z.object({
  /** The worksheet read (XLSX); null for CSV. */
  name: z.string().nullable(),
  headerRow: z.int().min(1),
  rows: z.int().min(0),
  rowsSkipped: z.int().min(0),
  columns: z.array(z.object({ index: z.int(), header: z.string(), samples: z.array(z.string()) })),
  suggested: z.object({ columns: ColumnMapping, gst: SheetGst.nullable() }),
  mapping: z
    .object({
      columns: ColumnMapping,
      gst: SheetGst,
      confirmedAt: z.iso.datetime({ offset: true }),
    })
    .nullable(),
});
export type SheetLayout = z.infer<typeof SheetLayout>;

export const ImportBody = z.object({ mapping: ColumnMapping, gst: SheetGst }).strict();
export type ImportBody = z.infer<typeof ImportBody>;
export const ConfirmImportBody = ImportBody.extend({ version: z.int().min(1) }).strict();
export type ConfirmImportBody = z.infer<typeof ConfirmImportBody>;

export const PreviewRow = z.object({
  row: z.int(),
  cells: z.array(z.string()),
  reason: PageReason.nullable(),
  fact: z
    .object({
      name: z.string(),
      price: Money,
      unit: z.string().nullable(),
      sku: z.string().nullable(),
      stock: z.int().nullable(),
    })
    .nullable(),
  /** Disagrees with a fact the tenant has, or with another row (KB-06). */
  conflict: z.boolean(),
});
export type PreviewRow = z.infer<typeof PreviewRow>;
export const ImportPreview = z.object({
  rows: z.int(),
  importable: z.int(),
  rejected: z.int(),
  empty: z.int(),
  duplicates: z.int(),
  /** Rows the KB already has with the same value; not written again. */
  existing: z.int(),
  /** Importable rows that will be written conflicted. */
  conflicts: z.int(),
  /** Importable rows held back from visitors until their GST treatment is set (KB-15). */
  gstReview: z.int(),
  sample: z.array(PreviewRow),
  rejects: z.array(PreviewRow),
});
export type ImportPreview = z.infer<typeof ImportPreview>;

// ---- Dashboard API: fact review (KB-16; FEAT-013 §3) --------------------------------

/** "By source or by entity type" (KB-16). */
export const ReviewScopeQuery = z
  .object({ sourceId: z.uuid().optional(), type: FactType.optional() })
  .strict();
export type ReviewScopeQuery = z.infer<typeof ReviewScopeQuery>;
export const ReviewListQuery = ReviewScopeQuery.extend({
  cursor: z.string().min(1).max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});
export type ReviewListQuery = z.infer<typeof ReviewListQuery>;

/** The quote inside its page text, cut at words (FEAT-013 D6). Text, never HTML. */
export const Passage = z.object({ before: z.string(), quote: z.string(), after: z.string() });
export type Passage = z.infer<typeof Passage>;
const reviewExtras = {
  passage: Passage.nullable(),
  /** The source's domain, e.g. "kakibakery.sg"; null for facts without a source. */
  sourceName: z.string().nullable(),
  /** When the source finished reading. */
  sourceCapturedAt: z.iso.datetime({ offset: true }).nullable(),
};
const [productFact, faqFact, policyFact, promotionFact] = Fact.options;
export const ReviewFact = z.discriminatedUnion('type', [
  productFact.extend(reviewExtras),
  faqFact.extend(reviewExtras),
  policyFact.extend(reviewExtras),
  promotionFact.extend(reviewExtras),
]);
export type ReviewFact = z.infer<typeof ReviewFact>;
export const ReviewList = z.object({
  facts: z.array(ReviewFact),
  nextCursor: z.string().nullable(),
});

export const TypeCounts = z.object({
  product: z.int(),
  policy: z.int(),
  promotion: z.int(),
  faq: z.int(),
});
export type TypeCounts = z.infer<typeof TypeCounts>;
export const ReviewSummary = z.object({
  needsReview: z.int(),
  conflicted: z.int(),
  /** Open conflicts: entities whose sources disagree (FEAT-014). */
  conflicts: z.int(),
  byType: TypeCounts,
  bySource: z.array(
    z.object({ id: z.uuid().nullable(), name: z.string().nullable(), count: z.int() }),
  ),
  approvedInUse: z.int(),
  sourcesBusy: z.int(),
  /** Open items in the corrections queue (KB-18, FEAT-018). */
  openCorrections: z.int(),
  /** Approved facts past their review interval (KB-17, FEAT-018). */
  overdueFacts: z.int(),
});
export type ReviewSummary = z.infer<typeof ReviewSummary>;
export const ApprovePreview = z.object({
  scope: ReviewScopeQuery,
  count: z.int(),
  byType: TypeCounts,
  excluded: z.object({ gstUnknown: z.int(), conflicted: z.int() }),
  previewHash: z.string().regex(/^[0-9a-f]{64}$/),
});
export type ApprovePreview = z.infer<typeof ApprovePreview>;

export const FactRef = z.object({ id: z.uuid(), version: z.int().min(1) }).strict();
export type FactRef = z.infer<typeof FactRef>;
const distinctRefs = (max: number) =>
  z
    .array(FactRef)
    .min(1)
    .max(max)
    .refine((refs) => new Set(refs.map((r) => r.id)).size === refs.length, {
      message: 'Each fact once',
    });
export const ApproveAllBody = ReviewScopeQuery.extend({
  previewHash: z.string().regex(/^[0-9a-f]{64}$/),
}).strict();
export type ApproveAllBody = z.infer<typeof ApproveAllBody>;
export const ApproveAllResponse = z.object({ approved: z.int(), facts: z.array(FactRef) });
export const SelectionBody = z.object({ facts: distinctRefs(200) }).strict();
export type SelectionBody = z.infer<typeof SelectionBody>;
export const UndoBody = z.object({ facts: distinctRefs(5000) }).strict();
export type UndoBody = z.infer<typeof UndoBody>;
export const SkipReason = z.enum([
  'gst_unknown',
  'conflicted',
  'not_reviewable',
  'changed',
  'not_found',
]);
export type SkipReason = z.infer<typeof SkipReason>;
const Skipped = z.array(z.object({ id: z.uuid(), reason: SkipReason }));
export const ApproveSelectionResponse = z.object({ approved: z.array(FactRef), skipped: Skipped });
export const RejectSelectionResponse = z.object({ rejected: z.array(FactRef), skipped: Skipped });
export const UndoResponse = z.object({ restored: z.int(), skipped: Skipped });

/** "Edit and approve" sends the edit fields of `UpdateFactBody`; none means approve as is. */
export const ApproveFactBody = z
  .object({
    version: z.int().min(1),
    value: z.record(z.string(), z.unknown()).optional(),
    gstTreatment: ManualGstTreatment.optional(),
    validFrom: SgDate.nullable().optional(),
    validUntil: SgDate.optional(),
  })
  .strict();
export type ApproveFactBody = z.infer<typeof ApproveFactBody>;
export const RejectFactBody = z.object({ version: z.int().min(1) }).strict();

// ---- Dashboard API: conflicts (KB-06, UC-12; FEAT-014 §3) ---------------------------

const conflictExtras = {
  /** When this source said it: its read time, or the owner's last confirmation (D4). */
  sourceDate: z.iso.datetime({ offset: true }),
  /** The strictly newest member, suggested (KB-17). */
  newer: z.boolean(),
};
export const ConflictFact = z.discriminatedUnion('type', [
  productFact.extend(reviewExtras).extend(conflictExtras),
  faqFact.extend(reviewExtras).extend(conflictExtras),
  policyFact.extend(reviewExtras).extend(conflictExtras),
  promotionFact.extend(reviewExtras).extend(conflictExtras),
]);
export type ConflictFact = z.infer<typeof ConflictFact>;
export const Conflict = z.object({
  id: z.string().regex(/^[0-9a-f]{16}$/),
  type: FactType,
  facts: z.array(ConflictFact).min(1),
  suggestedId: z.uuid().nullable(),
});
export type Conflict = z.infer<typeof Conflict>;
export const ConflictList = z.object({ conflicts: z.array(Conflict) });
export type ConflictList = z.infer<typeof ConflictList>;

const resolveBase = { facts: distinctRefs(50), keepId: z.uuid() };
const keptAmong = (b: { facts: FactRef[]; keepId: string }) =>
  b.facts.some((f) => f.id === b.keepId);
export const ResolveConflictBody = z
  .discriminatedUnion('action', [
    z
      .object({
        action: z.literal('use'),
        ...resolveBase,
        gstTreatment: ManualGstTreatment.optional(),
      })
      .strict(),
    z
      .object({
        action: z.literal('enter'),
        ...resolveBase,
        value: z.record(z.string(), z.unknown()),
        gstTreatment: ManualGstTreatment.optional(),
        validFrom: SgDate.nullable().optional(),
        validUntil: SgDate.optional(),
      })
      .strict(),
    z.object({ action: z.literal('disable'), ...resolveBase }).strict(),
  ])
  .refine(keptAmong, { message: 'Keep one of the facts', path: ['keepId'] });
export type ResolveConflictBody = z.infer<typeof ResolveConflictBody>;
export const ResolveConflictResponse = z.object({ fact: Fact, rejected: z.array(FactRef) });
export type ResolveConflictResponse = z.infer<typeof ResolveConflictResponse>;

// ---- Dashboard API: assistant settings (AGT-08, AGT-11; FEAT-024 §3) ----------------

/** A tenant text per language; null (or blank, read as null) = the default (FEAT-024 D3). */
const tenantText = (max: number, label: string) =>
  z
    .string()
    .trim()
    .max(max, `${label} must be ${max} characters or fewer`)
    .nullable()
    .transform((s) => (s ? s : null));
const LocalText = (max: number, label: string) =>
  z.object({ en: tenantText(max, label), zh: tenantText(max, label) });

export const Tone = z.enum(['friendly', 'professional']);
export type Tone = z.infer<typeof Tone>;

/** Letters in any script, marks, spaces, apostrophes, hyphens and full stops; no digits (D6). */
export const BotName = z
  .string()
  .trim()
  .max(30, 'Assistant name must be 30 characters or fewer')
  .refine((s) => !/\d/.test(s), "Assistant name can't contain numbers")
  .refine(
    (s) => s === '' || /^[\p{L}\p{M}][\p{L}\p{M} '’.-]*$/u.test(s),
    'Use letters, spaces, apostrophes, hyphens or full stops in the assistant name',
  )
  .nullable()
  .transform((s) => (s ? s : null));

export const AssistantSettingsBody = z.object({
  /** The version read; 0 = never saved. */
  version: z.number().int().min(0),
  botName: BotName,
  tone: Tone,
  emoji: z.boolean(),
  greeting: LocalText(200, 'Greeting'),
  disclosureNote: LocalText(200, 'Disclosure addition'),
  afterHoursMessage: LocalText(300, 'After-hours message'),
  fallbackMessage: LocalText(300, 'Fallback message'),
});
export type AssistantSettingsBody = z.infer<typeof AssistantSettingsBody>;
/** What the form holds before parsing (texts may be blank). */
export type AssistantSettingsInput = z.input<typeof AssistantSettingsBody>;

const PerLang = <T extends z.ZodType>(t: T) => z.object({ en: t, zh: t });

export const AssistantSettings = AssistantSettingsBody.extend({
  updatedAt: z.iso.datetime().nullable(),
});
export type AssistantSettings = z.infer<typeof AssistantSettings>;

export const AssistantDefaults = z.object({
  botName: z.string(),
  greeting: PerLang(z.string()),
  afterHoursMessage: PerLang(z.string()),
  fallbackMessage: PerLang(z.string()),
  /** The fixed core with the business name; `{name}` is replaced by the bot name. */
  disclosureCore: PerLang(z.object({ named: z.string(), unnamed: z.string() })),
  /** The return-time sentence, with `{when}` for the next opening. */
  afterHoursLead: PerLang(z.string()),
});
export type AssistantDefaults = z.infer<typeof AssistantDefaults>;

export const AssistantSettingsResponse = z.object({
  settings: AssistantSettings,
  defaults: AssistantDefaults,
});
export type AssistantSettingsResponse = z.infer<typeof AssistantSettingsResponse>;

// ---- Dashboard API: business profile (ONB-03, ONB-06; FEAT-009 §3) ----------------

export const Industry = z.enum([
  'fnb',
  'retail',
  'beauty_wellness',
  'education',
  'professional_services',
  'home_services',
  'other',
]);
export type Industry = z.infer<typeof Industry>;

export const ProfileLanguage = z.enum(['en', 'zh', 'ms', 'ta']);
export type ProfileLanguage = z.infer<typeof ProfileLanguage>;

/** ACRA UEN formats (FEAT-009 D2): business, local company, other entity. */
export const UEN_RE =
  /^([0-9]{8}[A-Z]|(18|19|20)[0-9]{7}[A-Z]|[TSR][0-9]{2}[A-Z]{2}[0-9]{4}[A-Z])$/;
export const Uen = z
  .string()
  .transform((s) => s.replace(/\s+/g, '').toUpperCase())
  .refine((s) => s === '' || UEN_RE.test(s), 'UEN must be 9 or 10 characters, like 201912345K')
  .nullable()
  .transform((s) => (s ? s : null));

/** Singapore numbers (FEAT-009 D3), stored as `+65XXXXXXXX`. */
export const SgPhone = z
  .string()
  .transform((s) => s.replace(/[\s-]/g, ''))
  .refine(
    (s) => normaliseSgPhone(s) !== null,
    'Enter a Singapore number with 8 digits, like 9123 4567',
  )
  .transform((s) => normaliseSgPhone(s) || null)
  .nullable()
  .transform((s) => s ?? null);

/** `+6591234567` → `+65 9123 4567`. */
export const formatSgPhone = (p: string) => `+65 ${p.slice(3, 7)} ${p.slice(7)}`;

export const ContactEmail = z
  .string()
  .trim()
  .refine((s) => s === '' || isEmail(s), 'Enter an email address, like hello@example.com')
  .nullable()
  .transform((s) => (s ? s : null));

const TIME_RE = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
/** `24:00` counts as 1440, the end of the day. */
const minutes = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));

export const WEEKDAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;
export type Weekday = (typeof WEEKDAYS)[number];
export const WEEKDAY_NAMES: Record<Weekday, string> = {
  mon: 'Monday',
  tue: 'Tuesday',
  wed: 'Wednesday',
  thu: 'Thursday',
  fri: 'Friday',
  sat: 'Saturday',
  sun: 'Sunday',
};

export const HoursInterval = z.object({
  open: z.string().regex(TIME_RE, 'Enter an opening time'),
  close: z.union([z.string().regex(TIME_RE), z.literal('24:00')], 'Enter a closing time'),
});
export type HoursInterval = z.infer<typeof HoursInterval>;

/** One day's intervals; the message names the day (FEAT-009 ui-design). */
const HoursDay = (day: Weekday) =>
  z
    .array(HoursInterval)
    .max(4, `${WEEKDAY_NAMES[day]}: up to 4 time ranges`)
    .superRefine((d, ctx) => {
      d.forEach((i, k) => {
        if (!TIME_RE.test(i.open)) return;
        if (minutes(i.open) >= minutes(i.close))
          ctx.addIssue({
            code: 'custom',
            path: [k],
            message: `${WEEKDAY_NAMES[day]}: opening time must be before closing time`,
          });
        else if (k > 0 && minutes(d[k - 1]!.close) > minutes(i.open))
          ctx.addIssue({
            code: 'custom',
            path: [k],
            message: `${WEEKDAY_NAMES[day]}: hours overlap`,
          });
      });
    });

/** Weekly hours in SGT, the same rules as @kaki/tenancy's `WeeklyHours` (FEAT-023 §4). */
export const WeeklyHoursInput = z.object(
  Object.fromEntries(WEEKDAYS.map((d) => [d, HoursDay(d)])) as Record<
    Weekday,
    ReturnType<typeof HoursDay>
  >,
);
export type WeeklyHoursInput = z.infer<typeof WeeklyHoursInput>;

export const HolidayException = z.object({
  day: z.string().min(1, 'Choose a date for each closure').pipe(SgDate),
  kind: z.enum(['open', 'closed']),
  label: z
    .string()
    .trim()
    .max(60, 'A closure reason must be 60 characters or fewer')
    .nullable()
    .transform((s) => (s ? s : null)),
});
export type HolidayException = z.infer<typeof HolidayException>;

export const BusinessProfileBody = z.object({
  version: z.number().int().min(1),
  name: z
    .string()
    .trim()
    .min(1, 'Enter your business name')
    .max(120, 'Business name must be 120 characters or fewer'),
  uen: Uen,
  industry: Industry.nullable(),
  contactEmail: ContactEmail,
  contactPhone: SgPhone,
  languages: z
    .array(ProfileLanguage)
    .min(1, 'Choose at least one language')
    .refine((l) => new Set(l).size === l.length, 'Choose each language once'),
  gstRegistered: z.boolean(),
  hours: WeeklyHoursInput.nullable(),
  openOnPublicHolidays: z.boolean(),
  exceptions: z
    .array(HolidayException)
    .max(60, 'Up to 60 holidays and closures')
    .refine(
      (e) => new Set(e.map((x) => x.day)).size === e.length,
      'Each date can only be listed once',
    ),
});
export type BusinessProfileBody = z.infer<typeof BusinessProfileBody>;
/** What the form holds before parsing. */
export type BusinessProfileInput = z.input<typeof BusinessProfileBody>;

/**
 * The exception rules that need the SG calendar and today's date (FEAT-009 §3.1), which
 * this package doesn't hold: the api passes @kaki/tenancy's calendar, the dashboard the
 * response's. Paths point into `exceptions`.
 */
export function exceptionIssues(
  b: Pick<BusinessProfileBody, 'exceptions' | 'openOnPublicHolidays'>,
  ctx: { isHoliday: (day: string) => boolean; today: string },
): { path: (string | number)[]; message: string }[] {
  const issues: { path: (string | number)[]; message: string }[] = [];
  b.exceptions.forEach((e, i) => {
    const at = ['exceptions', i, 'day'];
    if (e.day < ctx.today) issues.push({ path: at, message: "A closure can't be in the past" });
    else if (e.kind === 'open' && (!ctx.isHoliday(e.day) || b.openOnPublicHolidays))
      issues.push({ path: at, message: 'Only a public holiday you close on can be marked open' });
    else if (e.kind === 'closed' && ctx.isHoliday(e.day) && !b.openOnPublicHolidays)
      issues.push({ path: at, message: "You're already closed on this public holiday" });
  });
  return issues;
}

export const BusinessProfile = BusinessProfileBody.extend({ updatedAt: z.iso.datetime() });
export type BusinessProfile = z.infer<typeof BusinessProfile>;

export const PublicHoliday = z.object({ day: z.string(), name: z.string() });
export type PublicHoliday = z.infer<typeof PublicHoliday>;

export const SuggestedFaq = z.object({
  id: z.string(),
  question: z.string(),
  hint: z.string(),
  added: z.boolean(),
});
export type SuggestedFaq = z.infer<typeof SuggestedFaq>;

export const BusinessProfileResponse = z.object({
  profile: BusinessProfile,
  calendar: z.object({ holidays: z.array(PublicHoliday), coverThrough: z.int() }),
  template: z.object({ industry: Industry, suggestedFaqs: z.array(SuggestedFaq) }).nullable(),
});
export type BusinessProfileResponse = z.infer<typeof BusinessProfileResponse>;

// ---- Dashboard API: coaching (AGT-17, ONB-05; FEAT-027 §3) ---------------------------

export const CoachOrigin = z.enum(['coach', 'setup', 'panel', 'replay']);
export type CoachOrigin = z.infer<typeof CoachOrigin>;
export const CoachSessionCreate = z.object({ origin: CoachOrigin });
export const CoachSession = z.object({
  id: z.uuid(),
  origin: CoachOrigin,
  title: z.string().nullable(),
  createdAt: z.iso.datetime({ offset: true }),
  updatedAt: z.iso.datetime({ offset: true }),
});
export type CoachSession = z.infer<typeof CoachSession>;
export const CoachSessionResponse = z.object({ session: CoachSession });
export const CoachSessionList = z.object({
  sessions: z.array(CoachSession),
  nextCursor: z.string().nullable(),
});
export const CoachSessionListQuery = z.object({
  cursor: z.string().min(1).max(200).optional(),
});

export const CoachOutcome = z.enum([
  'answered',
  'escalated',
  'out_of_scope',
  'unsure',
  'refused',
  'unavailable',
  /** A safety task ended the turn (replay only, FEAT-028 §3). */
  'ended',
]);
export type CoachOutcome = z.infer<typeof CoachOutcome>;
export const ReasonCode = z.enum([
  'matched_facts',
  'no_matching_fact',
  'low_confidence',
  'out_of_scope',
  'advice',
  'illegal',
  'injection',
  'impersonation',
  'regenerated',
  'segment_blocked',
  'escalated',
  'hours_slot',
  'unreviewed_used',
  'crisis',
  'abuse_warning',
  'abuse_ended',
]);
export type ReasonCode = z.infer<typeof ReasonCode>;
export const ExplainedFact = z.object({
  id: z.uuid(),
  type: FactType,
  label: z.string(),
  status: z.enum(['approved', 'needs_review']),
  used: z.boolean(),
});
export type ExplainedFact = z.infer<typeof ExplainedFact>;
export const VisitorsWouldGet = z.enum([
  'same',
  'without_unreviewed',
  'fallback_paused',
  'not_live',
  'approval',
  /** FEAT-051: a customer would get the withdraw confirm card. */
  'withdraw',
]);
export const Explainer = z.object({
  outcome: CoachOutcome,
  facts: z.array(ExplainedFact),
  usedFactIds: z.array(z.uuid()),
  reasons: z.array(ReasonCode),
  route: z.enum(['reply.simple', 'reply.complex']).nullable(),
  visitorsWouldGet: VisitorsWouldGet,
});
export type Explainer = z.infer<typeof Explainer>;

/** A fact's content as a correction shows it: the value plus GST treatment and validity. */
export const FactValueView = z.object({
  value: z.record(z.string(), z.unknown()),
  gstTreatment: GstTreatment.nullable(),
  validFrom: SgDate.nullable(),
  validUntil: SgDate.nullable(),
});
export type FactValueView = z.infer<typeof FactValueView>;
export const ProposedChange = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('edit_fact'),
    factId: z.uuid(),
    factVersion: z.int().min(1),
    factType: FactType,
    label: z.string(),
    before: FactValueView,
    after: FactValueView,
  }),
  z.object({ kind: z.literal('add_faq'), question: z.string(), answer: z.string() }),
  z.object({
    kind: z.literal('edit_hours'),
    profileVersion: z.int().min(0),
    before: WeeklyHoursInput.partial(),
    after: WeeklyHoursInput.partial(),
  }),
  /**
   * A group of visitor questions the assistant couldn't answer (KB-09, FEAT-019 D3): no
   * question text; accepting it needs an `add_faq` edit with the owner's FAQ.
   */
  z.object({ kind: z.literal('answer_gap') }),
  /**
   * A staff member edited an AI-suggested reply before sending it (KB-18, FEAT-045 D6): no
   * text (it stays on the suggestion and the message); accepted only with an `add_faq` edit.
   */
  z.object({ kind: z.literal('reply_edit'), suggestionId: z.uuid() }),
  /** A stale fact (KB-17, FEAT-018): accepting it re-confirms the fact and changes no value. */
  z.object({
    kind: z.literal('reconfirm'),
    factId: z.uuid(),
    factVersion: z.int().min(1),
    factType: FactType,
    label: z.string(),
    lastConfirmedAt: z.iso.datetime({ offset: true }),
  }),
]);
export type ProposedChange = z.infer<typeof ProposedChange>;
export const CorrectionStatus = z.enum(['open', 'accepted', 'edited_and_accepted', 'dismissed']);
export const Correction = z.object({
  id: z.uuid(),
  status: CorrectionStatus,
  change: ProposedChange,
  decidedAt: z.iso.datetime({ offset: true }).nullable(),
});
export type Correction = z.infer<typeof Correction>;

export const CoachMessage = z.object({
  id: z.uuid(),
  seq: z.int(),
  author: z.enum(['owner', 'agent']),
  kind: z.enum(['question', 'answer', 'proposal', 'after', 'replay']),
  text: z.string(),
  includeUnreviewed: z.boolean(),
  createdAt: z.iso.datetime({ offset: true }),
  explainer: Explainer.nullable(),
  correction: Correction.nullable(),
});
export type CoachMessage = z.infer<typeof CoachMessage>;
export const CoachSessionDetail = z.object({
  session: CoachSession,
  messages: z.array(CoachMessage),
});
export const CoachTurnRequest = z.object({
  text: z.string().trim().min(1).max(1000),
  includeUnreviewed: z.boolean(),
});
export type CoachTurnRequest = z.infer<typeof CoachTurnRequest>;
export const CoachTurnResponse = z.object({ question: CoachMessage, answer: CoachMessage });
export type CoachTurnResponse = z.infer<typeof CoachTurnResponse>;
export const CorrectionDecision = z.object({}).strict();
export const CorrectionConfirmResponse = z.object({
  correction: Correction,
  before: CoachMessage.nullable(),
  after: CoachMessage.nullable(),
  /** Past visitor questions the accepted fix replays (FEAT-018 §3); 0 when nothing replays. */
  replayQuestions: z.int().min(0),
});
export type CorrectionConfirmResponse = z.infer<typeof CorrectionConfirmResponse>;
export const CorrectionResponse = z.object({ correction: Correction });
export const CoachSuggestions = z.object({ questions: z.array(z.string()).max(6) });

// ---- Dashboard API: replay (AGT-17, UC-04 4b; FEAT-028 §3) ----------------------------

/** The first 20 visitor questions of a conversation are replayed (D5). */
export const REPLAY_LIMIT = 20;
export const ReplayCandidate = z.object({
  id: z.uuid(),
  channel: z.string(),
  status: z.enum(['ai', 'human', 'closed']),
  startedAt: z.iso.datetime({ offset: true }),
  lastMessageAt: z.iso.datetime({ offset: true }),
  /** Masked, at most 120 characters. */
  firstQuestion: z.string(),
  questions: z.int().min(1),
  flagged: z.boolean(),
  lastReplayId: z.uuid().nullable(),
});
export type ReplayCandidate = z.infer<typeof ReplayCandidate>;
export const ReplayCandidateList = z.object({
  conversations: z.array(ReplayCandidate),
  nextCursor: z.string().nullable(),
});
export const ReplayCandidateQuery = z.object({
  cursor: z.string().min(1).max(200).optional(),
});
export const ReplayCreate = z.object({
  conversationId: z.uuid(),
  includeUnreviewed: z.boolean(),
});
export type ReplayCreate = z.infer<typeof ReplayCreate>;
export const OriginalReply = z.object({
  author: z.enum(['agent', 'staff', 'system']),
  text: z.string(),
  factIds: z.array(z.uuid()),
  createdAt: z.iso.datetime({ offset: true }),
});
export type OriginalReply = z.infer<typeof OriginalReply>;
/** What the dispatcher would have done live, as codes (task kinds from `@kaki/agent`). */
export const ReplayEffect = z.object({
  task: z.string().regex(/^[a-z_]+$/),
  outcome: z.enum(['done', 'refused', 'unhandled']),
});
export type ReplayEffect = z.infer<typeof ReplayEffect>;
export const ReplayTurn = z
  .object({
    messageId: z.uuid(),
    index: z.int().min(0),
    question: z.string(),
    askedAt: z.iso.datetime({ offset: true }),
    original: z.array(OriginalReply),
    status: z.enum(['pending', 'done']),
    replayed: CoachMessage.nullable(),
    effects: z.array(ReplayEffect),
    factsChanged: z.boolean().nullable(),
  })
  .refine((t) => (t.status === 'done') === (t.replayed !== null), {
    message: 'a done turn has its replayed answer, a pending one none',
    path: ['replayed'],
  });
export type ReplayTurn = z.infer<typeof ReplayTurn>;
export const Replay = z.object({
  id: z.uuid(),
  conversationId: z.uuid(),
  includeUnreviewed: z.boolean(),
  createdAt: z.iso.datetime({ offset: true }),
  totalQuestions: z.int().min(0),
  turns: z.array(ReplayTurn).max(REPLAY_LIMIT),
});
export type Replay = z.infer<typeof Replay>;
export const ReplayResponse = z.object({ replay: Replay });
export const ReplayNextRequest = z.object({}).strict();
export const ReplayNextResponse = z.object({ turn: ReplayTurn, remaining: z.int().min(0) });
export type ReplayNextResponse = z.infer<typeof ReplayNextResponse>;

// ---- Dashboard API: corrections (KB-18, KB-17, UC-16; FEAT-018 §3) --------------------

export const CorrectionSource = z.enum([
  'thumbs_down',
  'staff_reply',
  'staff_edit',
  'coaching',
  'oversight',
  'stale',
  'coverage_gap',
]);
export type CorrectionSource = z.infer<typeof CorrectionSource>;
/** Each fact a correction refers to, as it is now. */
/** A fact cited by a reply (FEAT-042; also a staff-edit item's facts, FEAT-045). */
export const FactChip = z.object({
  id: z.uuid(),
  type: FactType,
  label: z.string(),
  status: FactStatus,
});
export type FactChip = z.infer<typeof FactChip>;
export const CorrectionFact = z.object({
  id: z.uuid(),
  label: z.string(),
  type: FactType,
  status: z.union([FactStatus, z.literal('deleted')]),
  version: z.int().min(0),
  lastConfirmedAt: z.iso.datetime({ offset: true }).nullable(),
  overdue: z.boolean(),
});
export type CorrectionFact = z.infer<typeof CorrectionFact>;
export const GapReason = z.enum(['unavailable', 'unsure', 'escalated']);
export type GapReason = z.infer<typeof GapReason>;
export const GapQuestion = z.object({
  messageId: z.uuid(),
  conversationId: z.uuid(),
  body: z.string(),
  askedAt: z.iso.datetime({ offset: true }),
  reason: GapReason,
});
export type GapQuestion = z.infer<typeof GapQuestion>;
export const CorrectionItem = z.object({
  id: z.uuid(),
  status: CorrectionStatus,
  source: CorrectionSource,
  proposedBy: z.enum(['system', 'coaching', 'staff']),
  change: ProposedChange,
  /** What was accepted when the fix was edited (D7). */
  acceptedChange: ProposedChange.nullable(),
  facts: z.array(CorrectionFact),
  coachingSessionId: z.uuid().nullable(),
  conversationId: z.uuid().nullable(),
  createdAt: z.iso.datetime({ offset: true }),
  decidedAt: z.iso.datetime({ offset: true }).nullable(),
  /** A stale item the scan closed because its fact moved on (D8). */
  closedBySystem: z.boolean(),
  /** A coverage gap's newest ask (masked) and count, for the list row (FEAT-019). */
  gap: z.object({ question: z.string(), asksTotal: z.int().min(0) }).nullish(),
  /** A staff edit's visitor question (masked), for the list row (FEAT-045). */
  replyEdit: z.object({ question: z.string() }).nullish(),
});
export type CorrectionItem = z.infer<typeof CorrectionItem>;
export const CorrectionContext = z.object({
  coaching: z.object({ question: z.string().nullable(), proposal: z.string() }).nullable(),
  /** The last 6 messages up to the item's creation, masked. */
  conversation: z.array(OriginalReply.extend({ author: MessageAuthor })).nullable(),
  /** A coverage gap's counts and newest asked questions, masked (FEAT-019 §3). */
  gap: z
    .object({
      asks30d: z.int().min(0),
      asksTotal: z.int().min(0),
      lastAskedAt: z.iso.datetime({ offset: true }).nullable(),
      questions: z.array(GapQuestion).max(5),
    })
    .nullable(),
  /** A staff edit: the question, the draft and the sent reply; null when either is gone (FEAT-045). */
  replyEdit: z
    .object({
      question: z.string(),
      suggested: z.string(),
      sent: z.string(),
      suggestedAt: z.iso.datetime({ offset: true }),
      sentAt: z.iso.datetime({ offset: true }),
      facts: z.array(FactChip),
    })
    .nullable(),
});
export type CorrectionContext = z.infer<typeof CorrectionContext>;
export const CorrectionEdit = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('edit_fact'), after: FactValueView }),
  z.object({
    kind: z.literal('add_faq'),
    question: z.string().trim().min(1).max(500),
    answer: z.string().trim().min(1).max(2000),
  }),
]);
export type CorrectionEdit = z.infer<typeof CorrectionEdit>;
export const CorrectionReplayTurn = z
  .object({
    messageId: z.uuid(),
    conversationId: z.uuid(),
    index: z.int().min(0),
    question: z.string(),
    askedAt: z.iso.datetime({ offset: true }),
    original: z.array(OriginalReply),
    status: z.enum(['pending', 'done']),
    replayed: CoachMessage.nullable(),
    effects: z.array(ReplayEffect),
    /** The replayed text differs from the first original agent reply's; null while pending. */
    answerChanged: z.boolean().nullable(),
  })
  .refine((t) => (t.status === 'done') === (t.replayed !== null), {
    message: 'a done turn has its replayed answer, a pending one none',
    path: ['replayed'],
  });
export type CorrectionReplayTurn = z.infer<typeof CorrectionReplayTurn>;
export const CorrectionReplay = z.object({
  status: z.enum(['replaying', 'complete']),
  /** All past questions that used the corrected facts; at most 20 replay (D4). */
  matched: z.int().min(0),
  turns: z.array(CorrectionReplayTurn).max(REPLAY_LIMIT),
});
export type CorrectionReplay = z.infer<typeof CorrectionReplay>;
export const CorrectionListQuery = z.object({
  status: z.enum(['open', 'closed']).default('open'),
  source: CorrectionSource.optional(),
  cursor: z.string().min(1).max(200).optional(),
});
export type CorrectionListQuery = z.infer<typeof CorrectionListQuery>;
export const CorrectionList = z.object({
  corrections: z.array(CorrectionItem),
  nextCursor: z.string().nullable(),
});
export type CorrectionList = z.infer<typeof CorrectionList>;
export const CorrectionDetail = z.object({
  correction: CorrectionItem,
  context: CorrectionContext,
  replay: CorrectionReplay.nullable(),
});
export type CorrectionDetail = z.infer<typeof CorrectionDetail>;
export const CorrectionAccept = z.object({ edit: CorrectionEdit.nullable() }).strict();
export type CorrectionAccept = z.infer<typeof CorrectionAccept>;
export const CorrectionAcceptResponse = z.object({
  correction: CorrectionItem,
  replay: CorrectionReplay.nullable(),
});
export type CorrectionAcceptResponse = z.infer<typeof CorrectionAcceptResponse>;
export const CorrectionItemResponse = z.object({ correction: CorrectionItem });
export const CorrectionReplayNextResponse = z.object({
  turn: CorrectionReplayTurn,
  remaining: z.int().min(0),
});
export type CorrectionReplayNextResponse = z.infer<typeof CorrectionReplayNextResponse>;
const ReviewMonths = z.int().min(1).max(24);
/** Months before an approved fact of each type is due for re-confirmation (KB-17, D6). */
export const ReviewIntervals = z
  .object({
    product: ReviewMonths,
    faq: ReviewMonths,
    policy: ReviewMonths,
    promotion: ReviewMonths,
  })
  .strict();
export type ReviewIntervals = z.infer<typeof ReviewIntervals>;
export const DEFAULT_REVIEW_INTERVALS: ReviewIntervals = {
  product: 6,
  faq: 6,
  policy: 6,
  promotion: 6,
};
export const ReviewIntervalsBody = z.object({ intervals: ReviewIntervals }).strict();
export const ReviewIntervalsResponse = z.object({ intervals: ReviewIntervals });

// ---- Dashboard API: coverage (KB-09, UC-16 3b; FEAT-019 §3) ----------------------------

export const CoverageTopicState = z.enum(['covered', 'missing', 'skipped']);
export type CoverageTopicState = z.infer<typeof CoverageTopicState>;
export const CoverageTopic = z
  .object({
    id: z.string(),
    question: z.string(),
    hint: z.string(),
    state: CoverageTopicState,
    /** The approved fact that answers the topic; null unless covered. */
    coveredBy: z.object({ factId: z.uuid(), type: FactType, label: z.string() }).nullable(),
  })
  .refine((t) => (t.state === 'covered') === (t.coveredBy !== null), {
    message: 'a covered topic names its fact, and only a covered one',
    path: ['coveredBy'],
  });
export type CoverageTopic = z.infer<typeof CoverageTopic>;
export const CoverageGap = z.object({
  correctionId: z.uuid(),
  /** The newest ask, masked. */
  question: z.string(),
  asks30d: z.int().min(0),
  asksTotal: z.int().min(1),
  firstAskedAt: z.iso.datetime({ offset: true }),
  lastAskedAt: z.iso.datetime({ offset: true }),
  reasons: z.array(GapReason).min(1),
});
export type CoverageGap = z.infer<typeof CoverageGap>;
/** Top gaps shown on Coverage (D6); the queue holds every open item. */
export const COVERAGE_GAP_LIMIT = 20;
export const CoverageReport = z.object({
  /** `live` once the tenant has a conversation, until FEAT-034's channel-live flag (D4). */
  stage: z.enum(['pre_live', 'live']),
  template: z
    .object({
      industry: Industry,
      topics: z.array(CoverageTopic),
      /** `question_only` when the topics couldn't be embedded: key matching only (D7). */
      checked: z.enum(['meaning', 'question_only']),
    })
    .nullable(),
  gaps: z.array(CoverageGap).max(COVERAGE_GAP_LIMIT),
  summary: z.object({
    topicsTotal: z.int().min(0),
    topicsMissing: z.int().min(0),
    openGaps: z.int().min(0),
  }),
});
export type CoverageReport = z.infer<typeof CoverageReport>;
export const CoverageTopicBody = z.object({ skipped: z.boolean() }).strict();
export type CoverageTopicBody = z.infer<typeof CoverageTopicBody>;
export const CoverageTopicResponse = z.object({ topic: CoverageTopic });
export type CoverageTopicResponse = z.infer<typeof CoverageTopicResponse>;

// ---- Dashboard API: website widget (ONB-07, CHN-11, CHN-14; FEAT-032 §3) -------------

export const WIDGET_ORIGIN_LIMIT = 20;
export const WIDGET_LOGO_MAX_BYTES = 102_400;
export const WIDGET_LOGO_TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const;
export const AllowedOrigin = z.object({
  origin: z.string(),
  /** A confirmed website source's host (FEAT-012). */
  fromWebsite: z.boolean(),
});
export type AllowedOrigin = z.infer<typeof AllowedOrigin>;
export const InstallState = z.enum(['waiting', 'detected', 'wrong_domain']);
export type InstallState = z.infer<typeof InstallState>;
export const InstallCheck = z.object({
  state: InstallState,
  /** First load on an allowed origin. */
  origin: z.string().nullable(),
  seenAt: z.iso.datetime({ offset: true }).nullable(),
  lastSeenAt: z.iso.datetime({ offset: true }).nullable(),
  /** Latest load on an unlisted origin (UC-05 5a). */
  rejectedOrigin: z.string().nullable(),
  rejectedAt: z.iso.datetime({ offset: true }).nullable(),
});
export type InstallCheck = z.infer<typeof InstallCheck>;
export const DetectStatus = z.enum(['none', 'queued', 'running', 'done', 'failed']);
export const DetectFailure = z.enum(['unreachable', 'blocked', 'timeout', 'no_page']);
export type DetectFailure = z.infer<typeof DetectFailure>;
export const Detection = z.object({
  status: DetectStatus,
  failure: DetectFailure.nullable(),
  requestedAt: z.iso.datetime({ offset: true }).nullable(),
});
export type Detection = z.infer<typeof Detection>;
export const WidgetSettings = z.object({
  widgetKey: z.string(),
  /** The one-line `<script>` tag to paste. */
  snippet: z.string(),
  theme: WidgetTheme,
  detection: Detection,
  siteUrl: z.string().nullable(),
  allowedOrigins: z.array(AllowedOrigin),
  install: InstallCheck,
  /** The widget's preview page, shown in an iframe (D6). */
  previewUrl: z.url(),
  /** Page tracking (FEAT-029 §3); `updatedAt` null until the owner first changes it. */
  tracking: z.object({
    mode: TrackingMode,
    updatedAt: z.iso.datetime({ offset: true }).nullable(),
  }),
});
export type WidgetSettings = z.infer<typeof WidgetSettings>;
export const WidgetAppearanceBody = z
  .object({ position: WidgetPosition, overrides: ThemeOverrides })
  .strict();
export type WidgetAppearanceBody = z.infer<typeof WidgetAppearanceBody>;
export const WidgetDetectBody = z.object({ origin: z.string().max(300).optional() }).strict();
export type WidgetDetectBody = z.infer<typeof WidgetDetectBody>;
export const WidgetDetectResponse = z.object({ detection: Detection });
export type WidgetDetectResponse = z.infer<typeof WidgetDetectResponse>;
export const WidgetOriginBody = z.object({ origin: z.string().trim().min(1).max(300) }).strict();
export type WidgetOriginBody = z.infer<typeof WidgetOriginBody>;

// ---- Realtime events (Valkey pub/sub payloads, SSE and WebSocket frames; ADR-017) --

export const MessageEvent = z.object({ type: z.literal('message'), message: Message });
export const ConversationEvent = z.object({
  type: z.literal('conversation'),
  conversation: ConversationSummary,
});
/**
 * One verified sentence of a reply in progress (ADR-008), SSE only and never stored:
 * the stored `message` replaces the turn's segments. No fact IDs go to visitors (D9).
 */
export const SegmentEvent = z.object({
  type: z.literal('segment'),
  /** The visitor message being answered. */
  turnId: z.uuid(),
  seq: z.int().min(0),
  text: z.string(),
});
export type SegmentEvent = z.infer<typeof SegmentEvent>;
/** The kill switch changed (FEAT-057 §3): a nudge to refetch `GET /api/v1/ai/status`. */
export const AiStatusEvent = z.object({ type: z.literal('ai_status'), paused: z.boolean() });
export type AiStatusEvent = z.infer<typeof AiStatusEvent>;
/** An approval was drafted, decided or expired (FEAT-055 §3): refetch the queue and that approval. */
export const ApprovalEvent = z.object({
  type: z.literal('approval'),
  id: z.uuid(),
  status: z.enum([
    'pending',
    'approved',
    'edited_approved',
    'rejected',
    'expired',
    'undeliverable',
  ]),
});
export type ApprovalEvent = z.infer<typeof ApprovalEvent>;
export const RealtimeEvent = z.discriminatedUnion('type', [
  MessageEvent,
  ConversationEvent,
  SegmentEvent,
  AiStatusEvent,
  ApprovalEvent,
]);
export type RealtimeEvent = z.infer<typeof RealtimeEvent>;
/**
 * A member's role changed or they were deactivated (FEAT-007 D5), on `channels.member`, or
 * a session was signed out (FEAT-008), on `channels.session`: the realtime role closes the
 * matching sockets with 4401. Never sent to clients.
 */
export const SessionEndedEvent = z.object({ type: z.literal('session_ended') });
export type SessionEndedEvent = z.infer<typeof SessionEndedEvent>;
/**
 * An operator suspended the tenant (FEAT-070 §5.5), on `channels.inbox`: the realtime role
 * closes the tenant's sockets with 4403 `tenant_suspended`. Never sent to clients.
 */
export const TenantSuspendedEvent = z.object({ type: z.literal('tenant_suspended') });
export type TenantSuspendedEvent = z.infer<typeof TenantSuspendedEvent>;
/**
 * The Owner scheduled the tenant for deletion (FEAT-010 §3), on `channels.inbox`: the
 * realtime role closes the tenant's sockets with 4403 `tenant_deleting`. Never sent to clients.
 */
export const TenantDeletingEvent = z.object({ type: z.literal('tenant_deleting') });
export type TenantDeletingEvent = z.infer<typeof TenantDeletingEvent>;

// ---- Queue payloads (outbox → SQS; ADR-012) --------------------------------------

export const TurnJob = z.object({
  tenantId: z.uuid(),
  conversationId: z.uuid(),
  messageId: z.uuid(),
});
export type TurnJob = z.infer<typeof TurnJob>;
/** Queued by `inbox_queue_auto_close()` on the turns topic (INB-08; FEAT-042 D3). */
export const AutoCloseJob = z.object({
  kind: z.literal('auto_close'),
  tenantId: z.uuid(),
  conversationId: z.uuid(),
});
export type AutoCloseJob = z.infer<typeof AutoCloseJob>;
/** Queued by `inbox_queue_escalation_reminders()` on the turns topic (INB-05; FEAT-044 §5.5). */
export const EscalationReminderJob = z.object({
  kind: z.literal('escalation_reminder'),
  tenantId: z.uuid(),
  escalationId: z.uuid(),
});
export type EscalationReminderJob = z.infer<typeof EscalationReminderJob>;
/** Queued by `approvals_queue_due()` on the turns topic (APR-04, APR-06; FEAT-055 §4, D10). */
export const ApprovalTimerJob = z.object({
  kind: z.literal('approval_timer'),
  tenantId: z.uuid(),
  approvalId: z.uuid(),
  timer: z.enum(['urgent', 'sla', 'expire']),
});
export type ApprovalTimerJob = z.infer<typeof ApprovalTimerJob>;
/** Queued by `channel_deliveries_due()` for a delivery that timed out (UC-27 3c; FEAT-036 §5.3). */
export const DeliveryFailedJob = z.object({
  kind: z.literal('delivery_failed'),
  tenantId: z.uuid(),
  conversationId: z.uuid(),
  messageId: z.uuid(),
});
export type DeliveryFailedJob = z.infer<typeof DeliveryFailedJob>;
/**
 * The email handoff's confirmation mail (CHN-07; FEAT-038 §5.4), on the turns topic (its own
 * FIFO group, the conversation). Only the link ID: the worker re-signs the code (D4).
 */
export const HandoffEmailJob = z.object({
  kind: z.literal('handoff_email'),
  tenantId: z.uuid(),
  linkId: z.uuid(),
});
export type HandoffEmailJob = z.infer<typeof HandoffEmailJob>;
/** Folds a long conversation's older messages into its memory (AGT-12; FEAT-026 §5.3). Own FIFO group `memory:<conversationId>`. */
export const SummariseJob = z.object({
  kind: z.literal('summarise'),
  tenantId: z.uuid(),
  conversationId: z.uuid(),
});
export type SummariseJob = z.infer<typeof SummariseJob>;
/**
 * After a data-subject deletion (GOV-05; FEAT-061 §5.4): the deleted email attachments' S3
 * keys, removed by the agent-worker. Own FIFO group `dsr:<requestId>`.
 */
export const DsrObjectsJob = z.object({
  kind: z.literal('dsr_objects'),
  tenantId: z.uuid(),
  requestId: z.uuid(),
  keys: z.array(z.string().min(1).max(1024)).max(10_000),
});
export type DsrObjectsJob = z.infer<typeof DsrObjectsJob>;
/** Object keys per `retention_objects` job (FEAT-059 §3). */
export const RETENTION_OBJECTS_PER_JOB = 1_000;
/**
 * After a retention purge batch (GOV-06; FEAT-059 §3, D7): the purged email attachments' S3
 * keys, removed by the agent-worker. Own FIFO group `retention:<tenantId>`.
 */
export const RetentionObjectsJob = z.object({
  kind: z.literal('retention_objects'),
  tenantId: z.uuid(),
  keys: z.array(z.string().min(1).max(1024)).min(1).max(RETENTION_OBJECTS_PER_JOB),
});
export type RetentionObjectsJob = z.infer<typeof RetentionObjectsJob>;
/** Everything on `conversation-turns`: an auto-close, escalation reminder, approval timer, delivery-failed, handoff-email, summarise, DSR-objects or retention-objects job, or a visitor turn. */
export const TurnQueueJob = z.union([
  DsrObjectsJob,
  RetentionObjectsJob,
  AutoCloseJob,
  EscalationReminderJob,
  ApprovalTimerJob,
  DeliveryFailedJob,
  HandoffEmailJob,
  SummariseJob,
  TurnJob,
]);
export type TurnQueueJob = z.infer<typeof TurnQueueJob>;

/**
 * One stage of a source's ingestion run (ADR-018 decision 1; FEAT-012 §5.1), or the purge
 * of a deleted file's objects (FEAT-015 §5.7).
 */
export const IngestJob = z.union([
  z.object({
    tenantId: z.uuid(),
    sourceId: z.uuid(),
    attempt: z.number().int().min(1),
    stage: z.enum(['scan', 'parse', 'import', 'crawl', 'extract', 'promote']),
  }),
  z.object({
    tenantId: z.uuid(),
    sourceId: z.uuid(),
    stage: z.literal('purge'),
    keys: z.object({ quarantine: z.string().optional(), sources: z.string().optional() }),
  }),
]);
export type IngestJob = z.infer<typeof IngestJob>;

/** One message's delivery on `channel-send` (D2; FEAT-036 §5.3), queued by the trigger or the sweep. */
export const ChannelSendJob = z.object({ tenantId: z.uuid(), messageId: z.uuid() });
/**
 * A channel's own reply that is not a conversation message (FEAT-037 §5.3 step 3): a group
 * notice (then leave), a link confirmation, the `/start` greeting. Dropped after 24 hours.
 */
export const ChannelServiceJob = z.object({
  type: z.literal('service'),
  tenantId: z.uuid(),
  connectionId: z.uuid(),
  chatId: z.number().int(),
  text: z.string().min(1).max(4096),
  leave: z.boolean().optional(),
  queuedAt: z.iso.datetime({ offset: true }),
});
export type ChannelServiceJob = z.infer<typeof ChannelServiceJob>;
/** Everything on `channel-send`. */
export const ChannelQueueJob = z.union([ChannelServiceJob, ChannelSendJob]);
export type ChannelQueueJob = z.infer<typeof ChannelQueueJob>;
export type ChannelSendJob = z.infer<typeof ChannelSendJob>;

/** The ingest-worker's scan of one inbound email attachment (KB-11; FEAT-036 §5.2 step 4). */
export const AttachmentScanJob = z.object({
  kind: z.literal('attachment_scan'),
  tenantId: z.uuid(),
  attachmentId: z.uuid(),
});
export type AttachmentScanJob = z.infer<typeof AttachmentScanJob>;

/** The ingest-worker's theme detection for a tenant's site (FEAT-032 §5.4, D4). */
export const ThemeDetectJob = z.object({
  kind: z.literal('theme_detect'),
  tenantId: z.uuid(),
  url: z.url(),
  /** Matches `widget_settings.detect_requested_at`; an older job is a stale redelivery. */
  requestedAt: z.iso.datetime({ offset: true }),
});
export type ThemeDetectJob = z.infer<typeof ThemeDetectJob>;

// ---- Legal documents (AUTH-08, GOV-07, GOV-11; FEAT-073 §3) -----------------------------------
// Versioned Terms of Service, Acceptable Use Policy, DPA and sub-processor list, published from
// the operator console; Owner re-acceptance and the 30-day sub-processor notice.

/** The same lists as the 0071 checks. `TermsDocument` stays tos|aup|dpa. */
export const LEGAL_DOCUMENTS = ['tos', 'aup', 'dpa', 'subprocessors'] as const;
export type LegalDocument = (typeof LEGAL_DOCUMENTS)[number];
export const LEGAL_NOTICE_KINDS = ['notice', 'withdrawn'] as const;
export type LegalNoticeKind = (typeof LEGAL_NOTICE_KINDS)[number];
export const LEGAL_VERSION_STATUSES = ['current', 'scheduled', 'superseded', 'withdrawn'] as const;
export type LegalVersionStatus = (typeof LEGAL_VERSION_STATUSES)[number];
export const TERMS_STATES = ['ok', 'due', 'required'] as const;
export type TermsState = (typeof TERMS_STATES)[number];
/** Days of notice before a material change takes effect (GOV-07, D3). */
export const LEGAL_NOTICE_DAYS = 30;

const DayString = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
export const LegalVersionLabel = z
  .string()
  .trim()
  .regex(/^[0-9A-Za-z][0-9A-Za-z.-]{0,31}$/, 'Use letters, digits, dots and dashes (up to 32)');
export const LegalSummary = z.string().trim().min(1).max(2000);
/** Plain text; paragraphs split on blank lines (D7). */
export const LegalBody = z.string().max(200000);

export const SubProcessorItem = z.object({
  name: z.string(),
  service: z.string(),
  purpose: z.string(),
  location: z.string(),
  dataAtRest: z.boolean(),
});
export type SubProcessorItem = z.infer<typeof SubProcessorItem>;
export const TransferItem = z.object({
  data: z.string(),
  from: z.string(),
  to: z.string(),
  purpose: z.string(),
  safeguard: z.string(),
  retention: z.string(),
});
export type TransferItem = z.infer<typeof TransferItem>;
export const SubProcessorSnapshot = z.object({
  subProcessors: z.array(SubProcessorItem),
  transfers: z.array(TransferItem),
});
export type SubProcessorSnapshot = z.infer<typeof SubProcessorSnapshot>;
export const SNAPSHOT_FIELDS = ['service', 'purpose', 'location', 'dataAtRest'] as const;
export const SnapshotDiff = z.object({
  added: z.array(z.string()),
  removed: z.array(z.string()),
  changed: z.array(z.object({ name: z.string(), fields: z.array(z.enum(SNAPSHOT_FIELDS)) })),
  transfersChanged: z.boolean(),
  /** Any added, any location or data-at-rest change, or a transfer added or moved (D3). */
  needsNotice: z.boolean(),
});
export type SnapshotDiff = z.infer<typeof SnapshotDiff>;

export const LegalDocumentParams = z.strictObject({ document: TermsDocument });
export const LegalDocumentQuery = z.strictObject({ version: LegalVersionLabel.optional() });
export const LegalDocumentView = z.object({
  document: TermsDocument,
  title: z.string(),
  version: z.string(),
  effectiveOn: DayString,
  summary: z.string(),
  body: z.string().nullable(),
  upcoming: z.object({ version: z.string(), effectiveOn: DayString }).nullable(),
});
export type LegalDocumentView = z.infer<typeof LegalDocumentView>;

export const TermsStatus = z.object({
  documents: z.array(
    z.object({
      document: TermsDocument,
      title: z.string(),
      state: z.enum(TERMS_STATES),
      accepted: z.object({ version: z.string(), acceptedAt: z.iso.datetime() }).nullable(),
      current: z.object({ version: z.string(), effectiveOn: DayString }),
      toAccept: z
        .object({ version: z.string(), effectiveOn: DayString, summary: z.string() })
        .nullable(),
    }),
  ),
  subProcessorChange: z
    .object({
      version: z.string(),
      effectiveOn: DayString,
      added: z.array(z.string()),
      changed: z.array(z.string()),
    })
    .nullable(),
  /** The signed-in member may accept (Owner, `terms.accept`). */
  canAccept: z.boolean(),
});
export type TermsStatus = z.infer<typeof TermsStatus>;
export const TermsAcceptBody = z.strictObject({
  versions: z
    .array(z.strictObject({ document: TermsDocument, version: LegalVersionLabel }))
    .min(1)
    .max(3),
});
export type TermsAcceptBody = z.infer<typeof TermsAcceptBody>;
export const TERMS_ERRORS = ['terms_changed'] as const;

// Operator (`/ops/v1/legal`; writes need step-up and are audited, D6).
export const OpsLegalVersionSummary = z.object({
  id: z.uuid(),
  document: z.enum(LEGAL_DOCUMENTS),
  version: z.string(),
  summary: z.string(),
  material: z.boolean(),
  publishedAt: z.iso.datetime(),
  publishedBy: z.object({ id: z.uuid(), name: z.string() }).nullable(),
  effectiveAt: z.iso.datetime(),
  withdrawnAt: z.iso.datetime().nullable(),
  status: z.enum(LEGAL_VERSION_STATUSES),
  /** Material terms versions only. */
  acceptance: z.object({ accepted: z.int().min(0), total: z.int().min(0) }).nullable(),
  /** Versions that emailed tenants only. */
  notices: z
    .object({
      total: z.int().min(0),
      sent: z.int().min(0),
      failed: z.int().min(0),
      pending: z.int().min(0),
    })
    .nullable(),
});
export type OpsLegalVersionSummary = z.infer<typeof OpsLegalVersionSummary>;
export const OpsLegalOverview = z.object({
  documents: z.array(
    z.object({
      document: z.enum(LEGAL_DOCUMENTS),
      title: z.string(),
      current: OpsLegalVersionSummary,
      scheduled: OpsLegalVersionSummary.nullable(),
      /** Newest first, at most 50. */
      history: z.array(OpsLegalVersionSummary),
    }),
  ),
  /** The code registry against the newest non-withdrawn published list. */
  registry: z.object({ snapshot: SubProcessorSnapshot, diff: SnapshotDiff }),
  /** The earliest effective days (SGT) with and without notice. */
  earliest: z.object({ notice: DayString, immediate: DayString }),
});
export type OpsLegalOverview = z.infer<typeof OpsLegalOverview>;
export const OpsLegalVersion = OpsLegalVersionSummary.extend({
  title: z.string(),
  body: z.string().nullable(),
  snapshot: SubProcessorSnapshot.nullable(),
  diff: SnapshotDiff.nullable(),
  noticeText: z.string().nullable(),
  businesses: z.array(
    z.object({
      tenant: z.object({ id: z.uuid(), name: z.string() }),
      acceptedAt: z.iso.datetime().nullable(),
      notice: z
        .object({
          sentAt: z.iso.datetime().nullable(),
          failedAt: z.iso.datetime().nullable(),
          attempts: z.int().min(0),
          recipients: z.int().min(0).nullable(),
        })
        .nullable(),
    }),
  ),
});
export type OpsLegalVersion = z.infer<typeof OpsLegalVersion>;
export const OpsLegalPublish = z
  .strictObject({
    document: z.enum(LEGAL_DOCUMENTS),
    version: LegalVersionLabel,
    summary: LegalSummary,
    effectiveOn: DayString,
    /** Terms only, required there. */
    material: z.boolean().optional(),
    /** Terms only. */
    body: LegalBody.optional(),
  })
  .refine((b) => b.document === 'subprocessors' || b.material !== undefined, {
    path: ['material'],
    message: 'say whether the change is material',
  })
  .refine(
    (b) => b.document !== 'subprocessors' || (b.material === undefined && b.body === undefined),
    {
      path: ['document'],
      message: 'the sub-processor list takes no text or material flag',
    },
  );
export type OpsLegalPublish = z.infer<typeof OpsLegalPublish>;
export const OpsLegalVersionParams = z.strictObject({ id: z.uuid() });
export const OPS_LEGAL_ERRORS = [
  'version_exists',
  'version_scheduled',
  'no_changes',
  'effective_too_soon',
  'effective_in_past',
  'unsupported_characters',
  'no_support_email',
  'not_scheduled',
] as const;
export type OpsLegalError = (typeof OPS_LEGAL_ERRORS)[number];

// ---- Dashboard API: privacy (GOV-14, GOV-07, GOV-11, LED-02; FEAT-058 §3)

export const LocalTextIn = z.object({
  en: z.string().trim().min(1).max(600),
  zh: z.string().trim().max(600).nullable(),
});

export const NoticeTemplateFields = z.object({
  /** The data protection officer or contact person. */
  contactName: z.string().trim().min(1).max(120),
  contactEmail: z.email().max(254),
  contactPhone: z.string().trim().max(40).nullable(),
  address: z.string().trim().max(300).nullable(),
  /** "Anything else to tell visitors": plain paragraphs, no markup. */
  extra: z.string().trim().max(2000).nullable(),
});
export type NoticeTemplateFields = z.infer<typeof NoticeTemplateFields>;

export const PrivacyNoticeBody = z.discriminatedUnion('mode', [
  z.object({
    version: z.number().int().min(0),
    mode: z.literal('link'),
    url: z.url({ protocol: /^https$/ }).max(2048),
  }),
  z.object({
    version: z.number().int().min(0),
    mode: z.literal('template'),
    fields: NoticeTemplateFields,
  }),
]);
export type PrivacyNoticeBody = z.infer<typeof PrivacyNoticeBody>;

export const PurposeStatementBody = z.object({
  version: z.number().int().min(0),
  purpose: LocalTextIn,
});
export type PurposeStatementBody = z.infer<typeof PurposeStatementBody>;

const WordingRef = z.object({ seq: z.number().int().min(1), savedAt: z.iso.datetime() });

export const PrivacyDocuments = z.object({
  /** The sub-processor list in effect (FEAT-073). */
  version: z.string(),
  effectiveOn: DayString,
  /** The DPA in effect. */
  dpaVersion: z.string(),
  subProcessors: z.array(SubProcessorItem),
  transfers: z.array(TransferItem),
  /** A scheduled sub-processor list, with what changes (FEAT-073 §3). */
  upcoming: z
    .object({
      version: z.string(),
      effectiveOn: DayString,
      diff: SnapshotDiff,
      subProcessors: z.array(SubProcessorItem),
      transfers: z.array(TransferItem),
    })
    .nullable(),
});
export type PrivacyDocuments = z.infer<typeof PrivacyDocuments>;

export const PrivacySettingsResponse = z.object({
  /** privacy_settings.version; 0 = never saved. */
  version: z.number().int().min(0),
  notice: z.discriminatedUnion('mode', [
    z.object({ mode: z.literal('none') }),
    z.object({ mode: z.literal('link'), url: z.url(), wording: WordingRef }),
    z.object({
      mode: z.literal('template'),
      fields: NoticeTemplateFields,
      templateVersion: z.string(),
      publicUrl: z.url(),
      wording: WordingRef,
    }),
  ]),
  /** `wording` null = the default, not yet saved (D6). */
  purpose: z.object({
    text: z.object({ en: z.string(), zh: z.string().nullable() }),
    wording: WordingRef.nullable(),
  }),
  defaults: z.object({
    purpose: z.object({ en: z.string(), zh: z.string() }),
    template: z.object({
      organisationName: z.string(),
      uen: z.string().nullable(),
      contactEmail: z.string().nullable(),
    }),
  }),
  readiness: z.object({ privacyNotice: z.boolean(), purposeStatement: z.boolean() }),
  documents: PrivacyDocuments,
  terms: TermsStatus,
});
export type PrivacySettingsResponse = z.infer<typeof PrivacySettingsResponse>;

// ---- Dashboard API: channels (ONB-10, CHN-12; FEAT-034 §3) ------------------------

export const ChannelKind = z.enum([
  'widget',
  'email',
  'telegram',
  'messenger',
  'instagram',
  'whatsapp',
]);
export type ChannelKind = z.infer<typeof ChannelKind>;
export const ChannelHealthReason = z.enum([
  'credential_revoked',
  'credential_invalid',
  'unreachable',
  'send_rejected',
]);
export type ChannelHealthReason = z.infer<typeof ChannelHealthReason>;
export const ChannelOfflineMode = z.enum(['hidden', 'message']);
export type ChannelOfflineMode = z.infer<typeof ChannelOfflineMode>;
export const CHANNEL_OFFLINE_TEXT_MAX = 300;
const offlineText = z.string().trim().min(1).max(CHANNEL_OFFLINE_TEXT_MAX).nullable();
export const OfflineText = z.object({ en: offlineText, zh: offlineText });
export type OfflineText = z.infer<typeof OfflineText>;

export const ChannelItem = z.object({
  id: z.uuid(),
  kind: ChannelKind,
  /** From the registry ("Website chat widget"). */
  name: z.string(),
  state: z.enum(['live', 'offline']),
  /** Null: never changed (never live). */
  stateChangedAt: z.iso.datetime().nullable(),
  health: z.enum(['ok', 'degraded', 'unknown']),
  healthReason: ChannelHealthReason.nullable(),
  healthCheckedAt: z.iso.datetime().nullable(),
  degradedSince: z.iso.datetime().nullable(),
  /** Registry: false for the widget. */
  checksHealth: z.boolean(),
  /** Widget: both; others: `['message']`. */
  offlineModes: z.array(ChannelOfflineMode).min(1),
  offline: z.object({
    mode: ChannelOfflineMode,
    message: OfflineText,
    defaults: z.object({ en: z.string(), zh: z.string() }),
  }),
  version: z.number().int().positive(),
});
export type ChannelItem = z.infer<typeof ChannelItem>;

export const ChannelsResponse = z.object({
  channels: z.array(ChannelItem),
  /** Empty until FEAT-036 registers a channel with a connect flow. */
  connectable: z.array(z.object({ kind: ChannelKind, name: z.string(), connectPath: z.string() })),
});
export type ChannelsResponse = z.infer<typeof ChannelsResponse>;

export const ChannelStateBody = z.object({ version: z.number().int().positive() });
export type ChannelStateBody = z.infer<typeof ChannelStateBody>;

export const ChannelOfflineBody = z.object({
  mode: ChannelOfflineMode,
  message: OfflineText,
  version: z.number().int().positive(),
});
export type ChannelOfflineBody = z.infer<typeof ChannelOfflineBody>;

// ---- Dashboard API: kill switch (GOV-08; FEAT-057 §3) ------------------------------

export const AiStatus = z.object({
  paused: z.boolean(),
  /** When the current pause started; null while not paused. */
  pausedAt: z.iso.datetime().nullable(),
  /** Channels in state `live` (FEAT-034). 0 and not paused → the pill says "Not live". */
  liveChannels: z.number().int().min(0),
  /** The fallback visitors get while paused, resolved (tenant wording or the default). */
  fallback: z.object({ en: z.string(), zh: z.string() }),
});
export type AiStatus = z.infer<typeof AiStatus>;
export const AiStatusResponse = z.object({ status: AiStatus });
export type AiStatusResponse = z.infer<typeof AiStatusResponse>;

// ---- Dashboard API: two-step verification and re-auth (AUTH-03; FEAT-006 §3) -------------

export const MfaState = z.enum(['ok', 'challenge', 'enrol']);
export type MfaState = z.infer<typeof MfaState>;

export const MfaStatus = z.object({
  /** `challenge`: pass a code first; `enrol`: a workspace requires two-step (§5.2). */
  state: MfaState,
  enrolled: z.boolean(),
  enrolledAt: z.iso.datetime({ offset: true }).nullable(),
  recoveryCodesLeft: z.number().int().min(0),
  /** The user's workspaces that require two-step verification (removal is refused). */
  requiredBy: z.array(z.object({ tenantId: z.uuid(), name: z.string() })),
  /** Set while five wrong codes lock the code challenge (UC-02 3c). */
  lockedUntil: z.iso.datetime({ offset: true }).nullable(),
  email: z.string(),
});
export type MfaStatus = z.infer<typeof MfaStatus>;

/** A code from the authenticator app (6 digits) or a recovery code (`xxxxx-xxxxx`). */
export const MfaCode = z.object({
  method: z.enum(['totp', 'recovery']),
  code: z.string().trim().min(1).max(32),
});
export type MfaCode = z.infer<typeof MfaCode>;

export const MfaEnrolmentStart = z.object({
  /** Base32, for typing into the app by hand. */
  secret: z.string(),
  otpauthUri: z.string().startsWith('otpauth://totp/'),
});
export type MfaEnrolmentStart = z.infer<typeof MfaEnrolmentStart>;

export const MfaEnrolmentConfirm = z.object({ code: z.string().trim().min(1).max(32) });
export type MfaEnrolmentConfirm = z.infer<typeof MfaEnrolmentConfirm>;

/** Shown once (AUTH-03): ten single-use codes. */
export const RecoveryCodes = z.object({ codes: z.array(z.string()).length(10) });
export type RecoveryCodes = z.infer<typeof RecoveryCodes>;

export const ReauthMethod = z.enum(['totp', 'recovery', 'email']);
export type ReauthMethod = z.infer<typeof ReauthMethod>;

export const ReauthStatus = z.object({
  fresh: z.boolean(),
  /** When the 10-minute window closes; null when it's already closed. */
  until: z.iso.datetime({ offset: true }).nullable(),
  methods: z.array(ReauthMethod),
});
export type ReauthStatus = z.infer<typeof ReauthStatus>;

/**
 * 403 from any sensitive action without a fresh re-authentication (AUTH-03). Later
 * features' tests use this one shape; the dashboard's `reauth-dialog` opens with `methods`.
 */
export const ReauthRequired = z.object({
  error: z.literal('reauth_required'),
  message: z.string(),
  methods: z.array(ReauthMethod).min(1),
});
export type ReauthRequired = z.infer<typeof ReauthRequired>;

export const TeamMfa = z.object({
  required: z.boolean(),
  /** Active members of the session's workspace, and how many have two-step on. */
  members: z.number().int().min(0),
  enrolled: z.number().int().min(0),
});
export type TeamMfa = z.infer<typeof TeamMfa>;

export const TeamMfaBody = z.object({ required: z.boolean() });
export type TeamMfaBody = z.infer<typeof TeamMfaBody>;

// ---- Dashboard API: boundary rules (APR-01; FEAT-054 §3) ---------------------------------

export const COMMITMENT_KEYS = [
  'delivery_guarantee',
  'refund',
  'legal_advice',
  'medical_advice',
] as const;
export const CommitmentKey = z.enum(COMMITMENT_KEYS);
export type CommitmentKey = z.infer<typeof CommitmentKey>;
/** Always forbidden: AGT-13 declines advice in code, so these can't be switched off (D6). */
export const LOCKED_COMMITMENTS = ['legal_advice', 'medical_advice'] as const;

export const BOUNDARY_LIMITS = { topics: 25, customCommitments: 10, topicMin: 2, topicMax: 80 };

/** One topic or phrase. */
const Topic = z.string().trim().min(BOUNDARY_LIMITS.topicMin).max(BOUNDARY_LIMITS.topicMax);

const lower = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase();

export const BoundaryRules = z
  .object({
    allowedTopics: z.array(Topic).max(BOUNDARY_LIMITS.topics),
    blockedTopics: z.array(Topic).max(BOUNDARY_LIMITS.topics),
    maxDiscountPct: z.number().int().min(0).max(100),
    quotesNeedApproval: z.boolean(),
    forbiddenCommitments: z.array(CommitmentKey),
    /** The owner's own, such as "same-day delivery". */
    customCommitments: z.array(Topic).max(BOUNDARY_LIMITS.customCommitments),
    /** Business minutes before an undecided approval escalates (APR-04; FEAT-055 §3). */
    approvalSlaMinutes: z.number().int().min(15).max(2_880),
  })
  .superRefine((r, ctx) => {
    // No duplicate in a list, ignoring case and spacing.
    for (const field of ['allowedTopics', 'blockedTopics', 'customCommitments'] as const) {
      const seen = new Set<string>();
      r[field].forEach((v, i) => {
        if (seen.has(lower(v)))
          ctx.addIssue({ code: 'custom', path: [field, i], message: 'duplicate' });
        seen.add(lower(v));
      });
    }
    const allowed = new Set(r.allowedTopics.map(lower));
    r.blockedTopics.forEach((v, i) => {
      if (allowed.has(lower(v)))
        ctx.addIssue({ code: 'custom', path: ['blockedTopics', i], message: 'also_allowed' });
    });
    for (const key of LOCKED_COMMITMENTS)
      if (!r.forbiddenCommitments.includes(key))
        ctx.addIssue({ code: 'custom', path: ['forbiddenCommitments'], message: 'locked' });
  });
export type BoundaryRules = z.infer<typeof BoundaryRules>;

export const BoundaryRulesResponse = z.object({
  rules: BoundaryRules,
  /** Null until the first save; a template prefill is shown but only the defaults are in force. */
  version: z.number().int().positive().nullable(),
  savedAt: z.iso.datetime().nullable(),
  /** Where the shown rules come from: the saved version, the industry template, or the safe defaults. */
  source: z.enum(['saved', 'template', 'default']),
  /** Who can decide approvals (FEAT-055 §3): owners, admins and agents with rights; read-only here. */
  approvers: z.array(
    z.object({ userId: z.uuid(), name: z.string(), role: z.enum(['owner', 'admin', 'agent']) }),
  ),
});
export type BoundaryRulesResponse = z.infer<typeof BoundaryRulesResponse>;

export const SaveBoundaryRulesRequest = z.object({
  /** The version the form was loaded from (null when never saved): optimistic concurrency. */
  version: z.number().int().positive().nullable(),
  rules: BoundaryRules,
});
export type SaveBoundaryRulesRequest = z.infer<typeof SaveBoundaryRulesRequest>;

// ---- Dashboard API: onboarding and go-live (ONB-02, ONB-09; FEAT-035 §3) ---------------------

/** The wizard's steps, in order. */
export const OnboardingStep = z.enum([
  'profile',
  'sources',
  'review',
  'rules',
  'test',
  'website',
  'go_live',
]);
export type OnboardingStep = z.infer<typeof OnboardingStep>;

export const OnboardingProgress = z.object({
  /** `profile` when never saved. */
  currentStep: OnboardingStep,
  /** Partial: a step that's absent was not started. */
  steps: z.partialRecord(OnboardingStep, z.enum(['done', 'skipped'])),
  /** Null until the first go-live. */
  firstLiveAt: z.iso.datetime().nullable(),
});
export type OnboardingProgress = z.infer<typeof OnboardingProgress>;

export const StepOutcomeBody = z.object({ outcome: z.enum(['visited', 'done', 'skipped']) });
export type StepOutcomeBody = z.infer<typeof StepOutcomeBody>;

/** The go-live check's required items, in the order shown. */
export const ReadinessKey = z.enum([
  'profile',
  'approved_fact',
  'disclosure',
  'purpose',
  'notice',
  'terms',
  'rules',
]);
export type ReadinessKey = z.infer<typeof ReadinessKey>;

export const ReadinessResponse = z.object({
  /** Always all seven, in `ReadinessKey` order. */
  items: z.array(z.object({ key: ReadinessKey, ok: z.boolean() })),
  warnings: z.object({
    conflicts: z.number().int().nonnegative(),
    needsReview: z.number().int().nonnegative(),
  }),
  /** Every item ok. */
  ready: z.boolean(),
  /** Purpose statement and privacy notice in place (UX-R4). */
  preLiveForm: z.boolean(),
  firstLiveAt: z.iso.datetime().nullable(),
  /** The Channels page's items, registry order. */
  channels: z.array(ChannelItem),
});
export type ReadinessResponse = z.infer<typeof ReadinessResponse>;

export const GoLiveBody = z.object({
  channels: z
    .array(z.object({ id: z.uuid(), version: z.number().int().positive() }))
    .min(1)
    .max(10),
  /** Required when there are warnings (409 `warnings_unacknowledged` otherwise). */
  acknowledgeWarnings: z.boolean(),
});
export type GoLiveBody = z.infer<typeof GoLiveBody>;

/** 409 from Go live (the check or the Channels page) before the first go-live. */
export const NotReady = z.object({
  error: z.literal('not_ready'),
  missing: z.array(ReadinessKey).min(1),
});
export type NotReady = z.infer<typeof NotReady>;

// ---- Dashboard API: team, invitations and workspaces (DSH-03, AUTH-04; FEAT-007 §3) ---------

/** Never `owner`: ownership moves only by transfer (FEAT-010). */
export const InvitableRole = z.enum(['admin', 'agent']);
export type InvitableRole = z.infer<typeof InvitableRole>;

export const TeamMember = z.object({
  userId: z.uuid(),
  email: z.string(),
  /** The member's profile name (FEAT-008); the page falls back to the email. */
  displayName: z.string().nullable(),
  role: Role,
  status: z.enum(['active', 'deactivated']),
  /** Only ever true for an agent. */
  approvalRights: z.boolean(),
  mfaEnrolled: z.boolean(),
  joinedAt: z.iso.datetime(),
  lastActiveAt: z.iso.datetime().nullable(),
  you: z.boolean(),
});
export type TeamMember = z.infer<typeof TeamMember>;

export const TeamInvitation = z.object({
  id: z.uuid(),
  email: z.string(),
  role: InvitableRole,
  /** The inviter's email. */
  invitedBy: z.string(),
  createdAt: z.iso.datetime(),
  expiresAt: z.iso.datetime(),
  state: z.enum(['pending', 'expired']),
  delivery: z.enum(['sent', 'queued']),
});
export type TeamInvitation = z.infer<typeof TeamInvitation>;

export const TeamResponse = z.object({
  members: z.array(TeamMember),
  invitations: z.array(TeamInvitation),
});
export type TeamResponse = z.infer<typeof TeamResponse>;

export const InviteBody = z.object({ email: MagicLinkRequest.shape.email, role: InvitableRole });
export type InviteBody = z.infer<typeof InviteBody>;

/** Exactly one change per request. */
export const MemberPatch = z.union([
  z.object({ role: InvitableRole }).strict(),
  z.object({ status: z.enum(['active', 'deactivated']) }).strict(),
  z.object({ approvalRights: z.boolean() }).strict(),
]);
export type MemberPatch = z.infer<typeof MemberPatch>;

export const InvitationTokenBody = MagicLinkVerifyBody;
export type InvitationTokenBody = z.infer<typeof InvitationTokenBody>;

export const InvitationLookup = z.object({
  state: z.enum(['valid', 'expired', 'used', 'revoked']),
  tenantName: z.string(),
  role: InvitableRole,
  email: z.string(),
  invitedBy: z.string(),
  /** The signed-in user's email, if the request carried a session. */
  signedInAs: z.string().nullable(),
});
export type InvitationLookup = z.infer<typeof InvitationLookup>;

export const Workspace = z.object({
  id: z.uuid(),
  name: z.string(),
  role: Role,
  current: z.boolean(),
});
export type Workspace = z.infer<typeof Workspace>;
export const WorkspaceList = z.object({ workspaces: z.array(Workspace) });
export type WorkspaceList = z.infer<typeof WorkspaceList>;

// ---- Dashboard API: my account (AUTH-05, AUTH-02; FEAT-008 §3) -------------------------

// Tabs, newlines and other control characters would break the menu and the team list.
// eslint-disable-next-line no-control-regex
const noControlChars = (s: string) => !/[\u0000-\u001f\u007f-\u009f]/.test(s);

/** The profile name shown to the team and, from FEAT-042, visitors. */
export const DisplayName = z
  .string()
  .trim()
  .min(1)
  .max(60)
  .refine(noControlChars, { message: 'Use letters, numbers and punctuation only' });

export const Account = z.object({
  email: z.string(),
  displayName: z.string().nullable(),
  googleLinked: z.boolean(),
  /** A requested change not yet confirmed; `queued` while its emails wait for a retry. */
  pendingEmail: z
    .object({
      email: z.string(),
      requestedAt: z.iso.datetime(),
      expiresAt: z.iso.datetime(),
      delivery: z.enum(['sent', 'queued']),
    })
    .nullable(),
});
export type Account = z.infer<typeof Account>;

/** `null` clears the name. */
export const ProfilePatch = z.object({ displayName: DisplayName.nullable() }).strict();
export type ProfilePatch = z.infer<typeof ProfilePatch>;

export const EmailChangeBody = z.object({ email: MagicLinkRequest.shape.email });
export type EmailChangeBody = z.infer<typeof EmailChangeBody>;

/** The answer to `/email-change/confirm` (its body is `MagicLinkVerifyBody`). */
export const EmailChangeConfirmed = z.object({ email: z.string() });
export type EmailChangeConfirmed = z.infer<typeof EmailChangeConfirmed>;

export const DeviceSession = z.object({
  id: z.uuid(),
  /** "Chrome on Windows", "Safari on iPhone" or "Unknown device" (D6). */
  device: z.string(),
  authMethod: z.enum(['magic_link', 'google']),
  signedInAt: z.iso.datetime(),
  lastActiveAt: z.iso.datetime(),
  current: z.boolean(),
});
export type DeviceSession = z.infer<typeof DeviceSession>;

/** Live sessions only, this device first, then by last activity. */
export const DeviceSessionList = z.object({ sessions: z.array(DeviceSession) });
export type DeviceSessionList = z.infer<typeof DeviceSessionList>;

// ---- Dashboard API: inbox (INB-01, INB-04, INB-08; FEAT-042 §3) --------------------------

/** `open` = every state but closed; `flagged` = flagged in any state (D9). */
export const InboxView = z.enum(['open', 'escalated', 'approval', 'flagged', 'closed']);
export type InboxView = z.infer<typeof InboxView>;

export const InboxCounts = z.object({
  open: z.number().int().min(0),
  escalated: z.number().int().min(0),
  approval: z.number().int().min(0),
  flagged: z.number().int().min(0),
});
export type InboxCounts = z.infer<typeof InboxCounts>;

export const ConversationListQuery = z.object({
  view: InboxView.default('open'),
  channel: ConversationChannel.optional(),
  /** Opaque keyset cursor from `nextCursor`; a malformed one is 400 `bad_cursor`. */
  cursor: z.string().min(1).max(200).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(25),
  /**
   * INB-01 by assignee: the current owner, else the open escalation's assignee (FEAT-043 D7,
   * FEAT-044 §3): me, nobody (neither), or a member's ID.
   */
  assignee: z.union([z.literal('me'), z.literal('none'), z.uuid()]).optional(),
});
export type ConversationListQuery = z.infer<typeof ConversationListQuery>;

export const ConversationList = z.object({
  conversations: z.array(ConversationSummary),
  nextCursor: z.string().nullable(),
  counts: InboxCounts,
});
export type ConversationList = z.infer<typeof ConversationList>;

/** A message as staff see it: with the facts an AI answer used (the widget's `Message` has none). */
export const ThreadMessage = Message.extend({
  factIds: z.array(z.uuid()),
  /** The card's kind only, never its prefill (FEAT-049 §3); `quote` FEAT-055, `withdraw` FEAT-051, `handoff`/`moved` FEAT-038. */
  card: z.enum(['consent', 'lead_form', 'quote', 'withdraw', 'handoff', 'moved']).nullable(),
  /** The team member behind a staff message or notice (FEAT-043): "You" on your own. */
  authorUserId: z.uuid().nullable(),
});
export type ThreadMessage = z.infer<typeof ThreadMessage>;

/**
 * A lifecycle or flag change, read from the audit log (D7). FEAT-043 adds the take-over
 * reasons; a hand-over request has no `to` (it isn't a state change) and names its `subject`.
 */
export const ThreadEvent = z.object({
  at: z.iso.datetime({ offset: true }),
  /**
   * FEAT-049 adds `consent` (agreed, declined) and `lead` (created, updated); FEAT-055
   * `approval_drafted`, `approval_decided` (reason = the outcome) and `approval_expired`.
   * FEAT-038 adds `moved`: the chat continued on `channel` ("Moved to Telegram").
   */
  kind: z.enum([
    'state',
    'flagged',
    'consent',
    'lead',
    'approval_drafted',
    'approval_decided',
    'approval_expired',
    'moved',
  ]),
  to: ConversationStatus.nullable(),
  from: ConversationStatus.nullable(),
  reason: z
    .union([
      CloseReason,
      z.enum([
        'reopened',
        'abuse',
        'crisis',
        'taken_over',
        'handed_back',
        'taken_from',
        'handover_requested',
        'escalated',
        'agreed',
        'declined',
        'created',
        'updated',
        'approved',
        'edited_approved',
        'rejected',
        'undeliverable',
        'auto',
      ]),
    ])
    .nullable(),
  actor: z.object({
    type: z.enum(['user', 'agent', 'visitor', 'system']),
    name: z.string().nullable(),
  }),
  /** Whom a request or a take-from was about (FEAT-043); null otherwise. */
  subject: z.object({ name: z.string().nullable() }).nullable(),
  /** On an `escalated` divider: what started it (FEAT-044). */
  source: EscalationSource.optional(),
  /** On a `moved` divider: the channel the chat continues on (FEAT-038). */
  channel: z.enum(['telegram', 'email']).optional(),
});
export type ThreadEvent = z.infer<typeof ThreadEvent>;

/** Intent signals, mapped from triage's task kinds (D4). */
export const IntentSignal = z.enum([
  'asked_questions',
  'wants_to_order',
  'left_details',
  'asked_for_person',
  'switch_channel',
  'privacy_request',
  'out_of_scope',
  'abuse',
  'crisis',
]);
export type IntentSignal = z.infer<typeof IntentSignal>;

export const LeadStatus = z.enum(['new', 'contacted', 'won', 'lost']);
export type LeadStatus = z.infer<typeof LeadStatus>;

// Lead scoring shapes (LED-03; FEAT-050 §3), here because the sidebar's LeadSummary and the
// lead settings carry them; the leads routes are in "Dashboard API: leads" at the end.
export const LeadScore = z.enum(['hot', 'warm', 'cold']);
export type LeadScore = z.infer<typeof LeadScore>;
/** Why a lead scored as it did; the dashboard words each code (FEAT-050 ui-design). */
export const ScoreReasonCode = z.enum([
  'keyword',
  'budget_met',
  'budget_below',
  'wants_to_order',
  'both_contacts',
  'need_given',
  'timing_given',
  'returning',
]);
export type ScoreReasonCode = z.infer<typeof ScoreReasonCode>;
export const ScoreReason = z.object({
  code: ScoreReasonCode,
  points: z.number().int(),
  /** The matched keyword or the minimum budget in whole S$; null for the rest. */
  detail: z.string().max(80).nullable(),
});
export type ScoreReason = z.infer<typeof ScoreReason>;
/** Null: captured before FEAT-050 and not rescored yet. */
export const LeadScoring = z
  .object({
    score: LeadScore,
    points: z.number().int(),
    reasons: z.array(ScoreReason),
    at: z.iso.datetime({ offset: true }),
  })
  .nullable();
export type LeadScoring = z.infer<typeof LeadScoring>;

/**
 * Owner-set scoring criteria (SCR-APP-043; FEAT-050 D2). Keywords 1–40 chars after trimming,
 * at most 20, unique ignoring case (the leads module stores them case-folded).
 */
export const Qualification = z.object({
  keywords: z
    .array(z.string().trim().min(1).max(40))
    .max(20)
    .refine((ks) => new Set(ks.map((k) => k.normalize('NFKC').toLowerCase())).size === ks.length, {
      message: 'duplicate_keyword',
    }),
  /** Whole S$, 1–10,000,000; null = no budget criterion. */
  minBudget: z.number().int().min(1).max(10_000_000).nullable(),
});
export type Qualification = z.infer<typeof Qualification>;

/** The conversation's contact's lead and the consent it was captured under (FEAT-049 §3). */
export const LeadSummary = z.object({
  id: z.uuid(),
  status: LeadStatus,
  updatedAt: z.iso.datetime({ offset: true }),
  consent: z.object({
    enquiryAt: z.iso.datetime({ offset: true }),
    /** FEAT-051 adds `withdrawn` (the sidebar's "Offers: stopped"). */
    marketing: z
      .object({ agreed: z.boolean(), at: z.iso.datetime({ offset: true }), withdrawn: z.boolean() })
      .nullable(),
    /** FEAT-051: when the contact withdrew consent (the latest enquiry row); null = not withdrawn. */
    withdrawnAt: z.iso.datetime({ offset: true }).nullable(),
  }),
  /** FEAT-050: the lead's score, shown in the sidebar's Lead section. */
  scoring: LeadScoring,
});
export type LeadSummary = z.infer<typeof LeadSummary>;

export const ContextSidebar = z.object({
  contact: z.object({
    /** The contact behind the conversation once they left details (FEAT-049); null fields otherwise. */
    contactId: z.uuid().nullable(),
    name: z.string().nullable(),
    email: z.string().nullable(),
    /** Formatted `+65 9123 4567`. */
    phone: z.string().nullable(),
    /** The Telegram `@username`, without the `@` (FEAT-037 §3); null elsewhere. */
    telegramUsername: z.string().nullable(),
    label: z.string(),
    firstSeenAt: z.iso.datetime({ offset: true }),
    previousConversations: z.number().int().min(0),
    /** FEAT-039 §3: the shown email / Telegram account is a verified identity of this contact. */
    verified: z.object({ email: z.boolean(), telegram: z.boolean() }),
    /** Other contacts that share an identifier with this one (capped at 5; FEAT-039 §5.2). */
    duplicates: z.number().int().min(0),
  }),
  channel: ConversationChannel,
  intents: z.array(z.object({ signal: IntentSignal, count: z.number().int().min(1) })),
  lead: LeadSummary.nullable(),
  facts: z.array(FactChip.extend({ uses: z.number().int().min(1) })),
  /** The conversation's pending approval (FEAT-055 §5.3), filled by the api; null without one. */
  approval: z
    .object({
      id: z.uuid(),
      status: z.literal('pending'),
      slaDueAt: z.iso.datetime({ offset: true }),
    })
    .nullable(),
  /** Web context (INB-04; FEAT-029 §5.7): current page always; the rest only in `full` scope. */
  web: WebContext,
});
export type ContextSidebar = z.infer<typeof ContextSidebar>;

export const ConversationThread = z.object({
  conversation: ConversationSummary.extend({
    version: z.number().int().min(0),
    createdAt: z.iso.datetime({ offset: true }),
  }),
  messages: z.array(ThreadMessage),
  hasEarlier: z.boolean(),
  events: z.array(ThreadEvent),
  /** `sidebar.facts` also labels the inline chips: it covers every agent message. */
  sidebar: ContextSidebar,
});
export type ConversationThread = z.infer<typeof ConversationThread>;

export const ThreadPageQuery = z.object({
  before: z.coerce.number().int().positive().optional(),
});
export const ThreadPage = z.object({
  messages: z.array(ThreadMessage),
  hasEarlier: z.boolean(),
});
export type ThreadPage = z.infer<typeof ThreadPage>;

export const CloseConversationBody = z.object({ version: z.number().int().min(0) }).strict();
export const CloseConversationResponse = z.object({ conversation: ConversationSummary });

// ---- Dashboard API: takeover (INB-02, INB-09; FEAT-043 §3) --------------------------------

/** Take over at `version`; `from` takes it from that owner (owners and admins only, D1). */
export const TakeOverBody = z
  .object({ version: z.number().int().min(0), from: z.uuid().optional() })
  .strict();
export type TakeOverBody = z.infer<typeof TakeOverBody>;
export const HandBackBody = z.object({ version: z.number().int().min(0) }).strict();
export type HandBackBody = z.infer<typeof HandBackBody>;
/** A staff reply; a retry with the same `clientMessageId` returns the stored message. */
export const StaffMessageBody = z
  .object({
    body: z.string().trim().min(1).max(4000),
    clientMessageId: z.string().min(8).max(64),
    /** The suggested reply this message started from (FEAT-045); a bad ID is ignored (D7). */
    suggestionId: z.uuid().optional(),
  })
  .strict();
export type StaffMessageBody = z.infer<typeof StaffMessageBody>;
export const StaffMessageResponse = z.object({ message: ThreadMessage });
export type StaffMessageResponse = z.infer<typeof StaffMessageResponse>;
/** The new state and the visitor-facing notice it stored ("Visitor sees: …"). */
export const TakeoverResult = z.object({ conversation: ConversationSummary, notice: Message });
export type TakeoverResult = z.infer<typeof TakeoverResult>;
export const InboxMember = z.object({ userId: z.uuid(), name: z.string() });
export type InboxMember = z.infer<typeof InboxMember>;
/** 409 `owned`: someone else has it (or `from` no longer does); names who (INB-09). */
export const OwnedError = ErrorBody.extend({ error: z.literal('owned'), owner: InboxMember });
export type OwnedError = z.infer<typeof OwnedError>;
/** The assignee filter's options: the tenant's active members, sorted by name. */
export const InboxMembers = z.object({ members: z.array(InboxMember) });
export type InboxMembers = z.infer<typeof InboxMembers>;
/**
 * To one member only, on `channels.member(tenant, user)`, forwarded by `/ws` to that member's
 * sockets: someone asks for their conversation, or an owner or admin took it from them (D1).
 */
export const MemberEvent = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('handover_requested'),
    conversationId: z.uuid(),
    by: InboxMember,
  }),
  z.object({ type: z.literal('taken_from_you'), conversationId: z.uuid(), by: InboxMember }),
  /** FEAT-010 §3: an accepted ownership transfer changed this member's role; refetch `/me`. */
  z.object({ type: z.literal('role_changed') }),
]);
export type MemberEvent = z.infer<typeof MemberEvent>;

// ---- Dashboard API: notifications (LED-04, DSH-09; FEAT-052 §3) ---------------------------

/** The events a member can turn on or off (LED-04's three; the internal test alert isn't one). */
export const AlertEvent = z.enum([
  'escalation',
  'approval_pending',
  'hot_lead',
  'consent_withdrawn',
  /** A channel stopped working (CHN-12; FEAT-037 §5.5); listed for `settings.manage` only. */
  'channel_degraded',
]);
export type AlertEvent = z.infer<typeof AlertEvent>;
/** FEAT-048 adds `push`. */
export const NotificationChannel = z.enum(['email', 'telegram']);
export type NotificationChannel = z.infer<typeof NotificationChannel>;
/** "HH:MM", Singapore time. */
export const ClockTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
/** Quiet hours may cross midnight; the same start and end is refused (`same_time`). */
export const QuietHours = z
  .object({ enabled: z.boolean(), start: ClockTime, end: ClockTime })
  .refine((q) => q.start !== q.end, { path: ['end'], message: 'same_time' });
export type QuietHours = z.infer<typeof QuietHours>;
/** One boolean per channel; `telegram` absent = unchanged (FEAT-037 §3). */
export const EventPref = z.object({
  event: AlertEvent,
  email: z.boolean(),
  telegram: z.boolean().optional(),
});
export type EventPref = z.infer<typeof EventPref>;
/** The signed-in member's own Telegram link for alerts (D1). */
export const TelegramAlertLink = z.object({
  state: z.enum(['not_linked', 'pending', 'linked']),
  /** The member's own Telegram first name, once linked. */
  name: z.string().nullable(),
  linkedAt: z.iso.datetime({ offset: true }).nullable(),
});
export type TelegramAlertLink = z.infer<typeof TelegramAlertLink>;
/**
 * A member's preferences in the current business. `events` lists only the events this member
 * can receive (D9), in the order escalation, approval_pending, hot_lead, consent_withdrawn.
 */
export const NotificationPrefs = z.object({
  channels: z.array(NotificationChannel),
  events: z.array(EventPref),
  quietHours: QuietHours,
  timeZone: z.literal('Asia/Singapore'),
  sendTo: z.object({
    email: z.string(),
    /** Null: the business has no Telegram bot, so the page shows no Telegram column. */
    telegram: TelegramAlertLink.nullable(),
  }),
});
export type NotificationPrefs = z.infer<typeof NotificationPrefs>;
/** Events not listed keep their stored setting. */
export const NotificationPrefsBody = z
  .object({ events: z.array(EventPref).max(AlertEvent.options.length), quietHours: QuietHours })
  .strict()
  .refine((b) => new Set(b.events.map((e) => e.event)).size === b.events.length, {
    path: ['events'],
    message: 'duplicate_event',
  });
export type NotificationPrefsBody = z.infer<typeof NotificationPrefsBody>;
/** `telegram`: the test also went to the member's linked Telegram (FEAT-037). */
export const TestAlertResult = z.object({ sentTo: z.string(), telegram: z.boolean() });
export type TestAlertResult = z.infer<typeof TestAlertResult>;
/** 429: one test alert a minute per member (D11). */
export const RateLimitedError = ErrorBody.extend({
  error: z.literal('rate_limited'),
  retryAfterSeconds: z.number().int(),
});
export type RateLimitedError = z.infer<typeof RateLimitedError>;

// ---- Escalation (INB-05, CHN-13; FEAT-044 §3) ---------------------------------------------

/** `POST /widget/v1/conversations/:id/escalate`: the stored notice; null for `with_person` and a repeat. */
export const EscalateResponse = z.object({
  status: z.enum(['escalated', 'already_escalated', 'with_person']),
  notice: Message.nullable(),
});
export type EscalateResponse = z.infer<typeof EscalateResponse>;

export const EscalationMode = z.enum(['round_robin', 'person']);
export type EscalationMode = z.infer<typeof EscalationMode>;

/**
 * The tenant's routing (D2, D4). `personInactive`: the named person is no longer an active
 * member, so escalations fall back to round-robin.
 */
export const EscalationRouting = z.object({
  mode: EscalationMode,
  personUserId: z.uuid().nullable(),
  reminderMinutes: z.number().int().min(1).max(240),
  personInactive: z.boolean(),
});
export type EscalationRouting = z.infer<typeof EscalationRouting>;

/** `mode = 'person'` needs `personUserId` (`person_required`). */
export const EscalationRoutingBody = z
  .object({
    mode: EscalationMode,
    personUserId: z.uuid().nullable(),
    reminderMinutes: z.number().int().min(1).max(240),
  })
  .strict()
  .refine((b) => b.mode !== 'person' || b.personUserId !== null, {
    path: ['personUserId'],
    message: 'person_required',
  });
export type EscalationRoutingBody = z.infer<typeof EscalationRoutingBody>;

// ---- Dashboard API: suggested replies (INB-03; FEAT-045 §3) ------------------------------

/** Why there is no draft: it failed the checks, or nothing could be answered. */
export const SuggestionNone = z.enum(['no_checked_answer', 'unavailable']);
export type SuggestionNone = z.infer<typeof SuggestionNone>;
export const Suggestion = z.object({
  id: z.uuid(),
  text: z.string(),
  facts: z.array(FactChip),
  /** The visitor message the draft answers. */
  forMessageId: z.uuid(),
  forSeq: z.int(),
  language: z.enum(['en', 'zh']),
  createdAt: z.iso.datetime({ offset: true }),
});
export type Suggestion = z.infer<typeof Suggestion>;
export const SuggestionResponse = z
  .object({ suggestion: Suggestion.nullable(), none: SuggestionNone.nullable() })
  .refine((r) => (r.suggestion === null) !== (r.none === null), {
    message: 'exactly one of suggestion and none',
  });
export type SuggestionResponse = z.infer<typeof SuggestionResponse>;
export const SuggestionRequest = z.object({}).strict();
export type SuggestionRequest = z.infer<typeof SuggestionRequest>;

// ---- Dashboard API: conversation search (INB-11; FEAT-046 §3) ----------------------------

/** Code points, so a Chinese name or an emoji counts as typed. */
const codePoints = (s: string) => [...s].length;

/**
 * `POST /api/v1/conversations/search`. A POST so the text never lands in a URL, a request
 * log or browser history (D3). The tenant comes from the session, never the body (strict).
 */
export const ConversationSearchRequest = z.strictObject({
  /** Trimmed and whitespace-collapsed; 2–100 characters (code points). */
  q: z
    .string()
    .max(1000)
    .transform((s) => s.replace(/\s+/gu, ' ').trim())
    .refine((s) => codePoints(s) >= 2, { message: 'at least 2 characters' })
    .refine((s) => codePoints(s) <= 100, { message: 'at most 100 characters' }),
  cursor: z.string().min(1).max(200).optional(),
  limit: z.number().int().min(1).max(50).default(25),
});
export type ConversationSearchRequest = z.infer<typeof ConversationSearchRequest>;

export const SearchMatch = z.object({
  /** `contact`: the contact's name, email or phone matched, no message did (FEAT-049 §5.5). */
  source: z.enum(['message', 'contact']).default('message'),
  field: z.enum(['name', 'email', 'phone']).nullable().default(null),
  /** Null for a contact hit. */
  messageId: z.uuid().nullable(),
  author: z.enum(['visitor', 'agent', 'staff', 'system']).nullable(),
  at: z.iso.datetime({ offset: true }),
  /** ≤ 160 characters of the message around the first hit; '…' marks a cut. */
  excerpt: z.string(),
  /** Hits inside `excerpt`, UTF-16 offsets, sorted, non-overlapping; may be empty. */
  ranges: z.array(z.object({ start: z.int().min(0), end: z.int().min(1) })).max(10),
});
export type SearchMatch = z.infer<typeof SearchMatch>;

export const ConversationSearchResult = z.object({
  conversation: ConversationSummary,
  match: SearchMatch,
});
export type ConversationSearchResult = z.infer<typeof ConversationSearchResult>;

export const ConversationSearchResults = z.object({
  results: z.array(ConversationSearchResult),
  nextCursor: z.string().nullable(),
});
export type ConversationSearchResults = z.infer<typeof ConversationSearchResults>;

// ---- Leads and consent (LED-01, LED-02, LED-08, LED-09; FEAT-049 §3) ---------------------

const MarketingAnswer = z.strictObject({ wordingId: z.uuid(), agreed: z.boolean() });

/** `POST /widget/v1/conversations/:id/consent`. */
export const ConsentBody = z.strictObject({
  purposeWordingId: z.uuid(),
  agreed: z.boolean(),
  /** Present iff the card showed the opt-in; `agreed` false unless ticked. */
  marketing: MarketingAnswer.optional(),
});
export type ConsentBody = z.infer<typeof ConsentBody>;
/** Null when declined. */
export const ConsentResponse = z.object({ consentId: z.uuid().nullable() });
export type ConsentResponse = z.infer<typeof ConsentResponse>;

/** `POST /widget/v1/conversations/:id/lead`. */
export const LeadSubmitBody = z.strictObject({ consentId: z.uuid(), fields: LeadInput });
export type LeadSubmitBody = z.infer<typeof LeadSubmitBody>;
export const LeadSubmitResponse = z.object({
  status: z.enum(['created', 'updated']),
  notice: Message,
});
export type LeadSubmitResponse = z.infer<typeof LeadSubmitResponse>;

/** `POST /widget/v1/contact`: the fallback contact form (SCR-WGT-005), consent and details in one. */
export const ContactFormBody = z.strictObject({
  conversationId: z.uuid().optional(),
  purposeWordingId: z.uuid(),
  agreed: z.literal(true),
  marketing: MarketingAnswer.optional(),
  fields: LeadInput,
});
export type ContactFormBody = z.infer<typeof ContactFormBody>;
export const ContactFormResponse = z.object({ status: z.enum(['created', 'updated']) });
export type ContactFormResponse = z.infer<typeof ContactFormResponse>;

/** 422 for the three lead routes: per-field codes the widget renders inline. */
export const LeadFieldErrors = z.object({
  error: z.literal('invalid_fields'),
  fields: z.partialRecord(LeadFieldKey, z.enum(['required', 'invalid'])),
  /** True when neither phone nor email was given (D6). */
  needsContact: z.boolean(),
});
export type LeadFieldErrors = z.infer<typeof LeadFieldErrors>;

/** 409 on the lead routes; `wording_changed` carries the current config for the card to re-ask. */
export const LeadConflict = z.object({
  error: z.enum(['wording_changed', 'consent_required', 'not_capturing']),
  leadCapture: LeadCaptureConfig.nullable().optional(),
});
export type LeadConflict = z.infer<typeof LeadConflict>;

/** `GET`/`PUT /api/v1/settings/leads` (SCR-APP-043). */
export const LeadSettings = z.object({
  /** 0 = never saved (defaults shown). */
  version: z.number().int().min(0),
  fields: LeadFields,
  marketing: z.object({
    enabled: z.boolean(),
    text: z.object({ en: z.string(), zh: z.string().nullable() }),
    wording: WordingRef.nullable(),
  }),
  /** Read-only here; edited on Privacy and data (SCR-APP-047). */
  purpose: z.object({
    text: z.object({ en: z.string(), zh: z.string().nullable() }),
    saved: z.boolean(),
  }),
  /** FEAT-050: scoring criteria; an F&B tenant that never saved sees its template's keywords. */
  qualification: Qualification,
});
export type LeadSettings = z.infer<typeof LeadSettings>;
/** `PUT /api/v1/settings/leads` answer: the saved settings and how many open leads were rescored. */
export const LeadSettingsSaved = LeadSettings.extend({ rescored: z.number().int().min(0) });
export type LeadSettingsSaved = z.infer<typeof LeadSettingsSaved>;

export const LeadSettingsBody = z.strictObject({
  version: z.number().int().min(0),
  fields: LeadFields,
  marketing: z.strictObject({
    enabled: z.boolean(),
    text: z.object({ en: z.string().trim().max(600), zh: z.string().trim().max(600).nullable() }),
  }),
  /** FEAT-050; absent keeps the saved criteria (a FEAT-049 client). */
  qualification: z.strictObject(Qualification.shape).optional(),
});
export type LeadSettingsBody = z.infer<typeof LeadSettingsBody>;

// ---- Dashboard API: approvals (APR-02, APR-04, APR-06; FEAT-055 §3) ----------------------

export const ApprovalKind = z.enum(['quote', 'discount', 'commitment']);
export type ApprovalKind = z.infer<typeof ApprovalKind>;
export const ApprovalStatus = z.enum([
  'pending',
  'approved',
  'edited_approved',
  'rejected',
  'expired',
  'undeliverable',
]);
export type ApprovalStatus = z.infer<typeof ApprovalStatus>;

export const APPROVAL_LIMITS = { lines: 20, note: 500, reason: 500 } as const;

/** What the visitor would get: lines, a discount and the staff's words (sent as written). */
export const ApprovalTerms = z
  .object({
    lines: z.array(ApprovalLine).max(APPROVAL_LIMITS.lines),
    discountPct: z.number().int().min(0).max(100),
    /** Staff's words to the visitor (delivery date, custom work); sent as written. */
    note: z.string().max(APPROVAL_LIMITS.note),
  })
  .strict();
export type ApprovalTerms = z.infer<typeof ApprovalTerms>;

export const ApprovalSummary = z.object({
  id: z.uuid(),
  kind: ApprovalKind,
  status: ApprovalStatus,
  conversationId: z.uuid(),
  contactName: z.string().nullable(),
  /** "200 × Vanilla cupcake · 15% off", built in code. */
  headline: z.string(),
  totalCents: z.number().int().nullable(),
  createdAt: z.iso.datetime({ offset: true }),
  slaDueAt: z.iso.datetime({ offset: true }),
  expiresAt: z.iso.datetime({ offset: true }),
  urgent: z.boolean(),
  breached: z.boolean(),
  afterHours: z.boolean(),
  aboveMaxDiscount: z.boolean(),
});
export type ApprovalSummary = z.infer<typeof ApprovalSummary>;

export const ApprovalList = z.object({
  items: z.array(ApprovalSummary),
  nextCursor: z.string().nullable(),
  pendingCount: z.number().int().min(0),
});
export type ApprovalList = z.infer<typeof ApprovalList>;

export const ApprovalListQuery = z.object({
  view: z.enum(['pending', 'decided']).default('pending'),
  cursor: z.string().max(200).optional(),
});
export type ApprovalListQuery = z.infer<typeof ApprovalListQuery>;

export const ApprovalPrice = z.object({
  factId: z.uuid(),
  version: z.number().int(),
  name: z.string(),
  priceCents: z.number().int(),
  unit: z.string().nullable(),
  /** The fact's visitor-visible version is still this one. */
  current: z.boolean(),
});
export type ApprovalPrice = z.infer<typeof ApprovalPrice>;

export const ApprovalDetail = ApprovalSummary.extend({
  request: z.object({
    items: z.string().nullable(),
    quantity: z.string().nullable(),
    date: z.string().nullable(),
    discountPct: z.number().int().nullable(),
  }),
  draft: ApprovalTerms,
  draftTotals: ApprovalTotals,
  final: ApprovalTerms.nullable(),
  finalTotals: ApprovalTotals.nullable(),
  prices: z.array(ApprovalPrice),
  /** The latest messages up to the request. */
  excerpt: z.array(ThreadMessage).max(10),
  maxDiscountPct: z.number().int(),
  decision: z
    .object({
      by: z.object({ userId: z.uuid(), name: z.string() }).nullable(),
      at: z.iso.datetime({ offset: true }),
      reason: z.string().nullable(),
    })
    .nullable(),
  version: z.number().int(),
  /** `Me.canApprove` and still pending. */
  canDecide: z.boolean(),
});
export type ApprovalDetail = z.infer<typeof ApprovalDetail>;

export const ApprovalDecision = z.discriminatedUnion('action', [
  z.object({ action: z.literal('approve'), version: z.number().int() }).strict(),
  z
    .object({ action: z.literal('edit_approve'), version: z.number().int(), terms: ApprovalTerms })
    .strict(),
  z
    .object({
      action: z.literal('reject'),
      version: z.number().int(),
      reason: z.string().trim().min(1).max(APPROVAL_LIMITS.reason),
    })
    .strict(),
]);
export type ApprovalDecision = z.infer<typeof ApprovalDecision>;

/** 409: someone decided first, or the row changed since it was loaded. */
export const AlreadyDecided = z.object({
  error: z.literal('already_decided'),
  approval: ApprovalDetail,
});
export type AlreadyDecided = z.infer<typeof AlreadyDecided>;

// ---- Approval links (APR-03; FEAT-056 §3) ----------------------------------------------

/** `POST /api/v1/approval-links/open`. The token is `@kaki/approvals`' format (FEAT-056 §3). */
export const ApprovalLinkBody = z.object({ token: z.string().min(1).max(1000) });
export type ApprovalLinkBody = z.infer<typeof ApprovalLinkBody>;

/** Not signed in, or two-step owed, is a state, never a 401 (the dashboard routes 401s itself). */
export const ApprovalLinkOpened = z.discriminatedUnion('state', [
  z.object({ state: z.literal('opened'), approvalId: z.uuid(), switched: z.boolean() }),
  z.object({ state: z.literal('sign_in') }),
  z.object({ state: z.literal('two_step') }),
  z.object({ state: z.literal('two_step_setup') }),
]);
export type ApprovalLinkOpened = z.infer<typeof ApprovalLinkOpened>;

/** Error codes of the open route, with their HTTP status. */
export const APPROVAL_LINK_ERRORS = {
  /** Malformed, bad signature or unknown version. */
  link_invalid: 400,
  /** Past its expiry (checked before sign-in, D6). */
  link_expired: 410,
  /** The nonce was already consumed (also the loser of a race). */
  link_used: 409,
  /** Signed in as someone other than the link's recipient (D7: nothing consumed). */
  wrong_account: 403,
  /** The recipient is no longer an active member of that business. */
  not_member: 403,
} as const;
export type ApprovalLinkError = keyof typeof APPROVAL_LINK_ERRORS;

// ---- Dashboard API: leads (LED-03, LED-05, LED-08; FEAT-050 §3) ----------------------------

/** Chat when the lead was captured in a conversation, else the contact form (FEAT-049 D9). */
export const LeadSource = z.enum(['chat', 'contact_form']);
export type LeadSource = z.infer<typeof LeadSource>;
/**
 * The contact's latest marketing answer; null = not asked (LED-08). FEAT-051: `withdrawn` =
 * that answer is a withdrawal (`agreed` is then false).
 */
export const LeadMarketing = z
  .object({ agreed: z.boolean(), at: z.iso.datetime({ offset: true }), withdrawn: z.boolean() })
  .nullable();
export type LeadMarketing = z.infer<typeof LeadMarketing>;

export const LeadRow = z.object({
  id: z.uuid(),
  version: z.number().int().min(1),
  name: z.string().nullable(),
  email: z.string().nullable(),
  /** Formatted `+65 9123 4567`. */
  phone: z.string().nullable(),
  /** The first 120 characters in the list; the full text on the detail. */
  need: z.string().nullable(),
  status: LeadStatus,
  scoring: LeadScoring,
  source: LeadSource,
  marketing: LeadMarketing,
  /** FEAT-051: the contact's latest enquiry row is a withdrawal (§5.1); null = usable. */
  consentWithdrawnAt: z.iso.datetime({ offset: true }).nullable(),
  createdAt: z.iso.datetime({ offset: true }),
  updatedAt: z.iso.datetime({ offset: true }),
});
export type LeadRow = z.infer<typeof LeadRow>;

export const LeadStatusFilter = z.enum(['open', 'new', 'contacted', 'won', 'lost', 'all']);
export type LeadStatusFilter = z.infer<typeof LeadStatusFilter>;

/** `GET /api/v1/leads` query. `open` = new + contacted. */
export const LeadsQuery = z.object({
  status: LeadStatusFilter.default('open'),
  score: LeadScore.optional(),
  /** Opaque keyset (updated_at, id). */
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
export type LeadsQuery = z.infer<typeof LeadsQuery>;

export const LeadList = z.object({
  items: z.array(LeadRow),
  nextCursor: z.string().nullable(),
  /** All four statuses, ignoring the score filter. */
  counts: z.record(LeadStatus, z.number().int().min(0)),
});
export type LeadList = z.infer<typeof LeadList>;

/**
 * One consent row of the contact with the exact wording shown (LED-02; AC-8). FEAT-051: a
 * withdrawal has no wording; a dashboard one names the staff member who recorded it.
 */
export const LeadConsentRecord = z.object({
  id: z.uuid(),
  purpose: z.enum(['enquiry', 'marketing']),
  decision: z.enum(['agreed', 'declined', 'withdrawn']),
  at: z.iso.datetime({ offset: true }),
  channel: z.enum(['widget', 'dashboard']),
  conversationId: z.uuid().nullable(),
  wording: z.object({ id: z.uuid(), version: z.number().int(), text: z.string() }).nullable(),
  recordedBy: z.string().nullable(),
});
export type LeadConsentRecord = z.infer<typeof LeadConsentRecord>;

export const LeadConversation = z.object({
  id: z.uuid(),
  status: ConversationStatus,
  startedAt: z.iso.datetime({ offset: true }),
  lastMessageAt: z.iso.datetime({ offset: true }),
});
export type LeadConversation = z.infer<typeof LeadConversation>;

/** `GET /api/v1/leads/:id` (SCR-APP-033). */
export const LeadDetail = LeadRow.extend({
  budget: z.string().nullable(),
  preferredTime: z.string().nullable(),
  captures: z.number().int().min(1),
  contactId: z.uuid(),
  /** Every consent row of the contact, newest first. */
  consents: z.array(LeadConsentRecord),
  /** The contact's conversations, newest first, at most 20. */
  conversations: z.array(LeadConversation).max(20),
  canManage: z.boolean(),
  canExport: z.boolean(),
  /** FEAT-039 D6: the lead was superseded by this one when its contact was merged. */
  supersededBy: z.uuid().nullable(),
});
export type LeadDetail = z.infer<typeof LeadDetail>;

/** `POST /api/v1/leads/:id/status` (D4: any move, compare-and-set on `version`). */
export const LeadStatusBody = z.strictObject({
  status: LeadStatus,
  version: z.number().int().min(1),
});
export type LeadStatusBody = z.infer<typeof LeadStatusBody>;

/** 409 on a status change: `stale` carries the current row. */
export const LeadConflict409 = z.object({
  error: z.enum(['stale', 'open_lead_exists']),
  lead: LeadRow.optional(),
});
export type LeadConflict409 = z.infer<typeof LeadConflict409>;

/** `POST /api/v1/leads/export` (D1): filters in the body, never personal data in a URL. */
export const LeadExportBody = z.strictObject({
  status: LeadStatusFilter.default('open'),
  score: LeadScore.optional(),
});
export type LeadExportBody = z.infer<typeof LeadExportBody>;

/** Above this many rows the export answers 413 `too_many` (D1). */
export const LEAD_EXPORT_MAX = 10_000;

// ---- Consent withdrawal (LED-07; FEAT-051 §3) ------------------------------------------------

/** `all` stops every use of the contact's details; `marketing` only stops offers (D1). */
export const WithdrawScope = z.enum(['all', 'marketing']);
export type WithdrawScope = z.infer<typeof WithdrawScope>;

/** `POST /widget/v1/conversations/:id/withdraw`: the agent message carrying the withdraw card. */
export const WithdrawBody = z.strictObject({ messageId: z.uuid(), scope: WithdrawScope });
export type WithdrawBody = z.infer<typeof WithdrawBody>;

/** 201: `already_withdrawn` and `nothing_held` write nothing and carry no notice. */
export const WithdrawResponse = z.object({
  status: z.enum(['withdrawn', 'already_withdrawn', 'nothing_held']),
  notice: Message.nullable(),
});
export type WithdrawResponse = z.infer<typeof WithdrawResponse>;

/** `POST /api/v1/leads/:id/withdraw` (UC-28 1a; `leads.manage`): answers the `LeadDetail`. */
export const LeadWithdrawBody = z.strictObject({ scope: WithdrawScope });
export type LeadWithdrawBody = z.infer<typeof LeadWithdrawBody>;

// ---- Dashboard API: email channel (CHN-04, CHN-10; FEAT-036 §3) ----------------------------

/** Why an inbound email got no reply and no conversation (CHN-10). */
export const EmailIgnoreReason = z.enum([
  'auto_reply',
  'bounce',
  'bulk',
  'list',
  'spam',
  'unsafe',
  'echo',
  'loop',
]);
export type EmailIgnoreReason = z.infer<typeof EmailIgnoreReason>;

/** One DNS record the custom sending domain needs (NFR-18). */
export const EmailDomainRecord = z.object({
  purpose: z.enum(['dkim', 'mail_from_mx', 'mail_from_spf', 'dmarc']),
  type: z.enum(['CNAME', 'MX', 'TXT']),
  host: z.string(),
  value: z.string(),
  status: z.enum(['pending', 'ok', 'failing']),
});
export type EmailDomainRecord = z.infer<typeof EmailDomainRecord>;

export const EmailDomainState = z.enum(['pending', 'verified', 'failing']);
export type EmailDomainState = z.infer<typeof EmailDomainState>;

/** `GET /api/v1/channels/email` and every email-channel write's response. */
export const EmailChannelResponse = z.object({
  /** False → the page shows "Set up email". */
  connected: z.boolean(),
  connection: z
    .object({ id: z.uuid(), state: z.enum(['live', 'offline']), version: z.number().int() })
    .nullable(),
  /** `kaki-bakery@in.<domain>`. */
  forwardingAddress: z.string().nullable(),
  /** The last accepted inbound mail: "forwarding works". */
  lastReceivedAt: z.iso.datetime({ offset: true }).nullable(),
  /** Gmail's forwarding confirmation mail (D5). */
  forwardingConfirmation: z
    .object({
      code: z.string().nullable(),
      link: z.string().nullable(),
      receivedAt: z.iso.datetime({ offset: true }),
    })
    .nullable(),
  /** The address replies use now. */
  replyFrom: z.string(),
  domain: z
    .object({
      address: z.string(),
      domain: z.string(),
      state: EmailDomainState,
      checkedAt: z.iso.datetime({ offset: true }).nullable(),
      verifiedAt: z.iso.datetime({ offset: true }).nullable(),
      failingSince: z.iso.datetime({ offset: true }).nullable(),
      records: z.array(EmailDomainRecord),
    })
    .nullable(),
  /** AI replies per thread per 24 hours. */
  replyCap: z.number().int(),
  /** The last 7 days, from `inbound_events`. */
  ignored: z.array(z.object({ reason: EmailIgnoreReason, count: z.number().int().min(1) })),
  settingsVersion: z.number().int(),
});
export type EmailChannelResponse = z.infer<typeof EmailChannelResponse>;

/** `PUT /api/v1/channels/email/reply-cap`. */
export const EmailReplyCapBody = z.object({
  replyCap: z.number().int().min(1).max(50),
  settingsVersion: z.number().int(),
});
export type EmailReplyCapBody = z.infer<typeof EmailReplyCapBody>;

/** `POST /api/v1/channels/email/domain`: a mailbox on the tenant's own domain. */
export const EmailDomainBody = z.object({
  address: z.email().max(254),
  settingsVersion: z.number().int(),
});
export type EmailDomainBody = z.infer<typeof EmailDomainBody>;

/** `DELETE /api/v1/channels/email/domain`. */
export const EmailDomainRemoveBody = z.object({ settingsVersion: z.number().int() });
export type EmailDomainRemoveBody = z.infer<typeof EmailDomainRemoveBody>;

/** Error codes of the email-channel routes (FEAT-036 §3). */
export const EmailChannelErrorCode = z.enum([
  'already_connected',
  'not_connected',
  'stale',
  'platform_domain',
  'provider_unavailable',
  'too_soon',
  'not_failed',
]);
export type EmailChannelErrorCode = z.infer<typeof EmailChannelErrorCode>;

// ---- Dashboard API: Telegram channel (CHN-05, CHN-12, LED-04; FEAT-037 §3) ----------------

/** A BotFather token: `<bot id>:<secret>` (422 `invalid_format` otherwise). */
export const TelegramToken = z
  .string()
  .trim()
  .regex(/^\d{5,16}:[A-Za-z0-9_-]{30,64}$/);
export type TelegramToken = z.infer<typeof TelegramToken>;

/** Why a Telegram update got no conversation (CHN-05). */
export const TelegramIgnoreReason = z.enum(['group', 'unsupported', 'staff_chat']);
export type TelegramIgnoreReason = z.infer<typeof TelegramIgnoreReason>;

/** `GET /api/v1/channels/telegram` and every Telegram-channel write's response. */
export const TelegramChannelResponse = z.object({
  /** False → "Connect a bot". */
  connected: z.boolean(),
  connection: z
    .object({
      id: z.uuid(),
      state: z.enum(['live', 'offline']),
      health: z.enum(['ok', 'degraded', 'unknown']),
      healthReason: ChannelHealthReason.nullable(),
      version: z.number().int(),
    })
    .nullable(),
  /** `link` = `https://t.me/<username>`. */
  bot: z
    .object({ id: z.string(), username: z.string(), name: z.string(), link: z.url() })
    .nullable(),
  /** The last accepted private message. */
  lastReceivedAt: z.iso.datetime({ offset: true }).nullable(),
  /** The last 7 days, from `inbound_events`. */
  ignored: z.array(z.object({ reason: TelegramIgnoreReason, count: z.number().int().min(1) })),
  /** Members who linked Telegram for alerts. */
  alertMembers: z.number().int().min(0),
  settingsVersion: z.number().int(),
});
export type TelegramChannelResponse = z.infer<typeof TelegramChannelResponse>;

/** `POST /api/v1/channels/telegram`. */
export const TelegramConnectBody = z.object({ token: TelegramToken });
export type TelegramConnectBody = z.infer<typeof TelegramConnectBody>;
/** `PUT /api/v1/channels/telegram/token`: a new token for the same bot (D6). */
export const TelegramReplaceBody = z.object({
  token: TelegramToken,
  settingsVersion: z.number().int(),
});
export type TelegramReplaceBody = z.infer<typeof TelegramReplaceBody>;
/** `DELETE /api/v1/channels/telegram`. */
export const TelegramDisconnectBody = z.object({ settingsVersion: z.number().int() });
export type TelegramDisconnectBody = z.infer<typeof TelegramDisconnectBody>;

/** `POST /api/v1/me/notifications/telegram/link` → 201: `https://t.me/<bot>?start=<code>`, 15 minutes. */
export const TelegramLinkStart = z.object({
  url: z.url(),
  expiresAt: z.iso.datetime({ offset: true }),
});
export type TelegramLinkStart = z.infer<typeof TelegramLinkStart>;

/** Error codes of the Telegram routes (FEAT-037 §3). */
export const TelegramChannelErrorCode = z.enum([
  'invalid_format',
  'token_rejected',
  'already_connected',
  'not_connected',
  'bot_in_use',
  'different_bot',
  'provider_unavailable',
  'stale',
  'no_bot',
]);
export type TelegramChannelErrorCode = z.infer<typeof TelegramChannelErrorCode>;

// ---- Dashboard API: contacts (CHN-08; FEAT-039 §3) -----------------------------------------

export const IdentityKind = z.enum(['email', 'phone', 'telegram']);
export type IdentityKind = z.infer<typeof IdentityKind>;
/** Where an identifier came from; FEAT-038 adds `link`. */
export const IdentitySource = z.enum(['email', 'telegram', 'lead_form']);
export type IdentitySource = z.infer<typeof IdentitySource>;
export const ConsentDecision = z.enum(['agreed', 'declined', 'withdrawn']);
export type ConsentDecision = z.infer<typeof ConsentDecision>;

/** One identifier of a contact. Phone formatted `+65 9123 4567`; Telegram `@user` or "Telegram account". */
export const ContactIdentity = z.object({
  id: z.uuid(),
  kind: IdentityKind,
  value: z.string(),
  verified: z.boolean(),
  source: IdentitySource,
  firstSeenAt: z.iso.datetime({ offset: true }),
});
export type ContactIdentity = z.infer<typeof ContactIdentity>;

/** Another contact that shares an identifier with this one (§5.2): a suggestion, never merged. */
export const ContactDuplicate = z.object({
  contactId: z.uuid(),
  label: z.string(),
  shared: z.array(z.object({ kind: IdentityKind, value: z.string() })).max(5),
});
export type ContactDuplicate = z.infer<typeof ContactDuplicate>;

/** A merge into this contact, newest first. `by` is the member's name; null when automatic. */
export const ContactMergeEntry = z.object({
  mergeId: z.uuid(),
  otherContactId: z.uuid(),
  otherLabel: z.string(),
  at: z.iso.datetime({ offset: true }),
  automatic: z.boolean(),
  by: z.string().nullable(),
  undoneAt: z.iso.datetime({ offset: true }).nullable(),
  canUndo: z.boolean(),
  undoBlocked: z.enum(['survivor_merged']).nullable(),
});
export type ContactMergeEntry = z.infer<typeof ContactMergeEntry>;

export const ContactLead = z.object({
  id: z.uuid(),
  status: LeadStatus,
  need: z.string().nullable(),
  createdAt: z.iso.datetime({ offset: true }),
  /** D6: superseded by the survivor's open lead in a merge. */
  supersededBy: z.uuid().nullable(),
});
export type ContactLead = z.infer<typeof ContactLead>;

export const ContactConversation = LeadConversation.extend({ channel: ConversationChannel });
export type ContactConversation = z.infer<typeof ContactConversation>;

/** `GET /api/v1/contacts/:id` (SCR-APP-016; `inbox.read`). */
export const ContactDetail = z.object({
  id: z.uuid(),
  label: z.string(),
  name: z.string().nullable(),
  firstSeenAt: z.iso.datetime({ offset: true }),
  /** A merged-away contact: the page redirects to the survivor. Its lists are empty. */
  mergedInto: z.object({ contactId: z.uuid(), label: z.string(), mergeId: z.uuid() }).nullable(),
  identities: z.array(ContactIdentity),
  /** Newest first, at most 20. */
  conversations: z.array(ContactConversation).max(20),
  conversationCount: z.number().int().min(0),
  leads: z.array(ContactLead),
  /** Newest first. */
  consents: z.array(LeadConsentRecord),
  duplicates: z.array(ContactDuplicate).max(5),
  /** Merges into this contact, newest first. */
  merges: z.array(ContactMergeEntry),
  /** `contacts.merge`. */
  canMerge: z.boolean(),
});
export type ContactDetail = z.infer<typeof ContactDetail>;

/** `POST /api/v1/contacts/search` (`inbox.read`): the text in the body, never a URL. */
export const ContactSearchBody = z.strictObject({
  q: z.string().trim().min(2).max(100),
  exclude: z.uuid().optional(),
});
export type ContactSearchBody = z.infer<typeof ContactSearchBody>;

export const ContactSearchResponse = z.object({
  contacts: z
    .array(
      z.object({
        contactId: z.uuid(),
        label: z.string(),
        email: z.string().nullable(),
        /** Formatted `+65 9123 4567`. */
        phone: z.string().nullable(),
        telegramUsername: z.string().nullable(),
        lastSeenAt: z.iso.datetime({ offset: true }).nullable(),
      }),
    )
    .max(10),
});
export type ContactSearchResponse = z.infer<typeof ContactSearchResponse>;

const MergeConsent = z.object({
  enquiry: ConsentDecision.nullable(),
  marketing: ConsentDecision.nullable(),
});

/** One side of a merge preview. */
export const ContactSide = z.object({
  contactId: z.uuid(),
  label: z.string(),
  identities: z.array(ContactIdentity),
  conversationCount: z.number().int().min(0),
  openLead: z.object({ id: z.uuid(), need: z.string().nullable() }).nullable(),
  consent: MergeConsent,
});
export type ContactSide = z.infer<typeof ContactSide>;

/** `GET /api/v1/contacts/:id/merge/:otherId` (`contacts.merge`): nothing is written. */
export const MergePreview = z.object({
  keep: ContactSide,
  merge: ContactSide,
  after: z.object({
    identities: z.array(ContactIdentity),
    conversationCount: z.number().int().min(0),
    /** D6: none = no open lead; keep = the kept one's; move = the merged one's; supersede = both. */
    leadOutcome: z.enum(['none', 'keep', 'move', 'supersede']),
    /** D8: the latest decision per purpose across both contacts. */
    consent: MergeConsent,
  }),
});
export type MergePreview = z.infer<typeof MergePreview>;

/** `POST /api/v1/contacts/:id/merge` (`contacts.merge`): merge `otherId` into `:id`. */
export const MergeBody = z.strictObject({ otherId: z.uuid() });
export type MergeBody = z.infer<typeof MergeBody>;

export const MergeResponse = z.object({ mergeId: z.uuid(), contact: ContactDetail });
export type MergeResponse = z.infer<typeof MergeResponse>;

/** `POST /api/v1/contacts/merges/:mergeId/undo`: the merged-in contact, restored. */
export const UndoMergeResponse = z.object({ contact: ContactDetail });
export type UndoMergeResponse = z.infer<typeof UndoMergeResponse>;

export const ContactConflict409 = z.object({
  error: z.enum(['not_mergeable', 'undo_blocked']),
  reason: z.enum(['same_contact', 'merged', 'already_undone', 'survivor_merged']),
});
export type ContactConflict409 = z.infer<typeof ContactConflict409>;

// ---- Channel handoff (CHN-07; FEAT-038 §3) ----------------------------------------------------

export const HandoffChannel = z.enum(['telegram', 'email']);
export type HandoffChannel = z.infer<typeof HandoffChannel>;
/** `POST /widget/v1/conversations/:id/handoff`. The email is checked with `checkLead`'s rule. */
export const HandoffBody = z.discriminatedUnion('channel', [
  z.object({ channel: z.literal('telegram') }).strict(),
  z.object({ channel: z.literal('email'), email: z.string().trim().min(3).max(254) }).strict(),
]);
export type HandoffBody = z.infer<typeof HandoffBody>;
export const HandoffResponse = z.discriminatedUnion('channel', [
  /** `https://t.me/<bot>?start=c-…`, valid 30 minutes (D5). */
  z.object({
    channel: z.literal('telegram'),
    url: z.url(),
    expiresAt: z.iso.datetime({ offset: true }),
  }),
  /** The masked address the confirmation went to (`m***@gmail.com`), valid 24 hours. */
  z.object({
    channel: z.literal('email'),
    sentTo: z.string(),
    expiresAt: z.iso.datetime({ offset: true }),
  }),
]);
export type HandoffResponse = z.infer<typeof HandoffResponse>;
export const HandoffErrorCode = z.enum([
  /** 409: the channel isn't connected or live. */
  'channel_unavailable',
  /** 409 */
  'conversation_closed',
  /** 409: already continued elsewhere; the body has `channel`. Also from `…/messages`. */
  'moved',
  /** 422 */
  'invalid_email',
  /** 429 (D6) */
  'rate_limited',
]);
export type HandoffErrorCode = z.infer<typeof HandoffErrorCode>;
export const HandoffError = z.object({
  error: HandoffErrorCode,
  message: z.string(),
  channel: HandoffChannel.optional(),
});
export type HandoffError = z.infer<typeof HandoffError>;

// ---- Dashboard API: audit log (GOV-01, GOV-02; FEAT-060 §3) ----------------------------------

export * from './audit.js';

/** An event group (D6): the eight named groups plus `other`. */
export const AuditGroup = z.enum(AUDIT_GROUP_KEYS as [AuditGroupKey, ...AuditGroupKey[]]);
export type AuditGroup = z.infer<typeof AuditGroup>;
export const AuditActorType = z.enum(AUDIT_ACTOR_TYPES);
export type AuditActorType = z.infer<typeof AuditActorType>;

const auditFilterShape = {
  /** SGT days, inclusive. */
  from: SgDate.optional(),
  to: SgDate.optional(),
  conversation: z.uuid().optional(),
  actorType: AuditActorType.optional(),
  /** A member; implies `actorType` `user`. */
  actor: z.uuid().optional(),
  group: AuditGroup.optional(),
};

type AuditFilterLike = {
  from?: string | undefined;
  to?: string | undefined;
  actorType?: string | undefined;
  actor?: string | undefined;
};
function auditFilterChecks(q: AuditFilterLike, ctx: z.core.$RefinementCtx) {
  if (q.from && q.to && q.to < q.from)
    ctx.addIssue({
      code: 'custom',
      path: ['to'],
      message: 'The end date is before the start date',
    });
  if (q.actor && q.actorType && q.actorType !== 'user')
    ctx.addIssue({
      code: 'custom',
      path: ['actor'],
      message: 'A member filter needs actor type user',
    });
}

/** `GET /api/v1/audit/entries` query; all optional. Newest first, keyset on `seq`. */
export const AuditQuery = z
  .strictObject({
    ...auditFilterShape,
    /** Keyset: entries with `seq < before`. */
    before: z.coerce.number().int().positive().optional(),
    limit: z.coerce.number().int().min(1).max(AUDIT_PAGE_MAX).default(50),
  })
  .superRefine(auditFilterChecks);
export type AuditQuery = z.infer<typeof AuditQuery>;
/** The filters alone, shared by list, count and export. */
export type AuditFilter = Omit<AuditQuery, 'before' | 'limit'>;

/** A parsed `subject_refs` entry, `type:id` split at the first colon. */
export const AuditSubject = z.object({ type: z.string(), id: z.string() });
export type AuditSubject = z.infer<typeof AuditSubject>;

export const AuditRow = z.object({
  seq: z.number().int(),
  ts: z.iso.datetime({ offset: true }),
  actorType: AuditActorType,
  actorId: z.string().nullable(),
  /** The member's current name; null for a non-user or a former member. */
  actorName: z.string().nullable(),
  eventType: z.string(),
  group: AuditGroup,
  /** Primary subject first. */
  subjects: z.array(AuditSubject),
  payload: z.record(z.string(), z.unknown()),
  /** Linked personal data: none, still kept, or erased (D5). Its contents are never returned. */
  pii: z.enum(['none', 'kept', 'erased']),
  prevHash: z.string(),
  hash: z.string(),
});
export type AuditRow = z.infer<typeof AuditRow>;

export const AuditPage = z.object({
  entries: z.array(AuditRow),
  next: z.number().int().nullable(),
});
export type AuditPage = z.infer<typeof AuditPage>;

export const AuditFilters = z.object({
  members: z.array(z.object({ id: z.uuid(), name: z.string() })),
});
export type AuditFilters = z.infer<typeof AuditFilters>;

export const AuditBreakReason = z.enum(AUDIT_BREAK_REASONS);
export type AuditBreakReason = z.infer<typeof AuditBreakReason>;

/** `POST /api/v1/audit/verify` 200, also when broken (`ok: false`). */
export const AuditVerifyResult = z.object({
  ok: z.boolean(),
  checked: z.number().int(),
  headSeq: z.number().int(),
  anchors: z.enum(['checked', 'none_yet', 'unavailable']),
  anchorsChecked: z.number().int(),
  piiChecked: z.number().int(),
  broken: z.object({ seq: z.number().int(), reason: AuditBreakReason }).nullable(),
  verifiedAt: z.iso.datetime({ offset: true }),
  durationMs: z.number().int(),
});
export type AuditVerifyResult = z.infer<typeof AuditVerifyResult>;

/** `GET /api/v1/audit/verification`: the latest `audit.verified` entry; `by` = member name. */
export const AuditLastVerified = z.object({
  last: z
    .object({
      ok: z.boolean(),
      headSeq: z.number().int(),
      verifiedAt: z.iso.datetime({ offset: true }),
      by: z.string().nullable(),
    })
    .nullable(),
});
export type AuditLastVerified = z.infer<typeof AuditLastVerified>;

/** 409 `verify_running` / 429 `verify_cooldown` (D4). */
export const AuditVerifyBusy = z.object({
  error: z.enum(['verify_running', 'verify_cooldown']),
  retryAfterS: z.number().int().optional(),
});
export type AuditVerifyBusy = z.infer<typeof AuditVerifyBusy>;

/** `POST /api/v1/audit/export` (D1): filters in the body, after re-auth (AUTH-03). */
export const AuditExportBody = z
  .strictObject({ ...auditFilterShape, format: z.enum(['csv', 'json']) })
  .superRefine(auditFilterChecks);
export type AuditExportBody = z.infer<typeof AuditExportBody>;

/** 413 above `AUDIT_EXPORT_MAX`. */
export const AuditTooMany = z.object({
  error: z.literal('too_many'),
  count: z.number().int(),
  max: z.number().int(),
});
export type AuditTooMany = z.infer<typeof AuditTooMany>;

// ---- Dashboard API: data-subject requests (GOV-05; FEAT-061 §3) -----------------------------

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
/** Every store a find, an export or a deletion reports a count for (`dsr_erase()`). */
export const DSR_COUNT_STORES = [
  'contacts',
  'contact_identities',
  'contact_merges',
  'telegram_chats',
  'handoff_links',
  'consents',
  'leads',
  'conversations',
  'messages',
  'conversation_owners',
  'conversation_summaries',
  'escalations',
  'approvals',
  'used_link_nonces',
  'suggestions',
  'email_messages',
  'email_threads',
  'message_deliveries',
  'email_attachments',
  'corrections',
  'coaching_sessions',
  'visitor_events',
  'visitor_tracking_choices',
  'audit_pii',
  'facts',
  'fact_versions',
  'kb_chunks',
  'kb_staged_facts',
] as const;
export type DsrStore = (typeof DSR_COUNT_STORES)[number];
export const DSR_ERRORS = [
  'state_changed',
  'wrong_type',
  'not_in_result',
  'nothing_selected',
  'identifier_required',
  'future_date',
  'too_large',
  'not_found',
] as const;
export type DsrErrorCode = (typeof DSR_ERRORS)[number];
/** Export cap (§5.3, FEAT-060's cap pattern): more messages than this answers 413 `too_large`. */
export const DSR_EXPORT_MAX_MESSAGES = 20_000;
export const DSR_PAGE_SIZE = 50;
/** Days before the due date that a request counts as due soon and alerts (D8). */
export const DSR_DUE_SOON_DAYS = 7;
export const DSR_DUE_DAYS = 30;

export const DsrType = z.enum(DSR_TYPES);
export type DsrType = z.infer<typeof DsrType>;
export const DsrStatus = z.enum(DSR_STATUSES);
export type DsrStatus = z.infer<typeof DsrStatus>;
export const DsrSource = z.enum(DSR_SOURCES);
export type DsrSource = z.infer<typeof DsrSource>;
export const DsrVerifyMethod = z.enum(DSR_VERIFY_METHODS);
export type DsrVerifyMethod = z.infer<typeof DsrVerifyMethod>;
export const DsrDueState = z.enum(['ok', 'due_soon', 'overdue', 'closed']);
export type DsrDueState = z.infer<typeof DsrDueState>;

/** Today in Singapore, `YYYY-MM-DD`. */
export function sgToday(now: Date = new Date()): string {
  return new Date(now.getTime() + 8 * 3_600_000).toISOString().slice(0, 10);
}

const dsrText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((s) => (s === '' ? undefined : s))
    .optional();

/** An email, lower-cased; a blank one is left out. */
const DsrEmail = z
  .string()
  .trim()
  .transform((s) => s.toLowerCase())
  .refine((s) => s === '' || isEmail(s), 'Enter an email like name@example.com')
  .transform((s) => (s === '' ? undefined : s))
  .optional();
/** A Singapore phone, normalised to `+65…` as contacts store it; a blank one is left out. */
const DsrPhone = z
  .string()
  .transform((s, ctx) => {
    const n = normaliseSgPhone(s);
    if (n === null) {
      ctx.addIssue({ code: 'custom', message: 'Enter a Singapore number like 9123 4567' });
      return z.NEVER;
    }
    return n === '' ? undefined : n;
  })
  .optional();
const DsrTelegramId = z
  .string()
  .trim()
  .refine((s) => s === '' || /^[0-9]{1,20}$/.test(s), 'A Telegram ID is digits only')
  .transform((s) => (s === '' ? undefined : s))
  .optional();

/** Who the request is from (§3). At least one identifier to search by. */
export const DsrRequester = z
  .strictObject({
    name: dsrText(120),
    email: DsrEmail,
    phone: DsrPhone,
    telegramId: DsrTelegramId,
  })
  .superRefine((r, ctx) => {
    if (!r.email && !r.phone && !r.telegramId)
      ctx.addIssue({
        code: 'custom',
        path: ['email'],
        message: 'identifier_required',
      });
  });
export type DsrRequester = z.infer<typeof DsrRequester>;

const ReceivedOn = SgDate.refine((s) => s <= sgToday(), 'future_date');

export const DsrCreateBody = z.strictObject({
  type: DsrType,
  receivedOn: ReceivedOn,
  requester: DsrRequester,
  note: dsrText(500),
});
export type DsrCreateBody = z.infer<typeof DsrCreateBody>;

const Version = z.number().int().positive();

export const DsrPatchBody = z.strictObject({
  version: Version,
  type: DsrType.optional(),
  receivedOn: ReceivedOn.optional(),
  requester: DsrRequester.optional(),
});
export type DsrPatchBody = z.infer<typeof DsrPatchBody>;

const Reason = z.string().trim().min(1, 'Enter a reason').max(500);
export const DsrVerifyBody = z.strictObject({
  version: Version,
  method: DsrVerifyMethod,
  note: z.string().trim().min(1, 'Say how you checked who they are').max(500),
});
export type DsrVerifyBody = z.infer<typeof DsrVerifyBody>;
export const DsrReasonBody = z.strictObject({ version: Version, reason: Reason });
export type DsrReasonBody = z.infer<typeof DsrReasonBody>;
export const DsrCompleteBody = z.strictObject({ version: Version, note: dsrText(500) });
export type DsrCompleteBody = z.infer<typeof DsrCompleteBody>;

export const DsrListQuery = z.strictObject({
  view: z.enum(['open', 'closed']).default('open'),
  cursor: z.string().max(200).optional(),
});
export type DsrListQuery = z.infer<typeof DsrListQuery>;

export const DsrSummary = z.object({
  id: z.uuid(),
  ref: z.string(),
  type: DsrType,
  status: DsrStatus,
  source: DsrSource,
  receivedOn: z.string(),
  dueOn: z.string(),
  dueState: DsrDueState,
  /** Masked: `m•••@gmail.com`, `+65 ••••1234`, name initials. */
  requesterLabel: z.string(),
  createdAt: z.string(),
});
export type DsrSummary = z.infer<typeof DsrSummary>;

export const DsrList = z.object({
  items: z.array(DsrSummary),
  next: z.string().nullable(),
  counts: z.object({
    open: z.number().int(),
    dueSoon: z.number().int(),
    overdue: z.number().int(),
  }),
});
export type DsrList = z.infer<typeof DsrList>;

export const DsrOutcome = z.object({
  counts: z.record(z.string(), z.number().int()).optional(),
  auditSeq: z.number().int().optional(),
  exported: z.number().int().optional(),
  corrected: z.array(z.string()).optional(),
});
export type DsrOutcome = z.infer<typeof DsrOutcome>;

export const DsrDetail = DsrSummary.extend({
  version: z.number().int(),
  /** Full while the request holds them; masked after a deletion (D3). */
  requester: z.object({
    name: z.string().nullable(),
    email: z.string().nullable(),
    phone: z.string().nullable(),
    telegramId: z.string().nullable(),
    erased: z.boolean(),
  }),
  note: z.string().nullable(),
  conversationId: z.uuid().nullable(),
  contactId: z.uuid().nullable(),
  verification: z
    .object({
      method: DsrVerifyMethod,
      note: z.string(),
      by: z.string().nullable(),
      at: z.string(),
    })
    .nullable(),
  closed: z
    .object({
      reason: z.string().nullable(),
      by: z.string().nullable(),
      at: z.string(),
      outcome: DsrOutcome.nullable(),
    })
    .nullable(),
  objects: z.enum(['none', 'pending', 'done']),
  backupsClearBy: z.string().nullable(),
  events: z.array(z.object({ at: z.string(), code: z.string(), by: z.string().nullable() })),
});
export type DsrDetail = z.infer<typeof DsrDetail>;

export const DsrFindResult = z.object({
  searchedFor: z.object({
    email: z.string().optional(),
    phone: z.string().optional(),
    telegramId: z.string().optional(),
  }),
  contacts: z.array(
    z.object({
      id: z.uuid(),
      name: z.string().nullable(),
      email: z.string().nullable(),
      phone: z.string().nullable(),
      telegram: z.string().nullable(),
      mergedFrom: z.number().int(),
      identities: z.number().int(),
      leads: z.array(
        z.object({
          id: z.uuid(),
          status: z.string(),
          need: z.string().nullable(),
          budget: z.string().nullable(),
          preferredTime: z.string().nullable(),
        }),
      ),
      consents: z.number().int(),
      conversations: z.number().int(),
      auditPii: z.number().int(),
    }),
  ),
  conversations: z.array(
    z.object({
      id: z.uuid(),
      channel: z.string(),
      startedAt: z.string(),
      lastMessageAt: z.string(),
      messages: z.number().int(),
      attachments: z.number().int(),
      contactId: z.uuid().nullable(),
      match: z.enum(['contact', 'mention']),
    }),
  ),
  attachments: z.array(
    z.object({
      id: z.uuid(),
      conversationId: z.uuid(),
      name: z.string(),
      size: z.number().int(),
      contentType: z.string().nullable(),
      status: z.string(),
    }),
  ),
  kb: z.array(
    z.object({
      kind: z.enum(['fact', 'staged']),
      id: z.uuid(),
      title: z.string(),
      excerpt: z.string(),
      sourceName: z.string().nullable(),
    }),
  ),
  other: z.object({
    approvals: z.number().int(),
    escalations: z.number().int(),
    suggestions: z.number().int(),
    summaries: z.number().int(),
    trackingEvents: z.number().int(),
    telegramChats: z.number().int(),
  }),
});
export type DsrFindResult = z.infer<typeof DsrFindResult>;

/** What an export or a deletion covers (D10): the server re-runs find and refuses anything else. */
export const DsrSelection = z.strictObject({
  contactIds: z.array(z.uuid()).max(20).default([]),
  conversationIds: z.array(z.uuid()).max(500).default([]),
  factIds: z.array(z.uuid()).max(100).default([]),
  stagedFactIds: z.array(z.uuid()).max(100).default([]),
});
export type DsrSelection = z.infer<typeof DsrSelection>;

export const DsrExportBody = z.strictObject({ version: Version, selection: DsrSelection });
export type DsrExportBody = z.infer<typeof DsrExportBody>;

export interface DsrExport {
  request: { ref: string; type: DsrType; receivedOn: string };
  exportedAt: string;
  contacts: {
    id: string;
    name: string | null;
    email: string | null;
    phone: string | null;
    telegramId: string | null;
    telegramUsername: string | null;
    createdAt: string;
  }[];
  identities: { contactId: string; kind: string; value: string; verified: boolean }[];
  consents: { contactId: string | null; purpose: string; decision: string; at: string }[];
  leads: {
    contactId: string;
    status: string;
    need: string | null;
    budget: string | null;
    preferredTime: string | null;
    createdAt: string;
  }[];
  conversations: {
    id: string;
    channel: string;
    startedAt: string;
    messages: { at: string; author: string; body: string }[];
  }[];
  attachments: { name: string; size: number; contentType: string | null; receivedAt: string }[];
  approvals: { conversationId: string; kind: string; status: string; at: string }[];
  kb: { kind: 'fact' | 'staged'; id: string; value: unknown }[];
}

const NullableField = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullable()
    .transform((s) => (s === '' ? null : s))
    .optional();

export const DsrCorrectionBody = z
  .strictObject({
    version: Version,
    contactId: z.uuid(),
    contact: z
      .strictObject({
        name: NullableField(120),
        email: z
          .string()
          .trim()
          .transform((s) => s.toLowerCase())
          .refine((s) => s === '' || isEmail(s), 'Enter an email like name@example.com')
          .nullable()
          .transform((s) => (s === '' ? null : s))
          .optional(),
        phone: z
          .string()
          .nullable()
          .transform((s, ctx) => {
            if (s === null) return null;
            const n = normaliseSgPhone(s);
            if (n === null) {
              ctx.addIssue({ code: 'custom', message: 'Enter a Singapore number like 9123 4567' });
              return z.NEVER;
            }
            return n === '' ? null : n;
          })
          .optional(),
      })
      .optional(),
    lead: z
      .strictObject({
        id: z.uuid(),
        need: NullableField(1000),
        budget: NullableField(120),
        preferredTime: NullableField(120),
      })
      .optional(),
  })
  .refine(
    (b) =>
      Object.values(b.contact ?? {}).some((v) => v !== undefined) ||
      (b.lead !== undefined &&
        [b.lead.need, b.lead.budget, b.lead.preferredTime].some((v) => v !== undefined)),
    { message: 'nothing_selected', path: ['contact'] },
  );
export type DsrCorrectionBody = z.infer<typeof DsrCorrectionBody>;

export const DsrEraseBody = z.strictObject({
  version: Version,
  selection: DsrSelection,
  confirm: z.literal('delete'),
});
export type DsrEraseBody = z.infer<typeof DsrEraseBody>;

export const DsrEraseResult = z.object({
  detail: DsrDetail,
  counts: z.record(z.string(), z.number().int()),
  auditSeq: z.number().int(),
  chain: z.enum(['intact', 'broken', 'not_checked']),
});
export type DsrEraseResult = z.infer<typeof DsrEraseResult>;

export const DsrError = z.object({ error: z.enum(DSR_ERRORS), message: z.string().optional() });
export type DsrError = z.infer<typeof DsrError>;

// ---- Dashboard API: retention (GOV-06; FEAT-059 §3) -------------------------------------------

/** The periods an Owner or Admin can choose, in months (D5); the purge reads the same list. */
export const RETENTION_MONTHS = [6, 12, 18, 24, 36, 60, 84, 120] as const;
export type RetentionMonths = (typeof RETENTION_MONTHS)[number];
export const RETENTION_DEFAULT_MONTHS = 24 satisfies RetentionMonths;
/** Preview counts stop here (§3). */
export const RETENTION_PREVIEW_CAP = 10_000;
export const RETENTION_ERRORS = ['state_changed', 'invalid_period'] as const;
export type RetentionErrorCode = (typeof RETENTION_ERRORS)[number];

const RetentionPeriod = z.literal(RETENTION_MONTHS);
/** A period from a query string, as text. */
const RetentionPeriodText = z
  .string()
  .regex(/^[0-9]{1,3}$/)
  .transform(Number)
  .pipe(RetentionPeriod);

const Count = z.number().int().nonnegative();
export const RetentionCounts = z.object({
  conversations: Count,
  messages: Count,
  attachments: Count,
  leads: Count,
  contacts: Count,
});
export type RetentionCounts = z.infer<typeof RetentionCounts>;

export const RetentionSettings = z.object({
  /** 0: never saved, the defaults are in force. */
  version: z.number().int().nonnegative(),
  conversationMonths: RetentionPeriod,
  leadMonths: RetentionPeriod,
  lastRun: z
    .object({
      on: SgDate,
      at: z.iso.datetime({ offset: true }),
      counts: RetentionCounts,
      complete: z.boolean(),
    })
    .nullable(),
  /** The next 03:00 Singapore time, or now when today's run is unfinished. */
  nextRunAt: z.iso.datetime({ offset: true }),
});
export type RetentionSettings = z.infer<typeof RetentionSettings>;

export const RetentionBody = z.strictObject({
  version: z.number().int().nonnegative(),
  conversationMonths: RetentionPeriod,
  leadMonths: RetentionPeriod,
});
export type RetentionBody = z.infer<typeof RetentionBody>;

export const RetentionPreviewQuery = z.strictObject({
  conversationMonths: RetentionPeriodText,
  leadMonths: RetentionPeriodText,
});
export type RetentionPreviewQuery = z.infer<typeof RetentionPreviewQuery>;

export const RetentionPreview = z.object({
  conversations: Count,
  leads: Count,
  /** A count reached `RETENTION_PREVIEW_CAP`. */
  capped: z.boolean(),
});
export type RetentionPreview = z.infer<typeof RetentionPreview>;

// ---- Dashboard API: tenant export (GOV-12; FEAT-062 §3) ---------------------------------------

export const EXPORT_STATUSES = ['queued', 'running', 'ready', 'failed', 'expired'] as const;
export type ExportStatus = (typeof EXPORT_STATUSES)[number];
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
export type ExportStep = (typeof EXPORT_STEPS)[number];
export const EXPORT_FAILURES = ['too_large', 'internal', 'timed_out'] as const;
export type ExportFailure = (typeof EXPORT_FAILURES)[number];
/** D6: requests per rolling 24 hours. */
export const EXPORT_REQUESTS_PER_DAY = 3;
/** D5: how long a ready export can be downloaded, and how long a signed URL lives. */
export const EXPORT_TTL_HOURS = 24;
export const EXPORT_URL_SECONDS = 300;
export const EXPORT_ERRORS = [
  'export_running',
  'too_many_exports',
  'not_ready',
  'expired',
  'not_found',
] as const;
export type ExportErrorCode = (typeof EXPORT_ERRORS)[number];

const ExportCount = z.number().int().nonnegative();
export const ExportCounts = z.object({
  facts: ExportCount,
  sources: ExportCount,
  conversations: ExportCount,
  messages: ExportCount,
  attachments: ExportCount,
  contacts: ExportCount,
  leads: ExportCount,
  consents: ExportCount,
  auditEntries: ExportCount,
  files: ExportCount,
});
export type ExportCounts = z.infer<typeof ExportCounts>;

const ExportTime = z.iso.datetime({ offset: true });
export const TenantExport = z.object({
  id: z.uuid(),
  status: z.enum(EXPORT_STATUSES),
  step: z.enum(EXPORT_STEPS).nullable(),
  /** Rows of the current step. */
  progress: z.object({ done: ExportCount, total: ExportCount }).nullable(),
  requestedAt: ExportTime,
  /** "Former member" when the requester has left. */
  requestedBy: z.object({ id: z.uuid(), name: z.string() }),
  startedAt: ExportTime.nullable(),
  readyAt: ExportTime.nullable(),
  /** readyAt + 24 h. */
  expiresAt: ExportTime.nullable(),
  bytes: ExportCount.nullable(),
  counts: ExportCounts.nullable(),
  failure: z.enum(EXPORT_FAILURES).nullable(),
  downloads: ExportCount,
});
export type TenantExport = z.infer<typeof TenantExport>;

export const ExportOverview = z.object({
  /** The tenant's newest export; a ready one past its expiry reads as `expired`. */
  latest: TenantExport.nullable(),
  requestsLeft: z.number().int().min(0).max(EXPORT_REQUESTS_PER_DAY),
  /** When `requestsLeft` is 0: the time the oldest request of the window leaves it. */
  nextRequestAt: ExportTime.nullable(),
});
export type ExportOverview = z.infer<typeof ExportOverview>;

/** `POST /api/v1/exports` and `POST /api/v1/exports/:id/download` take an empty body. */
export const ExportEmptyBody = z.strictObject({});
export const ExportIdParams = z.strictObject({ id: z.uuid() });

export const ExportDownload = z.object({ url: z.url(), fileName: z.string().min(1) });
export type ExportDownload = z.infer<typeof ExportDownload>;

export const ExportErrorBody = z.object({
  error: z.enum(EXPORT_ERRORS),
  /** With `too_many_exports`. */
  nextRequestAt: ExportTime.optional(),
});
export type ExportErrorBody = z.infer<typeof ExportErrorBody>;

/** Outbox jobs on the `ingest` topic, group `export:<tenantId>` (§3). */
export const TenantExportJob = z.object({
  kind: z.literal('tenant_export'),
  tenantId: z.uuid(),
  exportId: z.uuid(),
});
export type TenantExportJob = z.infer<typeof TenantExportJob>;
export const ExportDeleteJob = z.object({
  kind: z.literal('export_delete'),
  tenantId: z.uuid(),
  exportId: z.uuid(),
  key: z.string().min(1).max(1024),
});
export type ExportDeleteJob = z.infer<typeof ExportDeleteJob>;

// ---- Operator API (DSH-06, AUTH-03; FEAT-070 §3) -----------------------------------------------
// Routes under `/ops/v1` on the api role, cookie `kaki_ops` only (D1). Errors are
// `{ error, message }` like the other areas.

export const OPS_COOKIE = 'kaki_ops';
export const OPS_BASE = '/ops/v1';
/** SRS D2; the same tiers as `PLAN_TIERS` in `@kaki/tenancy` and the `tenants_plan_ck` check. */
export const PLAN_TIERS = ['starter', 'growth', 'pro'] as const;
export type PlanTier = (typeof PLAN_TIERS)[number];
export const PLAN_STATES = ['trial', 'trial_ended', 'assigned'] as const;
export type PlanState = (typeof PLAN_STATES)[number];
export const SUSPEND_REASONS = [
  'aup_breach',
  'security',
  'abuse_spend',
  'owner_request',
  'other',
] as const;
export type SuspendReason = (typeof SUSPEND_REASONS)[number];
export const OPERATOR_STATES = ['ok', 'challenge', 'enrol'] as const;
export type OperatorState = (typeof OPERATOR_STATES)[number];
/** §5.3; the same list as the `operator_audit_action_ck` check. */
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
  // FEAT-071 §3: an operator acknowledged an alert.
  'alert.acknowledged',
  // FEAT-072 §3: the security incident register (ids and codes only, never text).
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
export type OpsAuditAction = (typeof OPS_AUDIT_ACTIONS)[number];
export const OPS_PAGE_SIZE = 50;
export const OPS_NOTE_MAX = 500;
export const OPS_ERRORS = [
  'bad_request',
  'rate_limited',
  'link_invalid',
  'unauthenticated',
  'expired',
  'two_step_required',
  'step_up_required',
  'wrong_state',
  'code_invalid',
  'locked',
  'not_found',
  'same_plan',
  'already_suspended',
  'not_suspended',
  // FEAT-063 §3: support sessions.
  'no_grant',
  'grant_in_use',
  'tenant_suspended',
  'support_ended',
  'area_not_granted',
  // FEAT-010 §3: plan and suspension changes refused while the tenant is being deleted (D12).
  'tenant_deleting',
  // FEAT-072 §3: the security incident register.
  'stale',
  'incident_closed',
  'tenants_pending',
  'tenants_affected',
  'notice_sent',
  'notice_pending',
  'no_initial',
  'not_affected',
  'tenant_not_found',
  'no_support_email',
  // FEAT-073 §3: legal document versions (no_support_email above applies too).
  'version_exists',
  'version_scheduled',
  'no_changes',
  'effective_too_soon',
  'effective_in_past',
  'unsupported_characters',
  'not_scheduled',
] as const;
export type OpsErrorCode = (typeof OPS_ERRORS)[number];

const OpsTime = z.iso.datetime({ offset: true });
const OtpCode = z.string().regex(/^\d{6}$/);
const RecoveryCodeInput = z.string().trim().min(8).max(32);

export const OpsLinkBody = z.strictObject({ email: z.email().max(254) });
export const OpsVerifyBody = z.strictObject({ token: z.string().min(16).max(256) });
export const OpsVerifyResult = z.object({ state: z.enum(['challenge', 'enrol']) });
export type OpsVerifyResult = z.infer<typeof OpsVerifyResult>;

export const OperatorMe = z.object({
  operator: z.object({ id: z.uuid(), email: z.string(), name: z.string() }),
  state: z.enum(OPERATOR_STATES),
  stepUpFresh: z.boolean(),
  expiresAt: OpsTime,
});
export type OperatorMe = z.infer<typeof OperatorMe>;

export const OpsEnrolStart = z.object({ secret: z.string().min(16), otpauthUri: z.string() });
export type OpsEnrolStart = z.infer<typeof OpsEnrolStart>;
export const OpsCodeBody = z.strictObject({ code: OtpCode });
/** A TOTP code or a recovery code (challenge and step-up). */
export const OpsSecondFactorBody = z.union([
  z.strictObject({ code: OtpCode }),
  z.strictObject({ recoveryCode: RecoveryCodeInput }),
]);
export type OpsSecondFactorBody = z.infer<typeof OpsSecondFactorBody>;
export const OpsRecoveryCodes = z.object({ recoveryCodes: z.array(z.string()).length(10) });
export type OpsRecoveryCodes = z.infer<typeof OpsRecoveryCodes>;
export const OpsChallengeResult = z.object({
  state: z.literal('ok'),
  recoveryCodesLeft: z.number().int().min(0),
});
export type OpsChallengeResult = z.infer<typeof OpsChallengeResult>;
export const OpsStepUpResult = z.object({ stepUpUntil: OpsTime });
export type OpsStepUpResult = z.infer<typeof OpsStepUpResult>;

const ChannelCounts = z.object({
  live: z.number().int().min(0),
  offline: z.number().int().min(0),
  degraded: z.number().int().min(0),
});
const OpsRef = z.object({ id: z.uuid(), name: z.string() });

export const OpsTenantRow = z.object({
  id: z.uuid(),
  name: z.string(),
  slug: z.string(),
  /** FEAT-010: `deleting` while scheduled for deletion. */
  status: z.enum(['active', 'suspended', 'deleting']),
  plan: z.enum(PLAN_TIERS),
  planState: z.enum(PLAN_STATES),
  trialEndsAt: OpsTime.nullable(),
  conversationsThisMonth: z.number().int().min(0),
  fairUse: z.number().int().positive(),
  spendUsd7d: z.number().min(0),
  channels: ChannelCounts,
  lastActiveAt: OpsTime.nullable(),
  createdAt: OpsTime,
});
export type OpsTenantRow = z.infer<typeof OpsTenantRow>;

export const OpsTenantPage = z.object({
  items: z.array(OpsTenantRow),
  total: z.number().int().min(0),
  page: z.number().int().min(1),
  pageSize: z.literal(OPS_PAGE_SIZE),
});
export type OpsTenantPage = z.infer<typeof OpsTenantPage>;

export const OPS_TENANT_SORTS = ['name', 'created', 'conversations', 'spend'] as const;
export type OpsTenantSort = (typeof OPS_TENANT_SORTS)[number];
const QueryBool = z.enum(['true', 'false']).transform((v) => v === 'true');
export const OpsTenantQuery = z.strictObject({
  q: z.string().trim().max(100).optional(),
  plan: z.enum([...PLAN_TIERS, 'trial']).optional(),
  state: z.enum(['active', 'suspended', 'deleting']).optional(),
  health: z.literal('degraded').optional(),
  overFairUse: QueryBool.optional(),
  sort: z.enum(OPS_TENANT_SORTS).default('name'),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
});
export type OpsTenantQuery = z.infer<typeof OpsTenantQuery>;

export const OpsTenantDetail = OpsTenantRow.extend({
  owners: z.array(z.object({ name: z.string().nullable(), email: z.string() })),
  members: z.number().int().min(0),
  mfaRequired: z.boolean(),
  aiPaused: z.boolean(),
  planAssignedAt: OpsTime.nullable(),
  planAssignedBy: OpsRef.nullable(),
  suspension: z
    .object({ at: OpsTime, by: OpsRef.nullable(), reason: z.enum(SUSPEND_REASONS) })
    .nullable(),
  usage: z.object({
    conversationsThisMonth: z.number().int().min(0),
    conversationsLastMonth: z.number().int().min(0),
    fairUse: z.number().int().positive(),
    spendUsdThisMonth: z.number().min(0),
    spendUsd30d: z.number().min(0),
  }),
  channelList: z.array(
    z.object({
      kind: z.string(),
      state: z.string(),
      health: z.string(),
      healthReason: z.string().nullable(),
      degradedSince: OpsTime.nullable(),
    }),
  ),
  /** FEAT-063 §3: the live support grant and the calling operator's open session under it. */
  support: z
    .object({
      grant: z
        .object({
          id: z.uuid(),
          areas: z.array(z.enum(['conversations', 'knowledge'])),
          grantedAt: OpsTime,
          expiresAt: OpsTime,
          grantedByName: z.string().nullable(),
          operator: OpsRef.nullable(),
        })
        .nullable(),
      mySession: z.object({ id: z.uuid(), startedAt: OpsTime }).nullable(),
    })
    // Optional for FEAT-070 payloads; the api always sends it.
    .optional(),
  /** FEAT-010 §3: the deletion schedule while `deleting`. */
  // Optional for earlier payloads; the api always sends it.
  deletion: z.object({ requestedAt: OpsTime, deleteAfter: OpsTime }).nullable().optional(),
  /** FEAT-067 §3: a downgrade over the new limits, waiting for its date (DSH-07). */
  // Optional for earlier payloads; the api always sends it.
  pendingDowngrade: z
    .lazy(() => PendingDowngrade)
    .nullable()
    .optional(),
});
export type OpsTenantDetail = z.infer<typeof OpsTenantDetail>;

export const OpsTenantParams = z.strictObject({ id: z.uuid() });
const OpsNote = z.string().trim().max(OPS_NOTE_MAX).optional();
export const OpsPlanBody = z.strictObject({ plan: z.enum(PLAN_TIERS) });
export const OpsSuspendBody = z.strictObject({ reason: z.enum(SUSPEND_REASONS), note: OpsNote });
export const OpsUnsuspendBody = z.strictObject({ note: OpsNote });

export const OpsAuditDetail = z.object({
  from: z.string().optional(),
  to: z.string().optional(),
  reason: z.string().optional(),
  note: z.string().optional(),
  method: z.string().optional(),
  /** FEAT-067: a plan change that waits as a pending downgrade. */
  pending: z.boolean().optional(),
});
export const OpsAuditEntry = z.object({
  seq: z.number().int().positive(),
  at: OpsTime,
  actor: z.enum(['operator', 'cli']),
  operator: OpsRef.nullable(),
  action: z.enum(OPS_AUDIT_ACTIONS),
  tenant: OpsRef.nullable(),
  detail: OpsAuditDetail,
  ip: z.string().nullable(),
});
export type OpsAuditEntry = z.infer<typeof OpsAuditEntry>;
export const OpsAuditQuery = z.strictObject({
  operator: z.uuid().optional(),
  action: z.enum(OPS_AUDIT_ACTIONS).optional(),
  tenant: z.uuid().optional(),
  /** SGT dates, inclusive. */
  from: SgDate.optional(),
  to: SgDate.optional(),
  cursor: z.coerce.number().int().positive().optional(),
});
export type OpsAuditQuery = z.infer<typeof OpsAuditQuery>;
export const OpsAuditPage = z.object({
  items: z.array(OpsAuditEntry),
  nextCursor: z.number().int().positive().nullable(),
});
export type OpsAuditPage = z.infer<typeof OpsAuditPage>;
export const OpsOperatorList = z.array(
  z.object({ id: z.uuid(), name: z.string(), status: z.enum(['active', 'disabled']) }),
);
export type OpsOperatorList = z.infer<typeof OpsOperatorList>;

export const OpsErrorBody = z.object({
  error: z.enum(OPS_ERRORS),
  message: z.string(),
  attemptsLeft: z.number().int().min(0).optional(),
  until: OpsTime.optional(),
});
export type OpsErrorBody = z.infer<typeof OpsErrorBody>;

/**
 * The WebSocket close code (reason `tenant_suspended`) after `TenantSuspendedEvent` on the
 * tenant's realtime channel (§5.5); the dashboard refetches `/me`.
 */
export const TENANT_SUSPENDED_CLOSE = 4403;

// ---- Support access (DSH-06, UC-33; FEAT-063 §3) ----------------------------------------------
// Dashboard: `/api/v1/support-access` (Owner; grant after re-auth). Operator: session routes and
// read-only `support/*` reads under `/ops/v1/tenants/:id`. Same lists as the 0064 checks.

export const SUPPORT_AREAS = ['conversations', 'knowledge'] as const;
export type SupportArea = (typeof SUPPORT_AREAS)[number];
export const SUPPORT_HOURS = [1, 4, 24] as const;
export type SupportHours = (typeof SUPPORT_HOURS)[number];
export const SUPPORT_END_REASONS = [
  'operator',
  'signed_out',
  'expired',
  'revoked',
  'idle',
] as const;
export type SupportEndReason = (typeof SUPPORT_END_REASONS)[number];
export const SUPPORT_NOTE_MAX = 500;
/** A session with no request for this long is idle and ends (D4). */
export const SUPPORT_IDLE_MINUTES = 30;
export const SUPPORT_HISTORY_LIMIT = 20;
export const SUPPORT_STATES = ['active', 'expired', 'revoked'] as const;
export type SupportState = (typeof SUPPORT_STATES)[number];
/** What one support read showed (the audit detail's `view`, §5.3). */
export const SUPPORT_VIEWS = [
  'conversations',
  'conversation',
  'messages',
  'facts',
  'sources',
] as const;
export type SupportView = (typeof SUPPORT_VIEWS)[number];
export const SUPPORT_ERRORS = ['grant_exists', 'not_active'] as const;

const SupportTime = z.iso.datetime({ offset: true });
const SupportAreaEnum = z.enum(SUPPORT_AREAS);
const SupportPerson = z.object({ id: z.uuid(), name: z.string().nullable() });

export const SupportGrantSession = z.object({
  operatorName: z.string(),
  startedAt: SupportTime,
  lastSeenAt: SupportTime,
  endedAt: SupportTime.nullable(),
  endReason: z.enum(SUPPORT_END_REASONS).nullable(),
});
export type SupportGrantSession = z.infer<typeof SupportGrantSession>;

export const SupportGrant = z.object({
  id: z.uuid(),
  areas: z.array(SupportAreaEnum).min(1),
  hours: z.union([z.literal(1), z.literal(4), z.literal(24)]),
  note: z.string().nullable(),
  grantedAt: SupportTime,
  expiresAt: SupportTime,
  grantedBy: SupportPerson.nullable(),
  state: z.enum(SUPPORT_STATES),
  revokedAt: SupportTime.nullable(),
  revokedBy: SupportPerson.nullable(),
  sessions: z.array(SupportGrantSession),
});
export type SupportGrant = z.infer<typeof SupportGrant>;

export const SupportAccessView = z.object({
  current: SupportGrant.nullable(),
  history: z.array(SupportGrant).max(SUPPORT_HISTORY_LIMIT),
});
export type SupportAccessView = z.infer<typeof SupportAccessView>;

export const CreateSupportGrantBody = z.strictObject({
  hours: z.union([z.literal(1), z.literal(4), z.literal(24)]),
  areas: z
    .array(SupportAreaEnum)
    .min(1)
    .max(SUPPORT_AREAS.length)
    .refine((a) => new Set(a).size === a.length, 'areas must be unique'),
  note: z.string().trim().max(SUPPORT_NOTE_MAX).optional(),
});
export type CreateSupportGrantBody = z.infer<typeof CreateSupportGrantBody>;

export const SupportGrantParams = z.strictObject({ id: z.uuid() });

/** Operator side: one support session (§3). */
export const SupportSession = z.object({
  id: z.uuid(),
  tenant: z.object({ id: z.uuid(), name: z.string() }),
  areas: z.array(SupportAreaEnum).min(1),
  expiresAt: SupportTime,
  grantedByName: z.string().nullable(),
  startedAt: SupportTime,
});
export type SupportSession = z.infer<typeof SupportSession>;

/** 403 `support_ended`: why the session is no longer open. */
export const SupportEnded = z.object({
  error: z.literal('support_ended'),
  message: z.string(),
  reason: z.union([z.enum(SUPPORT_END_REASONS), z.literal('no_session')]),
});
export type SupportEnded = z.infer<typeof SupportEnded>;

export const SupportConversationParams = z.strictObject({ id: z.uuid(), cid: z.uuid() });
/** The inbox list query without the assignee filter (§3). */
export const SupportConversationQuery = ConversationListQuery.omit({ assignee: true }).strict();
export type SupportConversationQuery = z.infer<typeof SupportConversationQuery>;
export const SupportConversationPage = z.object({
  conversations: z.array(ConversationSummary),
  nextCursor: z.string().nullable(),
});
export type SupportConversationPage = z.infer<typeof SupportConversationPage>;
export const SupportConversation = z.object({ summary: ConversationSummary, thread: ThreadPage });
export type SupportConversation = z.infer<typeof SupportConversation>;
export const SupportFactQuery = FactListQuery.pick({
  q: true,
  status: true,
  type: true,
  cursor: true,
}).strict();
export type SupportFactQuery = z.infer<typeof SupportFactQuery>;

// ---- Ownership and deletion (AUTH-06, AUTH-07; FEAT-010 §3) ------------------------------------
// Dashboard: `/api/v1/ownership*` (Owner; the target answers under `incoming`) and
// `/api/v1/tenant/deletion*` (Owner schedules and restores; every member reads the schedule).

export const TRANSFER_STATES = ['pending', 'accepted', 'declined', 'cancelled', 'expired'] as const;
export type TransferState = (typeof TRANSFER_STATES)[number];
/** Days a transfer stays open for the Admin's answer (UC-07 3a, D1). */
export const TRANSFER_DAYS = 7;
/** Days between scheduling and the purge (AUTH-07). */
export const DELETION_GRACE_DAYS = 30;
/** Days before the purge the Owner is reminded (D10). */
export const DELETION_REMINDER_DAYS = 7;
export const OWNERSHIP_ERRORS = [
  'not_admin',
  'transfer_pending',
  'not_pending',
  'transfer_expired',
  'owner_changed',
  'tenant_deleting',
  'name_mismatch',
  'already_scheduled',
  'not_scheduled',
  'purge_started',
  'tenant_suspended',
] as const;
export type OwnershipErrorCode = (typeof OWNERSHIP_ERRORS)[number];

const OwnershipTime = z.iso.datetime({ offset: true });

export const OwnershipTransfer = z.object({
  id: z.uuid(),
  to: z.object({ userId: z.uuid(), name: z.string().nullable(), email: z.string() }),
  from: z.object({ userId: z.uuid(), name: z.string().nullable() }),
  /** `expired` is computed: a pending transfer past `expiresAt`. */
  state: z.enum(TRANSFER_STATES),
  createdAt: OwnershipTime,
  expiresAt: OwnershipTime,
  answeredAt: OwnershipTime.nullable(),
});
export type OwnershipTransfer = z.infer<typeof OwnershipTransfer>;

export const TenantDeletion = z.object({
  requestedAt: OwnershipTime,
  deleteAfter: OwnershipTime,
  requestedBy: z.object({ userId: z.uuid(), name: z.string().nullable() }).nullable(),
  /** Before `deleteAfter` and not yet claimed by the purge. */
  restorable: z.boolean(),
});
export type TenantDeletion = z.infer<typeof TenantDeletion>;

/** `GET /ownership` (Owner). */
export const OwnershipView = z.object({
  /** Active Admins, the only possible targets (AUTH-06). */
  admins: z.array(z.object({ userId: z.uuid(), name: z.string().nullable(), email: z.string() })),
  /** The pending transfer, or the last one that ended within the last 7 days. */
  transfer: OwnershipTransfer.nullable(),
  deletion: TenantDeletion.nullable(),
});
export type OwnershipView = z.infer<typeof OwnershipView>;

export const RequestTransferBody = z.strictObject({ userId: z.uuid() });
export type RequestTransferBody = z.infer<typeof RequestTransferBody>;
export const TransferParams = z.strictObject({ id: z.uuid() });

/** `GET /ownership/incoming`: the pending transfer to the caller in this workspace, or null. */
export const IncomingTransfer = z.object({
  id: z.uuid(),
  from: z.object({ name: z.string().nullable(), email: z.string() }),
  business: z.string(),
  expiresAt: OwnershipTime,
  state: z.enum(TRANSFER_STATES),
});
export type IncomingTransfer = z.infer<typeof IncomingTransfer>;
export const AcceptTransferResponse = z.object({ role: z.literal('owner') });

/** The business name typed to confirm (D8): compared trimmed and case-insensitively. */
export const ScheduleDeletionBody = z.strictObject({
  confirmName: z.string().trim().min(1).max(120),
});
export type ScheduleDeletionBody = z.infer<typeof ScheduleDeletionBody>;
export const RestoreDeletionResponse = z.object({
  restored: z.literal(true),
  /** Channels that were live when the deletion was scheduled; the Owner turns them back on. */
  channelsToReconnect: z.array(ChannelKind),
});
export type RestoreDeletionResponse = z.infer<typeof RestoreDeletionResponse>;

/**
 * The purge job (FEAT-010 §5.3): queued by `tenant_deletion_due()` on the `ingest` topic,
 * group `purge:<tenantId>`, once the 30 days are over.
 */
export const TenantPurgeJob = z.object({
  kind: z.literal('tenant_purge'),
  tenantId: z.uuid(),
});
export type TenantPurgeJob = z.infer<typeof TenantPurgeJob>;

/** Whether a typed confirmation matches the business name (trimmed, case-insensitive; D8). */
export function namesMatch(typed: string, name: string): boolean {
  const norm = (v: string) => v.trim().replace(/\s+/g, ' ').toLocaleLowerCase('en');
  return norm(typed) === norm(name) && norm(name) !== '';
}

// ---- Plans and usage (DSH-04, DSH-07, DSH-08; FEAT-067 §3) -------------------------------------
// Dashboard: `/api/v1/plan*` (Owner and Admin read; the Owner chooses, applies and resumes).
// Operator: `/ops/v1/tenants/:id/plan-preview`, `PUT …/plan` (now `PlanChangeResult`),
// `DELETE …/plan/pending`. The limits themselves are `PLAN_LIMITS` in `@kaki/tenancy/admin`
// (mirrored by SQL `plan_limit()`); the screens read them from `PlanView`.

/** The same metrics as `PLAN_METRICS` in `@kaki/tenancy` and the `plan_usage_alerts` check. */
export const PLAN_METRICS = ['conversations', 'pages', 'files', 'channels'] as const;
export type PlanMetric = (typeof PLAN_METRICS)[number];
/** The metrics a limit refuses (conversations have a fair-use level only, never a cut-off). */
export const LIMITED_METRICS = ['pages', 'files', 'channels'] as const;
export type LimitedMetric = (typeof LIMITED_METRICS)[number];
export const PLAN_ERRORS = [
  'plan_limit',
  'over_limit',
  'state_changed',
  'no_pending_downgrade',
  'invalid_selection',
  'source_paused',
  'channel_paused',
  'not_paused',
] as const;
export type PlanErrorCode = (typeof PLAN_ERRORS)[number];

const PlanTime = z.iso.datetime({ offset: true });

/**
 * What each plan includes, for SCR-APP-046's comparison (FEAT-067 UI build): a copy of
 * `PLAN_LIMITS`, `PLAN_FEATURES` and `PLAN_FAIR_USE` in `@kaki/tenancy/admin` (the source of
 * truth; its test fails if they drift), because the dashboard can't import tenancy.
 * `channels: null` = all channels.
 */
export const PLAN_CATALOGUE: Record<
  (typeof PLAN_TIERS)[number],
  {
    channels: number | null;
    pages: number;
    files: number;
    fairUse: number;
    proactiveGreetings: boolean;
    webhooks: boolean;
    prioritySupport: boolean;
  }
> = {
  starter: {
    channels: 1,
    pages: 100,
    files: 50,
    fairUse: 1000,
    proactiveGreetings: false,
    webhooks: false,
    prioritySupport: false,
  },
  growth: {
    channels: null,
    pages: 500,
    files: 200,
    fairUse: 3000,
    proactiveGreetings: true,
    webhooks: false,
    prioritySupport: false,
  },
  pro: {
    channels: null,
    pages: 2000,
    files: 1000,
    fairUse: 10000,
    proactiveGreetings: true,
    webhooks: true,
    prioritySupport: true,
  },
};

export const PlanLimits = z.object({
  /** Live channels other than the widget; null = all (D1). */
  channels: z.number().int().positive().nullable(),
  pages: z.number().int().positive(),
  files: z.number().int().positive(),
});
export type PlanLimits = z.infer<typeof PlanLimits>;
export const PlanFeatures = z.object({
  proactiveGreetings: z.boolean(),
  webhooks: z.boolean(),
  prioritySupport: z.boolean(),
});
export type PlanFeatures = z.infer<typeof PlanFeatures>;
/** For `conversations`, `limit` is the fair-use level (SRS D6). */
export const UsageMetric = z.object({
  used: z.number().int().min(0),
  limit: z.number().int().positive().nullable(),
});
export type UsageMetric = z.infer<typeof UsageMetric>;

export const PendingDowngrade = z.object({
  id: z.uuid(),
  from: z.enum(PLAN_TIERS),
  to: z.enum(PLAN_TIERS),
  effectiveAt: PlanTime,
  chosenAt: PlanTime.nullable(),
  chosenBy: z.object({ userId: z.uuid(), name: z.string().nullable() }).nullable(),
  version: z.number().int().positive(),
});
export type PendingDowngrade = z.infer<typeof PendingDowngrade>;

export const PausedSource = z.object({
  id: z.uuid(),
  kind: z.string(),
  name: z.string(),
  pages: z.number().int().min(0),
  pausedAt: PlanTime,
});
export type PausedSource = z.infer<typeof PausedSource>;
export const PausedChannel = z.object({ id: z.uuid(), kind: z.string(), pausedAt: PlanTime });
export type PausedChannel = z.infer<typeof PausedChannel>;

export const PlanView = z.object({
  plan: z.enum(PLAN_TIERS),
  state: z.enum(PLAN_STATES),
  trialEndsAt: PlanTime.nullable(),
  limits: PlanLimits,
  features: PlanFeatures,
  usage: z.object({
    conversations: UsageMetric,
    pages: UsageMetric,
    files: UsageMetric,
    channels: UsageMetric,
  }),
  /** The start of this calendar month in Asia/Singapore (conversations' period). */
  periodStart: PlanTime,
  pending: PendingDowngrade.nullable(),
  paused: z.object({ sources: z.array(PausedSource), channels: z.array(PausedChannel) }),
  /** Config `SUPPORT_EMAIL`, shown in the upgrade prompt (D9); null when unset. */
  contact: z.string().nullable(),
  /** The Owner (D7). */
  canChoose: z.boolean(),
});
export type PlanView = z.infer<typeof PlanView>;

export const PreviewSource = z.object({
  id: z.uuid(),
  kind: z.string(),
  name: z.string(),
  pages: z.number().int().min(0),
  factsCount: z.number().int().min(0),
  createdAt: PlanTime,
  keep: z.boolean(),
});
export type PreviewSource = z.infer<typeof PreviewSource>;
/** The widget is never listed (it is always live). */
export const PreviewChannel = z.object({
  id: z.uuid(),
  kind: z.string(),
  state: z.enum(['live', 'offline']),
  keep: z.boolean(),
});
export type PreviewChannel = z.infer<typeof PreviewChannel>;
export const DowngradePreview = z.object({
  to: z.enum(PLAN_TIERS),
  limits: PlanLimits,
  sources: z.array(PreviewSource),
  channels: z.array(PreviewChannel),
  /** Totals of the current selection. */
  keep: z.object({
    pages: z.number().int().min(0),
    files: z.number().int().min(0),
    channels: z.number().int().min(0),
  }),
  fits: z.boolean(),
});
export type DowngradePreview = z.infer<typeof DowngradePreview>;

export const DowngradeSelectionBody = z.strictObject({
  keepSourceIds: z.array(z.uuid()).max(5000),
  keepChannelIds: z.array(z.uuid()).max(10),
  version: z.number().int().positive(),
});
export type DowngradeSelectionBody = z.infer<typeof DowngradeSelectionBody>;
export const DowngradeApplyBody = z.strictObject({ version: z.number().int().positive() });
export type DowngradeApplyBody = z.infer<typeof DowngradeApplyBody>;
export const ResumeBody = z.strictObject({
  kind: z.enum(['source', 'channel']),
  id: z.uuid(),
});
export type ResumeBody = z.infer<typeof ResumeBody>;

/** 409 when an addition would pass the plan's limit (DSH-04); the screen shows the prompt. */
export const PlanLimitError = z.object({
  error: z.literal('plan_limit'),
  metric: z.enum(LIMITED_METRICS),
  limit: z.number().int().min(0),
  used: z.number().int().min(0),
  plan: z.enum(PLAN_TIERS),
});
export type PlanLimitError = z.infer<typeof PlanLimitError>;
/** 422 when a saved selection passes the new plan's limits. */
export const OverLimitError = z.object({
  error: z.literal('over_limit'),
  metric: z.enum(LIMITED_METRICS),
  limit: z.number().int().min(0),
  keep: z.number().int().min(0),
});
export type OverLimitError = z.infer<typeof OverLimitError>;

// Operator
export const OpsPlanPreviewQuery = z.strictObject({ plan: z.enum(PLAN_TIERS) });
const OverMetric = z.object({ used: z.number().int().min(0), limit: z.number().int().min(0) });
export const OpsPlanPreview = z.object({
  plan: z.enum(PLAN_TIERS),
  fits: z.boolean(),
  over: z.object({
    pages: OverMetric.optional(),
    files: OverMetric.optional(),
    channels: OverMetric.optional(),
  }),
  /** Now when it fits, else now + `DOWNGRADE_NOTICE_DAYS`. */
  effectiveAt: OpsTime,
});
export type OpsPlanPreview = z.infer<typeof OpsPlanPreview>;
/** `PUT /ops/v1/tenants/:id/plan` (FEAT-067): applied now, or pending (with the detail). */
export const PlanChangeResult = z.object({
  applied: z.boolean(),
  pending: PendingDowngrade.nullable(),
  detail: OpsTenantDetail,
});
export type PlanChangeResult = z.infer<typeof PlanChangeResult>;

// ---- Home dashboard (DSH-01, DSH-08 Home part; FEAT-065 §3) -----------------------------------

const HomeTime = z.iso.datetime({ offset: true });
/** A count for the last 7 days and the 7 days before. */
export const KpiCount = z.object({ value: z.int().min(0), previous: z.int().min(0) });
export type KpiCount = z.infer<typeof KpiCount>;
/** AI resolution (SRS §1.4): resolved ÷ closed, per window; the dashboard does the division. */
export const KpiRate = z.object({
  resolved: z.int().min(0),
  closed: z.int().min(0),
  previousResolved: z.int().min(0),
  previousClosed: z.int().min(0),
});
export type KpiRate = z.infer<typeof KpiRate>;
export const NeedsYouItem = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('escalation'),
    conversationId: z.uuid(),
    channel: ConversationChannel,
    contactName: z.string().nullable(),
    urgent: z.boolean(),
    afterHours: z.boolean(),
    since: HomeTime,
    mine: z.boolean(),
  }),
  z.object({
    kind: z.literal('approval'),
    approvalId: z.uuid(),
    approvalKind: ApprovalKind,
    contactName: z.string().nullable(),
    slaDueAt: HomeTime,
    urgent: z.boolean(),
  }),
]);
export type NeedsYouItem = z.infer<typeof NeedsYouItem>;
/** `GET /api/v1/home`. `scope: 'own'` is an Agent's view (D3): business-wide figures are null. */
export const HomeView = z.object({
  scope: z.enum(['business', 'own']),
  generatedAt: HomeTime,
  /** now − 7 days; the previous window is the 7 days before it. */
  windowStart: HomeTime,
  kpis: z.object({
    conversations: KpiCount,
    aiResolution: KpiRate.nullable(),
    escalations: KpiCount,
    /** `afterHours` null = no opening hours set (D6). */
    leads: KpiCount.extend({ afterHours: z.int().min(0).nullable() }).nullable(),
    pendingApprovals: z.object({ value: z.int().min(0), overdue: z.int().min(0) }).nullable(),
  }),
  needsYou: z.object({
    /** At most 5 escalations, then at most 5 approvals (D5). */
    items: z.array(NeedsYouItem).max(10),
    escalations: z.int().min(0),
    approvals: z.int().min(0),
  }),
  kbHealth: z
    .object({
      needsReview: z.int().min(0),
      conflicts: z.int().min(0),
      overdueFacts: z.int().min(0),
      openCorrections: z.int().min(0),
    })
    .nullable(),
});
export type HomeView = z.infer<typeof HomeView>;

// ---- Insights (DSH-02, APR-05; FEAT-066 §3) ---------------------------------------------------

/** A Singapore calendar day, `YYYY-MM-DD`, that exists in the calendar. */
export const PlainDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((v) => {
    const d = new Date(`${v}T00:00:00Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
  }, 'Not a calendar date');
export type PlainDate = z.infer<typeof PlainDate>;
/** `GET /api/v1/analytics?from&to`: inclusive SGT days; `from ≤ to ≤ today`, at most 366 days. */
export const AnalyticsQuery = z.object({ from: PlainDate, to: PlainDate });
export type AnalyticsQuery = z.infer<typeof AnalyticsQuery>;
const InsightsTime = z.iso.datetime({ offset: true });
export const AnalyticsDuration = z.object({
  count: z.int().min(0),
  medianSeconds: z.int().nullable(),
  p90Seconds: z.int().nullable(),
});
export type AnalyticsDuration = z.infer<typeof AnalyticsDuration>;
export const ApprovalEditChange = z.enum(['price', 'quantity', 'items', 'discount', 'note']);
export type ApprovalEditChange = z.infer<typeof ApprovalEditChange>;
/** `GET /api/v1/analytics`. `scope: 'own'` is an Agent's view (D3): business-wide figures are null. */
export const AnalyticsView = z.object({
  scope: z.enum(['business', 'own']),
  generatedAt: InsightsTime,
  range: z.object({
    from: PlainDate,
    to: PlainDate,
    days: z.int().min(1).max(366),
    /** `week` (Monday weeks) when days > 92 (D4). */
    bucket: z.enum(['day', 'week']),
  }),
  trend: z.object({
    /** Bucket start dates, oldest first, every bucket present. */
    buckets: z.array(PlainDate),
    /** `counts.length = buckets.length`; channels with total 0 included. */
    channels: z.array(
      z.object({
        channel: ConversationChannel,
        total: z.int().min(0),
        counts: z.array(z.int().min(0)),
      }),
    ),
    total: z.int().min(0),
  }),
  topQuestions: z
    .array(z.object({ factId: z.uuid(), label: z.string(), answers: z.int().min(1) }))
    .max(10)
    .nullable(),
  /** Null without `kb.manage`. */
  unanswered: z
    .object({
      asks: z.int().min(0),
      ungrouped: z.int().min(0),
      byReason: z.object({
        unavailable: z.int().min(0),
        unsure: z.int().min(0),
        escalated: z.int().min(0),
      }),
      topics: z
        .array(
          z.object({
            correctionId: z.uuid(),
            question: z.string(),
            asks: z.int().min(1),
            open: z.boolean(),
          }),
        )
        .max(10),
    })
    .nullable(),
  conversion: z
    .object({
      conversations: z.int().min(0),
      withLead: z.int().min(0),
      byChannel: z.array(
        z.object({
          channel: ConversationChannel,
          conversations: z.int().min(0),
          withLead: z.int().min(0),
        }),
      ),
    })
    .nullable(),
  responseTimes: z.object({
    ai: AnalyticsDuration.nullable(),
    staff: AnalyticsDuration.extend({ unanswered: z.int().min(0) }),
  }),
  /** Thumbs-down only until FEAT-031 adds thumbs up and ratings. */
  feedback: z.object({ thumbsDown: z.int().min(0), conversations: z.int().min(0) }).nullable(),
  /** Null without approval rights. */
  approvals: z
    .object({
      created: z.int().min(0),
      pending: z.int().min(0),
      approved: z.int().min(0),
      editedApproved: z.int().min(0),
      rejected: z.int().min(0),
      expired: z.int().min(0),
      undeliverable: z.int().min(0),
      meanDecideSeconds: z.int().nullable(),
      medianDecideSeconds: z.int().nullable(),
      /** Most common first. */
      editChanges: z.array(z.object({ change: ApprovalEditChange, count: z.int().min(1) })),
      latestReasons: z
        .array(
          z.object({
            status: z.enum(['edited_approved', 'rejected']),
            reason: z.string(),
            decidedAt: InsightsTime,
          }),
        )
        .max(5),
    })
    .nullable(),
});
export type AnalyticsView = z.infer<typeof AnalyticsView>;

// ---- Abuse protection (GOV-13; FEAT-071 §3) ---------------------------------------------------
// The widget's 429 body and the operator Alerts list. Alerts carry numbers only (ADR-014 spirit).

/** 429 on `POST /widget/v1/conversations` and `…/messages`; `Retry-After` carries the same. */
export const RateLimited = z.object({
  error: z.literal('rate_limited'),
  /** English; the widget shows its own localised text. */
  message: z.string(),
  retryAfterSeconds: z.int().min(1).max(3600),
});
export type RateLimited = z.infer<typeof RateLimited>;

/** The same list as the `operator_alerts_kind_ck` check. */
export const OPS_ALERT_KINDS = [
  'spend_spike',
  'conversation_limit',
  'message_limit',
  'automation_suspect',
  // FEAT-072 §3: a tenant notice unsent 12 h after confirmation; a notice that failed for 24 h.
  'incident_notice_due',
  'incident_notice_failed',
] as const;
export type OpsAlertKind = (typeof OPS_ALERT_KINDS)[number];

/** An SGT hour, `YYYY-MM-DDTHH` (the alert's bucket). */
const SgHour = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}$/);
const Usd = z.number().min(0);

export const OpsAlertDetail = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('spend_spike'),
    day: SgDate,
    todayUsd: Usd,
    averageUsd: Usd,
    /** today ÷ average, two decimals; null when the tenant has no baseline (under 7 days). */
    ratio: z.number().min(0).nullable(),
    baselineDays: z.int().min(0).max(30),
  }),
  z.object({ kind: z.literal('conversation_limit'), hour: SgHour, refused: z.int().min(1) }),
  z.object({
    kind: z.literal('message_limit'),
    hour: SgHour,
    refused: z.int().min(1),
    visitors: z.int().min(1),
  }),
  z.object({ kind: z.literal('automation_suspect'), hour: SgHour, conversations: z.int().min(1) }),
  z.object({
    kind: z.literal('incident_notice_due'),
    incidentId: z.uuid(),
    ref: z.string(),
    confirmedAt: OpsTime,
    dueAt: OpsTime,
  }),
  z.object({
    kind: z.literal('incident_notice_failed'),
    incidentId: z.uuid(),
    ref: z.string(),
    attempts: z.int().min(1),
  }),
]);
export type OpsAlertDetail = z.infer<typeof OpsAlertDetail>;

export const OpsAlert = z.object({
  id: z.uuid(),
  kind: z.enum(OPS_ALERT_KINDS),
  tenant: OpsRef,
  raisedAt: OpsTime,
  detail: OpsAlertDetail,
  acknowledged: z.object({ at: OpsTime, by: OpsRef }).nullable(),
});
export type OpsAlert = z.infer<typeof OpsAlert>;

export const OPS_ALERT_STATES = ['open', 'acknowledged', 'all'] as const;
export type OpsAlertState = (typeof OPS_ALERT_STATES)[number];
export const OpsAlertQuery = z.strictObject({
  state: z.enum(OPS_ALERT_STATES).default('open'),
  kind: z.enum(OPS_ALERT_KINDS).optional(),
  tenant: z.uuid().optional(),
  cursor: z.string().min(1).max(200).optional(),
});
export type OpsAlertQuery = z.infer<typeof OpsAlertQuery>;
export const OpsAlertList = z.object({
  alerts: z.array(OpsAlert),
  nextCursor: z.string().nullable(),
  /** Open alerts across all tenants and kinds, for the nav count. */
  openCount: z.int().min(0),
});
export type OpsAlertList = z.infer<typeof OpsAlertList>;

// ---- Security incidents (GOV-10, UC-38; FEAT-072 §3) -------------------------------------------
// The operator console's incident register and tenant notices. Text is stored after `piiMask`.

/** The same lists as the db checks. */
export const INCIDENT_STATUSES = ['suspected', 'assessing', 'confirmed', 'closed'] as const;
export type IncidentStatus = (typeof INCIDENT_STATUSES)[number];
export const INCIDENT_OUTCOMES = ['breach', 'not_breach'] as const;
export type IncidentOutcome = (typeof INCIDENT_OUTCOMES)[number];
export const INCIDENT_SOURCES = [
  'operator_alert',
  'tenant_report',
  'sub_processor',
  'staff',
  'other',
] as const;
export type IncidentSource = (typeof INCIDENT_SOURCES)[number];
export const INCIDENT_DATA_CATEGORIES = [
  'contact_details',
  'conversation_content',
  'uploaded_files',
  'lead_details',
  'staff_accounts',
  'other',
] as const;
export type IncidentDataCategory = (typeof INCIDENT_DATA_CATEGORIES)[number];
export const INCIDENT_TENANT_STATES = ['possible', 'affected', 'not_affected'] as const;
export type IncidentTenantState = (typeof INCIDENT_TENANT_STATES)[number];
export const INCIDENT_NOTICE_KINDS = ['initial', 'update'] as const;
export type IncidentNoticeKind = (typeof INCIDENT_NOTICE_KINDS)[number];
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
export type IncidentEventKind = (typeof INCIDENT_EVENT_KINDS)[number];
/** Facts a notice can lack; each renders as "Still being assessed" (§5.3). */
export const INCIDENT_NOTICE_MISSING = [
  'occurred',
  'cause',
  'harm',
  'containment',
  'individuals',
] as const;
export type IncidentNoticeMissing = (typeof INCIDENT_NOTICE_MISSING)[number];
/** Hours from a tenant's confirmation to its notice deadline (GOV-10, D3). */
export const INCIDENT_NOTICE_HOURS = 24;
export const INCIDENT_INDIVIDUALS_MAX = 10_000_000;

export const IncidentText = z.string().trim().min(1).max(4000);
export const IncidentTitle = z.string().trim().min(1).max(120);
const IncidentRef = z.string().regex(/^INC-\d{4}-\d{3,}$/);

export const OpsIncidentSummary = z.object({
  id: z.uuid(),
  ref: IncidentRef,
  title: z.string(),
  status: z.enum(INCIDENT_STATUSES),
  outcome: z.enum(INCIDENT_OUTCOMES).nullable(),
  detectedAt: OpsTime,
  tenants: z.object({
    total: z.int().min(0),
    affected: z.int().min(0),
    notified: z.int().min(0),
    overdue: z.int().min(0),
  }),
  /** The earliest due time of an affected tenant with no sent notice. */
  nextDueAt: OpsTime.nullable(),
});
export type OpsIncidentSummary = z.infer<typeof OpsIncidentSummary>;

export const OpsIncidentNotice = z.object({
  id: z.uuid(),
  kind: z.enum(INCIDENT_NOTICE_KINDS),
  queuedAt: OpsTime,
  queuedBy: OpsRef,
  sentAt: OpsTime.nullable(),
  recipients: z.int().min(0).nullable(),
  attempts: z.int().min(0),
  failedAt: OpsTime.nullable(),
});
export type OpsIncidentNotice = z.infer<typeof OpsIncidentNotice>;

export const OpsIncidentTenant = z.object({
  tenant: OpsRef,
  state: z.enum(INCIDENT_TENANT_STATES),
  addedAt: OpsTime,
  confirmedAt: OpsTime.nullable(),
  /** confirmedAt + 24 h. */
  dueAt: OpsTime.nullable(),
  individuals: z.int().min(0).nullable(),
  /** Affected, past dueAt, and no sent notice. */
  overdue: z.boolean(),
  notices: z.array(OpsIncidentNotice),
});
export type OpsIncidentTenant = z.infer<typeof OpsIncidentTenant>;

export const OpsIncidentEvent = z.object({
  id: z.uuid(),
  at: OpsTime,
  kind: z.enum(INCIDENT_EVENT_KINDS),
  operator: OpsRef.nullable(),
  tenant: OpsRef.nullable(),
  note: z.string().nullable(),
});
export type OpsIncidentEvent = z.infer<typeof OpsIncidentEvent>;

export const OpsIncident = OpsIncidentSummary.extend({
  source: z.enum(INCIDENT_SOURCES),
  occurredFrom: OpsTime.nullable(),
  occurredTo: OpsTime.nullable(),
  summary: z.string(),
  cause: z.string().nullable(),
  dataCategories: z.array(z.enum(INCIDENT_DATA_CATEGORIES)),
  harm: z.string().nullable(),
  containment: z.string().nullable(),
  tenantSteps: z.string().nullable(),
  closedNote: z.string().nullable(),
  version: z.int().min(1),
  /** Summary counts stay under `tenantCounts`; `tenants` is the full list here. */
  tenantCounts: OpsIncidentSummary.shape.tenants,
  tenants: z.array(OpsIncidentTenant),
  events: z.array(OpsIncidentEvent),
});
export type OpsIncident = z.infer<typeof OpsIncident>;

export const OpsIncidentNoticePreview = z.object({
  subject: z.string(),
  text: z.string(),
  recipients: z.int().min(0),
  missing: z.array(z.enum(INCIDENT_NOTICE_MISSING)),
});
export type OpsIncidentNoticePreview = z.infer<typeof OpsIncidentNoticePreview>;

const NullableText = IncidentText.nullable();
export const OpsIncidentCreate = z.strictObject({
  title: IncidentTitle,
  source: z.enum(INCIDENT_SOURCES),
  detectedAt: OpsTime,
  summary: IncidentText,
});
export type OpsIncidentCreate = z.infer<typeof OpsIncidentCreate>;
export const OpsIncidentUpdate = z
  .strictObject({
    version: z.int().min(1),
    title: IncidentTitle.optional(),
    source: z.enum(INCIDENT_SOURCES).optional(),
    detectedAt: OpsTime.optional(),
    occurredFrom: OpsTime.nullable().optional(),
    occurredTo: OpsTime.nullable().optional(),
    summary: IncidentText.optional(),
    cause: NullableText.optional(),
    dataCategories: z
      .array(z.enum(INCIDENT_DATA_CATEGORIES))
      .max(INCIDENT_DATA_CATEGORIES.length)
      .optional(),
    harm: NullableText.optional(),
    containment: NullableText.optional(),
    tenantSteps: NullableText.optional(),
  })
  .refine(
    (b) =>
      !b.occurredFrom || !b.occurredTo || Date.parse(b.occurredFrom) <= Date.parse(b.occurredTo),
    { path: ['occurredTo'], message: 'occurredTo is before occurredFrom' },
  );
export type OpsIncidentUpdate = z.infer<typeof OpsIncidentUpdate>;
export const OpsIncidentStatusBody = z
  .strictObject({
    version: z.int().min(1),
    status: z.enum(['assessing', 'confirmed', 'closed']),
    outcome: z.enum(INCIDENT_OUTCOMES).optional(),
    note: IncidentText.optional(),
  })
  .refine((b) => b.status !== 'closed' || (b.outcome !== undefined && b.note !== undefined), {
    path: ['outcome'],
    message: 'closing needs an outcome and a note',
  });
export type OpsIncidentStatusBody = z.infer<typeof OpsIncidentStatusBody>;
export const OpsIncidentTenantsBody = z.strictObject({
  tenantIds: z.array(z.uuid()).min(1).max(200),
});
export type OpsIncidentTenantsBody = z.infer<typeof OpsIncidentTenantsBody>;
export const OpsIncidentTenantBody = z.strictObject({
  state: z.enum(['affected', 'not_affected']),
  individuals: z.int().min(0).max(INCIDENT_INDIVIDUALS_MAX).nullable().optional(),
  note: IncidentText.optional(),
});
export type OpsIncidentTenantBody = z.infer<typeof OpsIncidentTenantBody>;
export const OpsIncidentNoticeBody = z.strictObject({ kind: z.enum(INCIDENT_NOTICE_KINDS) });
export type OpsIncidentNoticeBody = z.infer<typeof OpsIncidentNoticeBody>;
export const OpsIncidentNoticePreviewQuery = z.strictObject({
  kind: z.enum(INCIDENT_NOTICE_KINDS).default('initial'),
});
export const OpsIncidentNoteBody = z.strictObject({ note: IncidentText });
export type OpsIncidentNoteBody = z.infer<typeof OpsIncidentNoteBody>;
export const OPS_INCIDENT_FILTERS = ['open', 'closed', 'all'] as const;
export type OpsIncidentFilter = (typeof OPS_INCIDENT_FILTERS)[number];
export const OpsIncidentQuery = z.strictObject({
  status: z.enum(OPS_INCIDENT_FILTERS).default('open'),
  cursor: z.string().min(1).max(200).optional(),
});
export type OpsIncidentQuery = z.infer<typeof OpsIncidentQuery>;
export const OpsIncidentList = z.object({
  incidents: z.array(OpsIncidentSummary),
  nextCursor: z.string().nullable(),
  /** Incidents not closed, for the nav count. */
  openCount: z.int().min(0),
});
export type OpsIncidentList = z.infer<typeof OpsIncidentList>;
export const OpsIncidentParams = z.strictObject({ id: z.uuid() });
export const OpsIncidentTenantParams = z.strictObject({ id: z.uuid(), tenantId: z.uuid() });
