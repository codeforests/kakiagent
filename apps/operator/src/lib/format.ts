import type { OpsTenantRow, PlanTier, SuspendReason } from '@kaki/contracts';

/** Display rules for the operator console (ui-design SCR-OPS-002, -003, -008). SGT throughout. */

const SGT = { timeZone: 'Asia/Singapore' } as const;
const DAY_MS = 86_400_000;

const parts = (f: Intl.DateTimeFormat, iso: string | Date) =>
  Object.fromEntries(
    f.formatToParts(typeof iso === 'string' ? new Date(iso) : iso).map((x) => [x.type, x.value]),
  );

const CLOCK = new Intl.DateTimeFormat('en-SG', {
  ...SGT,
  hour: 'numeric',
  minute: '2-digit',
  hour12: true,
});
const DATE = new Intl.DateTimeFormat('en-SG', {
  ...SGT,
  day: 'numeric',
  month: 'short',
  year: 'numeric',
});
const SECONDS = new Intl.DateTimeFormat('en-SG', {
  ...SGT,
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});

/** "2:05 pm". */
export function clockTime(iso: string) {
  const p = parts(CLOCK, iso);
  return `${p.hour}:${p.minute} ${String(p.dayPeriod).toLowerCase()}`;
}

/** "12 Nov 2026". */
export function dayDate(iso: string) {
  const p = parts(DATE, iso);
  return `${p.day} ${p.month} ${p.year}`;
}

/** "3 Dec". */
export function shortDate(iso: string) {
  const p = parts(DATE, iso);
  return `${p.day} ${p.month}`;
}

/** "3 Dec 2026, 2:05 pm". */
export const dateTime = (iso: string) => `${dayDate(iso)}, ${clockTime(iso)}`;

/** SCR-OPS-003's alert for a tenant scheduled for deletion (FEAT-010 ui-design). */
export function deletionText(d: { requestedAt: string; deleteAfter: string }) {
  return `The Owner asked on ${dayDate(d.requestedAt)}; data is permanently deleted on ${dayDate(d.deleteAfter)}. Only the Owner can restore it.`;
}

/** "3 Dec 2026, 14:05:12" (the audit table). */
export function dateTimeSeconds(iso: string) {
  const p = parts(SECONDS, iso);
  return `${dayDate(iso)}, ${p.hour}:${p.minute}:${p.second}`;
}

/** The SGT calendar year of a moment. */
const sgYear = (d: Date | string) => parts(DATE, d).year;

/** "Just now", "12 min ago", "2 h ago", "3 Dec", "3 Dec 2025". */
export function relativeTime(iso: string, now: Date = new Date()) {
  const ms = now.getTime() - new Date(iso).getTime();
  if (ms < 60_000) return 'Just now';
  if (ms < 3_600_000) return `${Math.floor(ms / 60_000)} min ago`;
  if (ms < DAY_MS) return `${Math.floor(ms / 3_600_000)} h ago`;
  return sgYear(iso) === sgYear(now) ? shortDate(iso) : dayDate(iso);
}

const COUNT = new Intl.NumberFormat('en-SG');
/** "1,240". */
export const count = (n: number) => COUNT.format(n);

const USD = new Intl.NumberFormat('en-SG', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
/** "US$4.12" (model list prices in US dollars). */
export const spendText = (usd: number) => `US$${USD.format(usd)}`;

export const PLAN_NAMES: Record<PlanTier, string> = {
  starter: 'Starter',
  growth: 'Growth',
  pro: 'Pro',
};

/** A plan code from an audit entry or event ("growth" → "Growth"); unknown codes as they are. */
export const planName = (plan: string) => PLAN_NAMES[plan as PlanTier] ?? plan;

export type ChipTone = 'neutral' | 'info' | 'warning' | 'success' | 'danger';

/** The plan chip and its caption: "Starter"; "Growth trial" + "{n} days left"; "Trial ended" + "on Growth". */
export function planLabel(
  row: Pick<OpsTenantRow, 'plan' | 'planState' | 'trialEndsAt'>,
  now: Date = new Date(),
): { text: string; tone: ChipTone; caption: string | null } {
  const name = PLAN_NAMES[row.plan];
  if (row.planState === 'trial') {
    const left = row.trialEndsAt
      ? Math.max(0, Math.ceil((new Date(row.trialEndsAt).getTime() - now.getTime()) / DAY_MS))
      : null;
    return {
      text: `${name} trial`,
      tone: 'info',
      caption: left === null ? null : `${left} ${left === 1 ? 'day' : 'days'} left`,
    };
  }
  if (row.planState === 'trial_ended')
    return { text: 'Trial ended', tone: 'warning', caption: `on ${name}` };
  return { text: name, tone: 'neutral', caption: null };
}

export type FairUseLevel = 'ok' | 'warning' | 'over';

/** The meter's level: 80 % and up warns, above 100 % is over fair use. */
export function fairUseLevel(used: number, fairUse: number): FairUseLevel {
  if (used > fairUse) return 'over';
  if (used * 5 >= fairUse * 4) return 'warning';
  return 'ok';
}

/** "3 live · 1 problem", "None connected". */
export function channelsText(c: { live: number; offline: number; degraded: number }) {
  const out: string[] = [];
  if (c.live) out.push(`${c.live} live`);
  if (c.degraded) out.push(`${c.degraded} ${c.degraded === 1 ? 'problem' : 'problems'}`);
  if (c.offline) out.push(`${c.offline} offline`);
  return out.length ? out.join(' · ') : 'None connected';
}

export const REASON_TEXT: Record<SuspendReason, string> = {
  aup_breach: 'Acceptable Use Policy breach',
  security: 'Security concern',
  abuse_spend: 'Abusive spend',
  owner_request: 'The business asked',
  other: 'Other',
};

export const reasonText = (reason: string) => REASON_TEXT[reason as SuspendReason] ?? reason;

const CHANNEL_NAMES: Record<string, string> = {
  web: 'Web widget',
  widget: 'Web widget',
  email: 'Email',
  telegram: 'Telegram',
  whatsapp: 'WhatsApp',
  messenger: 'Messenger',
  instagram: 'Instagram',
};

export const channelName = (kind: string) => CHANNEL_NAMES[kind] ?? kind;

/** "auth_revoked" → "auth revoked". */
export const codeText = (code: string) => code.replace(/_/g, ' ');
