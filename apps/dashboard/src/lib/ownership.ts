import {
  namesMatch,
  type ChannelKind,
  type ExportOverview,
  type OwnershipTransfer,
} from '@kaki/contracts';
import { useQuery } from '@tanstack/react-query';
import { api, ApiError } from './api.ts';
import { statusOf } from './export.ts';
import { timeText } from './support-access.ts';

/**
 * Ownership and deletion (SCR-APP-053, SCR-APP-060; AUTH-06, AUTH-07; FEAT-010 ui-design): the
 * queries, the transfer and deletion texts and the error texts. Times are SGT ("4:30 pm, 3 Dec"),
 * dates "3 Jan 2027".
 */

export const OWNERSHIP_KEY = ['ownership'] as const;
export const INCOMING_KEY = ['ownership-incoming'] as const;
export const DELETION_KEY = ['tenant-deletion'] as const;

export function useOwnership(enabled: boolean) {
  return useQuery({
    queryKey: OWNERSHIP_KEY,
    queryFn: api.ownership,
    enabled,
    retry: (n, err) => !(err instanceof ApiError) && n < 1,
  });
}

export { namesMatch, timeText };

const DATE = new Intl.DateTimeFormat('en-SG', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  timeZone: 'Asia/Singapore',
});

/** "3 Jan 2027" (SGT). */
export function dateText(iso: string): string {
  const p = Object.fromEntries(DATE.formatToParts(new Date(iso)).map((x) => [x.type, x.value]));
  return `${p.day} ${p.month} ${p.year}`;
}

/** The SGT calendar day of an instant, as a day count since the epoch. */
function sgtDay(ms: number): number {
  return Math.floor((ms + 8 * 3_600_000) / 86_400_000);
}

/** "3 Jan 2027 — in 12 days", "… — tomorrow", "… — today" (SGT calendar days). */
export function deleteOnText(deleteAfter: string, now: Date): string {
  const days = sgtDay(new Date(deleteAfter).getTime()) - sgtDay(now.getTime());
  const when = days <= 0 ? 'today' : days === 1 ? 'tomorrow' : `in ${days} days`;
  return `${dateText(deleteAfter)} — ${when}`;
}

type Person = { name: string | null; email?: string };

/** A person's name, else their email, else "a former member". */
export const personName = (p: Person | null | undefined) =>
  p?.name || p?.email || 'a former member';

/** The transfer dialog's radio label: "{name} — {email}", or the email alone. */
export const adminLabel = (a: { name: string | null; email: string }) =>
  a.name ? `${a.name} — ${a.email}` : a.email;

/** A pending transfer whose end has passed while the page was open reads as ended. */
export const isPending = (t: Pick<OwnershipTransfer, 'state' | 'expiresAt'>, now: Date) =>
  t.state === 'pending' && new Date(t.expiresAt).getTime() > now.getTime();

/** The "last answer" alert for a transfer that ended (accepted shows nothing: you'd not be Owner). */
export function lastAnswerText(t: OwnershipTransfer, now: Date): string | null {
  const name = personName(t.to);
  const at = dateText(t.answeredAt ?? t.expiresAt);
  if (t.state === 'declined') return `${name} declined on ${at}.`;
  if (t.state === 'cancelled') return `Cancelled on ${at}.`;
  if (t.state === 'expired' || (t.state === 'pending' && !isPending(t, now)))
    return `The request to ${name} ended without an answer on ${dateText(t.expiresAt)}.`;
  return null;
}

/** The transfer dialog's error texts (409 `transfer_pending`, 400 `not_admin`). */
export function transferErrorText(err: unknown, name: string): string {
  if (err instanceof ApiError) {
    if (err.code === 'transfer_pending') return 'A request is already waiting.';
    if (err.code === 'not_admin') return `${name} is no longer an Admin.`;
    if (err.code === 'tenant_deleting') return 'The business is scheduled for deletion.';
  }
  return "We couldn't send the request. Check your connection and try again.";
}

/** Step 1 of the delete flow: the newest export's state. */
export function exportStateText(data: ExportOverview | undefined, now: Date): string {
  const latest = data?.latest;
  if (!latest) return 'No export yet';
  const status = statusOf(latest, now);
  if (status === 'queued' || status === 'running') return 'Export in progress';
  if (status === 'ready' && latest.expiresAt)
    return `Export ready until ${timeText(latest.expiresAt)}`;
  return 'No export yet';
}

/** The consequence list of step 2. */
export function deleteConsequences(deleteAfter: string): string[] {
  return [
    'The AI stops replying on all channels.',
    'Channels are disconnected; Telegram and your email domain must be connected again if you restore.',
    'Your team loses access to the dashboard.',
    `On ${dateText(deleteAfter)}, everything is permanently deleted. This can't be undone.`,
  ];
}

export const NAME_MISMATCH = 'Type the business name exactly as shown.';

/** The delete dialog's server error, as a field error or an alert. */
export function deleteErrorText(err: unknown): { field?: string; alert?: string } {
  if (err instanceof ApiError) {
    if (err.code === 'name_mismatch') return { field: NAME_MISMATCH };
    if (err.code === 'already_scheduled')
      return { alert: 'The business is already scheduled for deletion.' };
    if (err.code === 'tenant_suspended')
      return { alert: "A suspended business can't be deleted here. Contact KakiAgent support." };
  }
  return { alert: "We couldn't schedule the deletion. Check your connection and try again." };
}

const CHANNEL_NAME: Record<ChannelKind, string> = {
  widget: 'Website chat',
  email: 'Email',
  telegram: 'Telegram',
  messenger: 'Messenger',
  instagram: 'Instagram',
  whatsapp: 'WhatsApp',
};

/** The Channels alert after a restore (`channelsToReconnect`). */
export function reconnectText(kinds: readonly ChannelKind[]): string {
  if (!kinds.length) return 'Turn your channels back on.';
  return `Reconnect your channels: ${kinds.map((k) => CHANNEL_NAME[k]).join(', ')}.`;
}

/** The accept page's lead phrase for an answer the server refused. */
export function incomingErrorText(err: unknown, business: string): string | null {
  if (!(err instanceof ApiError)) return null;
  switch (err.code) {
    case 'transfer_expired':
      return 'This request has expired.';
    case 'not_pending':
      return 'The request was cancelled.';
    case 'not_admin':
      return `You're no longer an Admin of ${business}.`;
    case 'owner_changed':
      return 'The business has a different Owner now.';
    case 'tenant_deleting':
      return 'The business is scheduled for deletion.';
    case 'not_found':
      return 'The request was cancelled.';
    default:
      return null;
  }
}
