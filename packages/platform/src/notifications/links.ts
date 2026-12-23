import type { NotificationKind, Subject } from './kinds.js';

/** What `SendOptions.linkOf` is given to mint one recipient's link (FEAT-056 §5.2). */
export interface LinkItem {
  tenantId: string;
  userId: string;
  kind: NotificationKind;
  subject: Subject;
}
export type LinkOf = (item: LinkItem) => string | null;

export const SETTINGS_PATH = '/account/notifications';

/**
 * Where an alert's "Open in KakiAgent" goes (FEAT-052 §5.1): always the signed-in dashboard,
 * never a link carrying visitor data (D12). FEAT-056's `linkOf` puts the signed approval link first (`alertLink`).
 */
export function linkFor(
  kind: NotificationKind,
  subject: Subject,
  appUrl: string,
  tenantId?: string,
): string {
  const base = appUrl.replace(/\/+$/, '');
  switch (kind) {
    case 'escalation':
    case 'escalation_reminder':
      return `${base}/inbox/${subject.id}`;
    case 'approval_pending':
    case 'approval_undeliverable':
      return `${base}/approvals/${subject.id}`;
    case 'hot_lead':
    case 'consent_withdrawn':
      return `${base}/leads/${subject.id}`;
    case 'channel_degraded':
      return `${base}/settings/channels`;
    case 'test':
      return `${base}${SETTINGS_PATH}`;
    case 'dsr_due_soon':
      return `${base}/settings/privacy/requests/${subject.id}`;
    case 'export_ready':
    case 'export_failed':
      return `${base}/settings/export`;
    // FEAT-010 §4: the Accept ownership page switches to the transfer's workspace first.
    case 'ownership_transfer_requested':
      return tenantId
        ? `${base}/ownership/accept?workspace=${encodeURIComponent(tenantId)}`
        : `${base}/ownership/accept`;
    // The old Owner may be an Admin by now, so the team page (both roles can open it).
    case 'ownership_transfer_answered':
      return `${base}/settings/team`;
    case 'tenant_deletion_scheduled':
    case 'tenant_deletion_reminder':
      return `${base}/settings/ownership`;
    // FEAT-067 §5.3: Plan and usage (SCR-APP-046).
    case 'plan_usage':
    case 'plan_downgrade_scheduled':
    case 'plan_downgrade_applied':
      return `${base}/settings/plan`;
  }
}

export function settingsLink(appUrl: string): string {
  return `${appUrl.replace(/\/+$/, '')}${SETTINGS_PATH}`;
}

/** The alert's link: the injected `linkOf` first, else the kind's dashboard page. */
export function alertLink(linkOf: LinkOf | undefined, item: LinkItem, appUrl: string): string {
  return linkOf?.(item) ?? linkFor(item.kind, item.subject, appUrl, item.tenantId);
}
