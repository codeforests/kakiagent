import type {
  ConversationStatus,
  Fact,
  FactStatus,
  OpsTenantDetail,
  Source,
  SupportArea,
  ThreadMessage,
} from '@kaki/contracts';
import { errorCode, OpsApiError } from './api.ts';

/**
 * Support sessions in the console (SCR-OPS-003 card, SCR-OPS-004; FEAT-063 ui-design): the
 * ended-state sentences, the card's state, and the read-only view's labels.
 */

const ENDED_TEXT: Record<string, string> = {
  revoked: 'The business revoked access.',
  expired: 'The access period is over.',
  idle: 'Ended after 30 minutes without activity.',
  signed_out: 'You signed out.',
  operator: 'You ended this session.',
  no_session: "You don't have a support session for this business.",
};

const SUSPENDED_TEXT = 'Not available while the account is suspended.';

export const AREA_NOT_GRANTED_TEXT = "The business didn't grant access to this area.";

/** Why the session view must close, from a read's error; null when the error is another kind. */
export function endedOf(err: unknown): string | null {
  if (!(err instanceof OpsApiError)) return null;
  if (err.code === 'support_ended') return ENDED_TEXT[err.reason ?? ''] ?? ENDED_TEXT.no_session!;
  if (err.code === 'area_not_granted') return AREA_NOT_GRANTED_TEXT;
  // An open session stops serving reads once the tenant is suspended (FEAT-063 D4).
  if (err.code === 'tenant_suspended') return SUSPENDED_TEXT;
  return null;
}

/** "conversations", "knowledge" or "conversations and knowledge". */
export function areasText(areas: readonly SupportArea[]): string {
  const c = areas.includes('conversations');
  const k = areas.includes('knowledge');
  if (c && k) return 'conversations and knowledge';
  return k ? 'knowledge' : 'conversations';
}

/** What the tenant page's Support access card shows. */
export type SupportCardState =
  | { kind: 'none' }
  | { kind: 'suspended' }
  | { kind: 'mine' }
  | { kind: 'in_use'; by: string }
  | { kind: 'open' };

export function supportCardState(t: Pick<OpsTenantDetail, 'status' | 'support'>): SupportCardState {
  const grant = t.support?.grant ?? null;
  if (!grant) return { kind: 'none' };
  if (t.support?.mySession) return { kind: 'mine' };
  if (t.status === 'suspended') return { kind: 'suspended' };
  if (grant.operator) return { kind: 'in_use', by: grant.operator.name ?? 'another operator' };
  return { kind: 'open' };
}

/** The inline sentence for a 409 when opening a session. */
const OPEN_CONFLICT: Record<string, string> = {
  no_grant: 'The business no longer grants support access.',
  grant_in_use: 'Another operator is already using this access.',
  tenant_suspended: 'Not available while the account is suspended.',
};
export const openConflictText = (err: unknown) => OPEN_CONFLICT[errorCode(err) ?? ''] ?? null;

export const STATUS_TEXT: Record<ConversationStatus, string> = {
  ai: 'AI handling',
  escalated: 'Escalated',
  human: 'Team handling',
  waiting_approval: 'Waiting for approval',
  closed: 'Closed',
};

export const VIEW_OPTIONS: [string, string][] = [
  ['open', 'Open'],
  ['escalated', 'Escalated'],
  ['approval', 'Approval'],
  ['flagged', 'Flagged'],
  ['closed', 'Closed'],
];

export const CHANNEL_OPTIONS: [string, string][] = [
  ['', 'All channels'],
  ['widget', 'Website chat'],
  ['email', 'Email'],
  ['telegram', 'Telegram'],
];

/** Who wrote a message, as the read view labels it (staff names are never shown). */
export function authorText(m: Pick<ThreadMessage, 'author'>): string {
  if (m.author === 'visitor') return 'Visitor';
  if (m.author === 'agent') return 'AI';
  if (m.author === 'staff') return 'A team member';
  return 'Notice';
}

export const FACT_TYPE_TEXT: Record<Fact['type'], string> = {
  product: 'Product',
  faq: 'FAQ',
  policy: 'Policy',
  promotion: 'Promotion',
};

export const FACT_STATUS_TEXT: Record<FactStatus, string> = {
  needs_review: 'Needs review',
  approved: 'Approved',
  rejected: 'Rejected',
  conflicted: 'Conflict',
  disabled: 'Disabled',
};

/** Name or question, and a one-line value. */
export function factName(f: Fact): string {
  switch (f.type) {
    case 'product':
      return f.value.name;
    case 'faq':
      return f.value.question;
    default:
      return f.value.title;
  }
}

const clip = (s: string, n = 80) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

export function factValue(f: Fact): string {
  switch (f.type) {
    case 'product':
      return `S$${f.value.price}${f.value.unit ? ` per ${f.value.unit}` : ''}`;
    case 'faq':
      return clip(f.value.answer);
    case 'promotion':
      return clip(f.value.price ? `S$${f.value.price} · ${f.value.details}` : f.value.details);
    default:
      return clip(f.value.details);
  }
}

export const SOURCE_KIND_TEXT: Record<Source['kind'], string> = {
  website: 'Website',
  file: 'File',
  spreadsheet: 'Spreadsheet',
  chat: 'Chat export',
};

export const SOURCE_STATE_TEXT: Record<Source['status'], string> = {
  queued: 'Waiting',
  processing: 'Reading',
  ready: 'Ready',
  failed: 'Failed',
};

/** "12 KB", "1.2 MB". */
export function sizeText(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
