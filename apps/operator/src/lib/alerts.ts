import {
  OPS_ALERT_KINDS,
  OPS_ALERT_STATES,
  type OpsAlert,
  type OpsAlertKind,
  type OpsAlertState,
} from '@kaki/contracts';
import { count, dateTime, spendText } from './format.ts';
import { dueTime } from './incidents.ts';

/** Query key prefix of the Alerts list and the nav's open count (both refetch on acknowledge). */
export const ALERTS_KEY = ['ops-alerts'] as const;

/** Alerts kind texts (ui-design SCR-OPS-006): one per `OPS_ALERT_KINDS` code. */
export const KIND_TEXT: Record<OpsAlertKind, string> = {
  spend_spike: 'Spend spike',
  conversation_limit: 'New-chat limit hit',
  message_limit: 'Message limit hit',
  automation_suspect: 'Automated traffic',
  incident_notice_due: 'Incident notice due',
  incident_notice_failed: 'Incident notice failed',
};

/** "14:00" from an SGT hour bucket `YYYY-MM-DDTHH`. */
const hourText = (hour: string) => `${hour.slice(11, 13)}:00`;

const RATIO = new Intl.NumberFormat('en-SG', { maximumFractionDigits: 1 });

/** The Detail column: numbers only, as the alert carries (FEAT-071 §3). */
export function alertDetailText(a: Pick<OpsAlert, 'detail'>): string {
  const d = a.detail;
  switch (d.kind) {
    case 'spend_spike':
      return d.ratio === null
        ? `${spendText(d.todayUsd)} today, new tenant (under 7 days)`
        : `${spendText(d.todayUsd)} today, ${RATIO.format(d.ratio)}× the daily average of ${spendText(d.averageUsd)} over ${d.baselineDays} days`;
    case 'incident_notice_due':
      return `${d.ref}: notice to this business is due by ${dueTime(d.dueAt)}`;
    case 'incident_notice_failed':
      return `${d.ref}: notice couldn't be delivered after ${count(d.attempts)} attempts`;
    case 'conversation_limit':
      return `${count(d.refused)} new ${d.refused === 1 ? 'chat' : 'chats'} refused in the hour from ${hourText(d.hour)}`;
    case 'message_limit':
      return `${count(d.refused)} ${d.refused === 1 ? 'message' : 'messages'} refused from ${count(d.visitors)} ${d.visitors === 1 ? 'visitor' : 'visitors'} in the hour from ${hourText(d.hour)}`;
    case 'automation_suspect':
      return `${count(d.conversations)} ${d.conversations === 1 ? 'chat' : 'chats'} without normal browser activity in the hour from ${hourText(d.hour)}. Not blocked.`;
  }
}

/** The incident an incident alert links to (FEAT-072 ui-design), else null. */
export const alertIncidentId = (a: Pick<OpsAlert, 'detail'>) =>
  a.detail.kind === 'incident_notice_due' || a.detail.kind === 'incident_notice_failed'
    ? a.detail.incidentId
    : null;

/** "Open", or "Acknowledged by Mei, 23 Dec 2026, 2:05 pm". */
export const alertStatusText = (a: Pick<OpsAlert, 'acknowledged'>) =>
  a.acknowledged
    ? `Acknowledged by ${a.acknowledged.by.name}, ${dateTime(a.acknowledged.at)}`
    : 'Open';

export interface AlertFilters {
  state: OpsAlertState;
  kind: OpsAlertKind | '';
  tenant: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** URL-held filters; unknown values fall back to the defaults (Open, all kinds, all tenants). */
export function alertFiltersFromSearch(s: URLSearchParams): AlertFilters {
  const state = s.get('state') ?? '';
  const kind = s.get('kind') ?? '';
  const tenant = s.get('tenant') ?? '';
  return {
    state: (OPS_ALERT_STATES as readonly string[]).includes(state)
      ? (state as OpsAlertState)
      : 'open',
    kind: (OPS_ALERT_KINDS as readonly string[]).includes(kind) ? (kind as OpsAlertKind) : '',
    tenant: UUID.test(tenant) ? tenant : '',
  };
}

/** Leaves out the defaults, so a clean URL means Open with no filters. */
export function alertFiltersToSearch(f: AlertFilters) {
  const s = new URLSearchParams();
  if (f.state !== 'open') s.set('state', f.state);
  if (f.kind) s.set('kind', f.kind);
  if (f.tenant) s.set('tenant', f.tenant);
  return s;
}

/**
 * Where focus goes after acknowledging `id` (ui-design): the next open row's button, else
 * the previous one's, else null (the table caption).
 */
export function focusAfterAcknowledge(openIds: string[], id: string): string | null {
  const i = openIds.indexOf(id);
  if (i < 0) return openIds[0] ?? null;
  return openIds[i + 1] ?? openIds[i - 1] ?? null;
}
