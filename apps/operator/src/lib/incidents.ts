import {
  OPS_INCIDENT_FILTERS,
  type IncidentDataCategory,
  type IncidentEventKind,
  type IncidentNoticeKind,
  type IncidentNoticeMissing,
  type IncidentOutcome,
  type IncidentSource,
  type IncidentStatus,
  type IncidentTenantState,
  type OpsIncident,
  type OpsIncidentEvent,
  type OpsIncidentFilter,
  type OpsIncidentNotice,
  type OpsIncidentSummary,
  type OpsIncidentTenant,
} from '@kaki/contracts';
import { count, dateTime, shortDate } from './format.ts';

/** Texts and rules of SCR-OPS-007 Incidents (FEAT-072 ui-design). SGT throughout. */

/** Query key prefix of the list, the detail and the nav's open count. */
export const INCIDENTS_KEY = ['ops-incidents'] as const;

/** The runbook on `main` in the public repo: the scheduler's `INCIDENT_RUNBOOK_URL` default. */
export const RUNBOOK_URL =
  'https://github.com/codeforests/kakiagent/blob/main/docs/operations/incident-runbook.md';

export const STATUS_TEXT: Record<IncidentStatus, string> = {
  suspected: 'Suspected',
  assessing: 'Assessing',
  confirmed: 'Confirmed',
  closed: 'Closed',
};

export const OUTCOME_TEXT: Record<IncidentOutcome, string> = {
  breach: 'Breach',
  not_breach: 'Not a breach',
};

/** "Closed: breach", "Closed: not a breach", or the open status. */
export const statusText = (i: { status: IncidentStatus; outcome: IncidentOutcome | null }) =>
  i.status === 'closed' && i.outcome
    ? `Closed: ${OUTCOME_TEXT[i.outcome].toLowerCase()}`
    : STATUS_TEXT[i.status];

export const SOURCE_TEXT: Record<IncidentSource, string> = {
  operator_alert: 'Operator alert',
  tenant_report: 'Report from a business',
  sub_processor: 'Sub-processor notice',
  staff: 'Our staff',
  other: 'Other',
};

export const CATEGORY_TEXT: Record<IncidentDataCategory, string> = {
  contact_details: 'Contact details',
  conversation_content: 'Conversation content',
  uploaded_files: 'Uploaded files',
  lead_details: 'Lead details',
  staff_accounts: 'Staff accounts',
  other: 'Other',
};

export const TENANT_STATE_TEXT: Record<IncidentTenantState, string> = {
  possible: 'Possible',
  affected: 'Affected',
  not_affected: 'Not affected',
};

export const NOTICE_KIND_TEXT: Record<IncidentNoticeKind, string> = {
  initial: 'Initial',
  update: 'Update',
};

/** The facts a notice still lacks, as the preview's warning names them. */
export const MISSING_TEXT: Record<IncidentNoticeMissing, string> = {
  occurred: 'when it happened',
  cause: 'cause',
  harm: 'likely impact',
  containment: 'what we have done',
  individuals: 'people affected',
};

export const missingText = (missing: IncidentNoticeMissing[]) =>
  missing.length
    ? `Still being assessed: ${missing.map((m) => MISSING_TEXT[m]).join(', ')}. You can send now and follow with an update.`
    : null;

const HM = new Intl.DateTimeFormat('en-SG', {
  timeZone: 'Asia/Singapore',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

/** "25 Dec, 14:05" (due times, ui-design). */
export const dueTime = (iso: string) => `${shortDate(iso)}, ${HM.format(new Date(iso))}`;

/** The list's Next notice due: "by 25 Dec, 14:05", "Overdue since 25 Dec, 14:05" or "—". */
export function nextDueText(dueAt: string | null, now: Date = new Date()) {
  if (!dueAt) return { text: '—', overdue: false };
  const overdue = Date.parse(dueAt) <= now.getTime();
  return { text: `${overdue ? 'Overdue since' : 'by'} ${dueTime(dueAt)}`, overdue };
}

/** "2 affected of 3 · 1 notified", "None yet". */
export function tenantsText(t: OpsIncidentSummary['tenants']) {
  if (t.total === 0) return 'None yet';
  return `${count(t.affected)} affected of ${count(t.total)} · ${count(t.notified)} notified`;
}

/** "about 120" or "Still being assessed". */
export const individualsText = (n: number | null) =>
  n === null ? 'Still being assessed' : `about ${count(n)}`;

/** A notice queued and neither sent nor given up on. */
export const unsentNotice = (t: OpsIncidentTenant) =>
  t.notices.find((n) => n.sentAt === null && n.failedAt === null) ?? null;
const sentInitial = (t: OpsIncidentTenant) =>
  t.notices.some((n) => n.kind === 'initial' && n.sentAt !== null);

/** The Businesses table's Notice due cell. */
export function tenantDueText(t: OpsIncidentTenant, now: Date = new Date()) {
  if (t.state !== 'affected' || !t.dueAt) return { text: '—', overdue: false };
  if (sentInitial(t)) return { text: 'Notified', overdue: false };
  return nextDueText(t.dueAt, now);
}

/**
 * The notice button of an affected row: Notify until an initial notice is sent, then Send
 * update; disabled while one is still being sent. Null for possible and not-affected rows.
 */
export function noticeAction(t: OpsIncidentTenant) {
  if (t.state !== 'affected') return null;
  const kind: IncidentNoticeKind = sentInitial(t) ? 'update' : 'initial';
  return {
    kind,
    label: kind === 'initial' ? 'Notify' : 'Send update',
    pending: unsentNotice(t),
  };
}

/** The Notices log's Sent cell. */
export function noticeSentText(n: OpsIncidentNotice) {
  if (n.sentAt) return { text: dateTime(n.sentAt), failed: false };
  if (n.failedAt) return { text: 'Failed after 24 hours', failed: true };
  return { text: `Sending, attempt ${Math.max(1, n.attempts)}`, failed: false };
}

export const recipientsText = (n: number | null) =>
  n === null ? '—' : `${count(n)} ${n === 1 ? 'person' : 'people'}`;

/** Due-banner lines: affected businesses with no sent initial notice, earliest first. */
export function dueLines(incident: Pick<OpsIncident, 'tenants'>, now: Date = new Date()) {
  return incident.tenants
    .filter((t) => t.state === 'affected' && t.dueAt && !sentInitial(t))
    .sort((a, b) => Date.parse(a.dueAt!) - Date.parse(b.dueAt!))
    .map((t) => {
      const overdue = Date.parse(t.dueAt!) <= now.getTime();
      return {
        id: t.tenant.id,
        overdue,
        text: overdue
          ? `Overdue: ${t.tenant.name} was due by ${dueTime(t.dueAt!)}`
          : `Notify ${t.tenant.name} by ${dueTime(t.dueAt!)}`,
      };
    });
}

/** The timeline's line for an event (events carry the operator's note, not the change). */
export function eventText(e: Pick<OpsIncidentEvent, 'kind' | 'tenant'>) {
  const name = e.tenant?.name ?? 'a business';
  const text: Record<IncidentEventKind, string> = {
    recorded: 'Recorded the incident',
    updated: 'Updated the assessment',
    status_changed: 'Status changed',
    tenant_added: `Added ${name}`,
    tenant_affected: `Marked ${name} affected`,
    tenant_not_affected: `Marked ${name} not affected`,
    notice_queued: `Queued a notice to ${name}`,
    notice_sent: `Notice sent to ${name}`,
    notice_failed: `Notice to ${name} couldn't be delivered`,
    note: 'Added a note',
    closed: 'Closed the incident',
  };
  return text[e.kind];
}

/** Errors the notice dialog names; anything else is the generic text. */
export function noticeErrorText(code: string | null) {
  if (code === 'notice_pending') return 'A notice to this business is still being sent.';
  if (code === 'no_support_email') return 'Set the platform support email before sending notices.';
  return null;
}

/** Errors the close dialog names. */
export function closeErrorText(code: string | null) {
  if (code === 'tenants_pending')
    return 'Every affected business needs a sent notice, and no business can be left as possible.';
  if (code === 'tenants_affected')
    return "A business is marked affected, so this can't close as not a breach.";
  return null;
}

export const STALE_TEXT = 'Someone else changed this incident. Reload to see their changes.';

/** `?status=` of the list; unknown values mean Open. */
export function filterFromSearch(s: URLSearchParams): OpsIncidentFilter {
  const v = s.get('status') ?? '';
  return (OPS_INCIDENT_FILTERS as readonly string[]).includes(v)
    ? (v as OpsIncidentFilter)
    : 'open';
}

const INPUT = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Singapore',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

/** A `datetime-local` value in SGT ("2026-12-24T14:05") for a moment. */
export function toSgtInput(iso: string | Date) {
  const p = Object.fromEntries(
    INPUT.formatToParts(typeof iso === 'string' ? new Date(iso) : iso).map((x) => [
      x.type,
      x.value,
    ]),
  );
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}

/** The ISO moment of an SGT `datetime-local` value (SGT has no DST), or null when invalid. */
export function fromSgtInput(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) return null;
  const ms = Date.parse(`${value}:00+08:00`);
  return Number.isNaN(ms) ? null : new Date(ms).toISOString();
}
