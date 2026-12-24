import type { OpsAuditAction, OpsAuditEntry } from '@kaki/contracts';
import { planName, reasonText } from './format.ts';

/** Operator audit texts (ui-design SCR-OPS-008): one per `OPS_AUDIT_ACTIONS` code. */
export const ACTION_TEXT: Record<OpsAuditAction, string> = {
  'operator.signed_in': 'Signed in',
  'operator.code_failed': 'Wrong authenticator code',
  'operator.locked': 'Locked after wrong codes',
  'operator.enrolled': 'Set up authenticator',
  'operator.recovery_code_used': 'Used a recovery code',
  'operator.recovery_codes_regenerated': 'New recovery codes',
  'operator.step_up': 'Confirmed with code',
  'operator.signed_out': 'Signed out',
  'operator.signed_out_everywhere': 'Signed out everywhere',
  'operator.added': 'Operator added',
  'operator.disabled': 'Operator disabled',
  'operator.two_step_reset': 'Authenticator reset',
  'tenant.viewed': 'Viewed tenant',
  'tenant.plan_changed': 'Changed plan',
  'tenant.suspended': 'Suspended tenant',
  'tenant.unsuspended': 'Unsuspended tenant',
  // FEAT-063: added in the backend build so the record stays complete; the UI build owns wording.
  'support.session_started': 'Started support session',
  'support.session_ended': 'Ended support session',
  'support.viewed': 'Viewed under support access',
  // FEAT-071 (SCR-OPS-006).
  'alert.acknowledged': 'Acknowledged alert',
  // FEAT-072 (SCR-OPS-007).
  'incident.recorded': 'Recorded incident',
  'incident.updated': 'Updated incident assessment',
  'incident.status_changed': 'Changed incident status',
  'incident.tenant_added': 'Added a business to an incident',
  'incident.tenant_assessed': 'Assessed a business for an incident',
  'incident.notice_queued': 'Queued a security notice',
  'incident.noted': 'Added an incident note',
  // FEAT-073: legal document versions (the UI session may refine these texts).
  'legal.published': 'Published a legal document version',
  'legal.withdrawn': 'Withdrew a scheduled legal document version',
};

/** The Action filter's option groups. */
export const ACTION_GROUPS: [string, OpsAuditAction[]][] = [
  [
    'Sign-in and account',
    (Object.keys(ACTION_TEXT) as OpsAuditAction[]).filter((a) => a.startsWith('operator.')),
  ],
  [
    'Tenants',
    (Object.keys(ACTION_TEXT) as OpsAuditAction[]).filter((a) => a.startsWith('tenant.')),
  ],
  [
    'Support access',
    (Object.keys(ACTION_TEXT) as OpsAuditAction[]).filter((a) => a.startsWith('support.')),
  ],
  ['Alerts', (Object.keys(ACTION_TEXT) as OpsAuditAction[]).filter((a) => a.startsWith('alert.'))],
  [
    'Incidents',
    (Object.keys(ACTION_TEXT) as OpsAuditAction[]).filter((a) => a.startsWith('incident.')),
  ],
  [
    'Legal documents',
    (Object.keys(ACTION_TEXT) as OpsAuditAction[]).filter((a) => a.startsWith('legal.')),
  ],
];

/** "Growth → Pro"; the reason; the note in quotes; "Recovery code" for that method. */
export function detailText(entry: Pick<OpsAuditEntry, 'detail'>) {
  const d = entry.detail;
  const out: string[] = [];
  if (d.from || d.to) out.push(`${planName(d.from ?? '—')} → ${planName(d.to ?? '—')}`);
  // FEAT-067: `pending: true` scheduled a downgrade; `false` is its cancellation.
  if (d.pending === true) out.push('Scheduled; the Owner chooses what pauses');
  if (d.pending === false) out.push('Scheduled change cancelled');
  if (d.reason) out.push(reasonText(d.reason));
  if (d.note) out.push(`“${d.note}”`);
  if (d.method === 'recovery') out.push('Recovery code');
  return out.join(' · ');
}

/** "Command line" for CLI entries, else the operator's name. */
export const actorText = (entry: Pick<OpsAuditEntry, 'actor' | 'operator'>) =>
  entry.actor === 'cli' ? 'Command line' : (entry.operator?.name ?? 'Unknown operator');

export interface AuditFilters {
  operator: string;
  action: string;
  tenant: string;
  from: string;
  to: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

export function auditFiltersFromSearch(s: URLSearchParams): AuditFilters {
  const pick = (k: string, ok: (v: string) => boolean) => {
    const v = s.get(k) ?? '';
    return ok(v) ? v : '';
  };
  return {
    operator: pick('operator', (v) => UUID.test(v)),
    action: pick('action', (v) => v in ACTION_TEXT),
    tenant: pick('tenant', (v) => UUID.test(v)),
    from: pick('from', (v) => DATE.test(v)),
    to: pick('to', (v) => DATE.test(v)),
  };
}

export function auditFiltersToSearch(f: AuditFilters) {
  const s = new URLSearchParams();
  for (const [k, v] of Object.entries(f)) if (v) s.set(k, v);
  return s;
}

/** "End date is before start date" when To < From (ISO dates compare as strings). */
export const dateRangeError = (f: Pick<AuditFilters, 'from' | 'to'>) =>
  f.from && f.to && f.to < f.from ? 'End date is before start date' : null;
