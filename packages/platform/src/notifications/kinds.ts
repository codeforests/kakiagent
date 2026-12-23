import { schema } from '@kaki/db';

/**
 * Alert kinds (LED-04; FEAT-052 §5.1). `ALERT_EVENTS` are the events a member can turn on or
 * off; `test` is the internal test alert (D11), never muted or held.
 *
 * Urgency is the producer's call (SRS §1.4, D6): a visitor-requested escalation, or an approval
 * within 30 minutes of its SLA. Urgent bypasses quiet hours only, never a muted event.
 */
export const ALERT_EVENTS = schema.ALERT_EVENTS;
export const NOTIFICATION_KINDS = schema.NOTIFICATION_KINDS;
/** Alert channels (FEAT-037 D8): one row per recipient per channel. */
export const CHANNELS = ['email', 'telegram'] as const;
export type AlertChannel = (typeof CHANNELS)[number];

export type AlertEvent = (typeof ALERT_EVENTS)[number];
export type NotificationKind = (typeof NOTIFICATION_KINDS)[number];
/**
 * The event a kind is muted with (FEAT-044 D6): a reminder follows its escalation's mute and an
 * undeliverable approval its approval's (FEAT-055 §4), so there is no separate preference. Null: never muted (the test alert; a data request's legal deadline, FEAT-061 D8).
 */
export function muteEvent(kind: NotificationKind): AlertEvent | null {
  // FEAT-062 §5.6: the person asked for the export, so its outcome is never muted.
  if (
    kind === 'test' ||
    kind === 'dsr_due_soon' ||
    kind === 'export_ready' ||
    kind === 'export_failed' ||
    // FEAT-010 D10: ownership and deletion concern the whole business, so never muted.
    kind === 'ownership_transfer_requested' ||
    kind === 'ownership_transfer_answered' ||
    kind === 'tenant_deletion_scheduled' ||
    kind === 'tenant_deletion_reminder' ||
    // FEAT-067 D8: plan usage and downgrades concern the whole business, so never muted.
    kind === 'plan_usage' ||
    kind === 'plan_downgrade_scheduled' ||
    kind === 'plan_downgrade_applied'
  )
    return null;
  if (kind === 'escalation_reminder') return 'escalation';
  if (kind === 'approval_undeliverable') return 'approval_pending';
  return kind;
}
export type SubjectType = (typeof schema.NOTIFICATION_SUBJECTS)[number];

/** What an alert is about: a conversation, an approval, a lead, or (test alert) the user. */
export interface Subject {
  type: SubjectType;
  id: string;
}
