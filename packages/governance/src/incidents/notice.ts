import type {
  IncidentDataCategory,
  IncidentNoticeKind,
  IncidentNoticeMissing,
  IncidentSource,
} from '@kaki/contracts';

/**
 * The tenant notice (GOV-10; FEAT-072 §5.2–§5.3): a plain-text English email with the facts a
 * tenant needs for its own PDPC assessment. Pure: the api renders it for the preview and again
 * when queuing (the body is then frozen). Counts and categories only, never anyone's personal
 * data (D6); no sign-in links.
 */

export interface IncidentNoticeInput {
  kind: IncidentNoticeKind;
  ref: string;
  tenantName: string;
  summary: string;
  source: IncidentSource;
  detectedAt: Date | string;
  occurredFrom: Date | string | null;
  occurredTo: Date | string | null;
  cause: string | null;
  dataCategories: readonly IncidentDataCategory[];
  harm: string | null;
  containment: string | null;
  tenantSteps: string | null;
  /** This tenant's own estimate; null = still being assessed. */
  individuals: number | null;
  supportEmail: string;
  /** When the notice was prepared (queue or preview time). */
  preparedAt: Date;
}

export const STILL_ASSESSING = 'Still being assessed';

export const INCIDENT_SOURCE_TEXT: Record<IncidentSource, string> = {
  operator_alert: 'Our monitoring raised an alert',
  tenant_report: 'A business using our service reported it',
  sub_processor: 'One of our service providers told us',
  staff: 'Our staff noticed it',
  other: 'Other',
};

export const INCIDENT_CATEGORY_TEXT: Record<IncidentDataCategory, string> = {
  contact_details: 'Contact details (names, email addresses, phone numbers)',
  conversation_content: 'Conversation content',
  uploaded_files: 'Uploaded files',
  lead_details: 'Lead details',
  staff_accounts: 'Staff accounts',
  other: 'Other data',
};

export const PDPC_TEXT =
  'Under the PDPA you must assess within 30 days whether this breach is notifiable, and if it is, ' +
  'notify PDPC within 3 calendar days of that assessment and tell affected people where required. ' +
  "PDPC's guide: https://www.pdpc.gov.sg/report-data-breach.";

const SGT = new Intl.DateTimeFormat('en-SG', {
  timeZone: 'Asia/Singapore',
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});
/** "24 Dec 2026, 14:05 SGT". */
export function sgtTime(d: Date | string): string {
  return `${SGT.format(new Date(d))} SGT`;
}

const orAssessing = (s: string | null | undefined) =>
  s !== null && s !== undefined && s.trim() !== '' ? s.trim() : STILL_ASSESSING;

export function renderIncidentNotice(n: IncidentNoticeInput): {
  subject: string;
  text: string;
  missing: IncidentNoticeMissing[];
} {
  const missing: IncidentNoticeMissing[] = [];
  if (!n.occurredFrom && !n.occurredTo) missing.push('occurred');
  if (!n.cause?.trim()) missing.push('cause');
  if (n.individuals === null) missing.push('individuals');
  if (!n.harm?.trim()) missing.push('harm');
  if (!n.containment?.trim()) missing.push('containment');

  const occurred =
    n.occurredFrom && n.occurredTo
      ? `Between ${sgtTime(n.occurredFrom)} and ${sgtTime(n.occurredTo)}`
      : n.occurredFrom
        ? `From ${sgtTime(n.occurredFrom)}`
        : n.occurredTo
          ? `Until ${sgtTime(n.occurredTo)}`
          : STILL_ASSESSING;
  const categories = n.dataCategories.length
    ? n.dataCategories.map((c) => `- ${INCIDENT_CATEGORY_TEXT[c]}`).join('\n')
    : STILL_ASSESSING;
  const people =
    n.individuals === null
      ? STILL_ASSESSING
      : `About ${n.individuals.toLocaleString('en-SG')} of your customers or staff`;
  const subject =
    n.kind === 'initial'
      ? `Security incident notice ${n.ref}: your business data was affected`
      : `Update to security incident ${n.ref}`;
  const intro =
    n.kind === 'initial'
      ? `We are writing to tell you about a security incident that affected data we hold for ${n.tenantName}. As your data intermediary we are notifying you within 24 hours of confirming that your data was affected.`
      : `This is an update to security incident ${n.ref}, which affected data we hold for ${n.tenantName}. It replaces the facts in our earlier notice.`;
  const section = (title: string, body: string) => `${title}\n${body}`;
  const text = [
    intro,
    section('What happened', orAssessing(n.summary)),
    section('When it happened', occurred),
    section('When we found it', sgtTime(n.detectedAt)),
    section('How we found it', INCIDENT_SOURCE_TEXT[n.source]),
    section('Cause', orAssessing(n.cause)),
    section('The kinds of data involved', categories),
    section('How many of your customers or staff are affected', people),
    section('Likely impact', orAssessing(n.harm)),
    section('What we have done', orAssessing(n.containment)),
    section(
      'What you should do',
      [n.tenantSteps?.trim(), PDPC_TEXT].filter((s): s is string => Boolean(s)).join('\n\n'),
    ),
    section('Who to contact', `Reply to this email or write to ${n.supportEmail}.`),
    `Reference: ${n.ref}. Prepared ${sgtTime(n.preparedAt)}.`,
  ].join('\n\n');
  return { subject, text, missing };
}
