import type { Email } from '../mailer.js';
import type { NotificationKind } from './kinds.js';
import { sgTimeOfDay } from './quiet.js';

/**
 * Alert and digest emails (LED-04; FEAT-052 §5.1). Only the event, the business and a link into
 * the signed-in dashboard: no visitor name, contact detail or message text (D12).
 */
export interface EmailContext {
  to: string;
  businessName: string;
  settingsLink: string;
}

export interface AlertItem {
  kind: NotificationKind;
  urgent: boolean;
  at: Date;
  link: string;
}

const SUBJECT: Record<NotificationKind, string> = {
  escalation: 'A customer wants to talk to a person',
  approval_pending: 'A reply is waiting for your approval',
  hot_lead: 'New hot lead',
  consent_withdrawn: 'A contact withdrew consent',
  channel_degraded: 'A channel stopped working',
  escalation_reminder: 'Reminder: a customer is still waiting for a person',
  approval_undeliverable: "An approved reply couldn't reach the customer",
  test: 'Test alert from KakiAgent',
  dsr_due_soon: 'A data request is due within 7 days',
  export_ready: 'Your data export is ready',
  export_failed: "Your data export didn't finish",
  ownership_transfer_requested: 'You are asked to become the Owner',
  ownership_transfer_answered: 'Your ownership transfer was answered',
  tenant_deletion_scheduled: 'Your business is scheduled for deletion',
  tenant_deletion_reminder: 'Your business will be deleted in 7 days',
  plan_usage: "You're close to a plan limit",
  plan_downgrade_scheduled: 'Your plan is changing in 7 days',
  plan_downgrade_applied: 'Your plan has changed',
};

const LINE: Record<NotificationKind, string> = {
  escalation: 'A customer asked to talk to a person.',
  approval_pending: 'A reply is waiting for your approval before it is sent.',
  hot_lead: 'A new hot lead came in.',
  consent_withdrawn:
    "A customer asked you to stop using their contact details. Don't contact them or use their details; they're left out of exports.",
  channel_degraded:
    'One of your channels stopped working, so customers there get no replies. Check it on the Channels page.',
  escalation_reminder: 'A customer who asked for a person is still waiting.',
  approval_undeliverable:
    'A decision was made after the chat closed, and the customer left no email or phone. Contact them another way if you can.',
  test: 'This is a test alert. Your alert emails are working.',
  dsr_due_soon:
    'A personal data request (PDPA) is due within 7 days. Answer it before its due date on the Data requests page.',
  export_ready:
    'The export of all your business data is ready. Download it from the Export all data page within 24 hours.',
  export_failed: "We couldn't build your data export. Try again from the Export all data page.",
  ownership_transfer_requested:
    'The Owner asked you to take over ownership of this business. Accept or decline within 7 days.',
  ownership_transfer_answered:
    'The Admin you asked to take over ownership answered. See the Team page for your role now.',
  tenant_deletion_scheduled:
    'The Owner scheduled this business for deletion. Its AI and channels are off. All its data is deleted after 30 days unless the Owner restores it.',
  tenant_deletion_reminder:
    'This business and all its data will be deleted in 7 days. To keep it, restore it from the Ownership and deletion page. Download an export first if you need one.',
  plan_usage:
    "Your business has used 80% or more of a plan limit. See how much you've used on the Plan and usage page.",
  plan_downgrade_scheduled:
    'Your plan is changing to one with lower limits in 7 days. Choose what to keep on the Plan and usage page; nothing is deleted.',
  plan_downgrade_applied:
    'Your new plan is in effect. Sources and channels over its limits are paused, not deleted. See the Plan and usage page.',
};

const escapeHtml = (s: string) =>
  s.replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!,
  );

const footerText = (ctx: EmailContext) =>
  `You get this because of your notification settings for ${ctx.businessName}: ${ctx.settingsLink}`;

const footerHtml = (ctx: EmailContext) =>
  `<p><small>You get this because of your ` +
  `<a href="${escapeHtml(ctx.settingsLink)}">notification settings</a> for ${escapeHtml(ctx.businessName)}.</small></p>`;

/** `approval_pending` carries a signed single-use link (FEAT-056 §5.2), so it says so. */
export const APPROVAL_LINK_NOTE = "This link works once, for 24 hours. You'll be asked to sign in.";
const buttonText = (kind: NotificationKind) =>
  kind === 'approval_pending' ? 'Review and approve' : 'Open in KakiAgent';

const button = (item: AlertItem) =>
  `<p><a href="${escapeHtml(item.link)}"><strong>${buttonText(item.kind)}</strong></a></p>` +
  (item.kind === 'approval_pending'
    ? `<p><small>${escapeHtml(APPROVAL_LINK_NOTE)}</small></p>`
    : '');

export function alertSubject(kind: NotificationKind, urgent: boolean, businessName: string) {
  return `${urgent ? 'Urgent: ' : ''}[${businessName}] ${SUBJECT[kind]}`;
}

export function alertEmail(item: AlertItem, ctx: EmailContext): Email {
  const line = LINE[item.kind];
  return {
    to: ctx.to,
    subject: alertSubject(item.kind, item.urgent, ctx.businessName),
    text:
      `${line}\n\n${buttonText(item.kind)}: ${item.link}\n` +
      (item.kind === 'approval_pending' ? `${APPROVAL_LINK_NOTE}\n` : '') +
      `\n${footerText(ctx)}\n`,
    html: `<p>${escapeHtml(line)}</p>${button(item)}${footerHtml(ctx)}`,
  };
}

/** One email for everything held during quiet hours, oldest first (AC-4). */
export function digestEmail(items: AlertItem[], ctx: EmailContext): Email {
  const sorted = [...items].sort((a, b) => a.at.getTime() - b.at.getTime());
  const n = sorted.length;
  const intro = `${n} ${n === 1 ? 'alert' : 'alerts'} came in while your quiet hours were on.`;
  const label = (i: AlertItem) =>
    `${sgTimeOfDay(i.at)}: ${i.urgent ? 'Urgent: ' : ''}${LINE[i.kind]}`;
  const note = sorted.some((i) => i.kind === 'approval_pending');
  return {
    to: ctx.to,
    subject: `[${ctx.businessName}] ${n} ${n === 1 ? 'alert' : 'alerts'} while your quiet hours were on`,
    text:
      `${intro}\n\n` +
      sorted.map((i) => `- ${label(i)} ${i.link}`).join('\n') +
      (note ? `\n\nApproval links: ${APPROVAL_LINK_NOTE}` : '') +
      `\n\n${footerText(ctx)}\n`,
    html:
      `<p>${escapeHtml(intro)}</p><ul>` +
      sorted
        .map((i) => `<li>${escapeHtml(label(i))} <a href="${escapeHtml(i.link)}">Open</a></li>`)
        .join('') +
      `</ul>` +
      (note ? `<p><small>Approval links: ${escapeHtml(APPROVAL_LINK_NOTE)}</small></p>` : '') +
      footerHtml(ctx),
  };
}

/** Telegram's limit for one message. */
export const TELEGRAM_TEXT_MAX = 4096;

/**
 * The Telegram alert (FEAT-037 §5.5): the email's plain text without the email furniture, so
 * still only the event, the business and a link (D12). Plain text, no parse mode.
 */
export function alertText(item: AlertItem, ctx: { businessName: string }): string {
  const text =
    `${item.urgent ? 'Urgent: ' : ''}${ctx.businessName}: ${LINE[item.kind]}\n` +
    `${buttonText(item.kind)}: ${item.link}` +
    (item.kind === 'approval_pending' ? `\n${APPROVAL_LINK_NOTE}` : '');
  return text.slice(0, TELEGRAM_TEXT_MAX);
}

/** One Telegram message for everything held during quiet hours, oldest first. */
export function digestText(items: AlertItem[], ctx: { businessName: string }): string {
  const sorted = [...items].sort((a, b) => a.at.getTime() - b.at.getTime());
  const n = sorted.length;
  const head = `${ctx.businessName}: ${n} ${n === 1 ? 'alert' : 'alerts'} came in while your quiet hours were on.`;
  const lines = sorted.map(
    (i) => `- ${sgTimeOfDay(i.at)}: ${i.urgent ? 'Urgent: ' : ''}${LINE[i.kind]} ${i.link}`,
  );
  const note = sorted.some((i) => i.kind === 'approval_pending')
    ? `\n\nApproval links: ${APPROVAL_LINK_NOTE}`
    : '';
  let out = head;
  for (const [k, line] of lines.entries()) {
    const more = `\n...and ${lines.length - k} more in KakiAgent.`;
    if (out.length + 1 + line.length + note.length + more.length > TELEGRAM_TEXT_MAX) {
      out += more;
      return out + note;
    }
    out += `\n${line}`;
  }
  return out + note;
}
