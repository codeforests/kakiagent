import {
  SUPPORT_NOTE_MAX,
  type Me,
  type SupportArea,
  type SupportGrant,
  type SupportGrantSession,
  type SupportHours,
} from '@kaki/contracts';
import { useQuery } from '@tanstack/react-query';
import { api, ApiError } from './api.ts';

/**
 * Support access (SCR-APP-052, DSH-06; FEAT-063 ui-design): the area, time and session texts,
 * the grant form's rules and the view query. Times are SGT ("3:05 pm, 3 Dec").
 */

export const SUPPORT_KEY = ['support-access'] as const;

export function useSupportAccess(enabled: boolean) {
  return useQuery({ queryKey: SUPPORT_KEY, queryFn: api.supportAccess, enabled });
}

export const AREA_CHOICES: { area: SupportArea; label: string }[] = [
  { area: 'conversations', label: 'Conversations — your inbox and message history' },
  { area: 'knowledge', label: 'Knowledge — your facts and sources' },
];

export const HOUR_CHOICES: { hours: SupportHours; label: string }[] = [
  { hours: 1, label: '1 hour' },
  { hours: 4, label: '4 hours' },
  { hours: 24, label: '24 hours' },
];

/** "conversations", "knowledge" or "conversations and knowledge" (always in that order). */
export function areasText(areas: readonly SupportArea[]): string {
  const has = (a: SupportArea) => areas.includes(a);
  if (has('conversations') && has('knowledge')) return 'conversations and knowledge';
  return has('knowledge') ? 'knowledge' : 'conversations';
}

/** "Conversations", "Knowledge" for lists. */
export const areaLabel = (a: SupportArea) =>
  a === 'conversations' ? 'Conversations' : 'Knowledge';

const PART = new Intl.DateTimeFormat('en-SG', {
  day: 'numeric',
  month: 'short',
  hour: 'numeric',
  minute: '2-digit',
  hour12: true,
  timeZone: 'Asia/Singapore',
});

function parts(iso: string) {
  return Object.fromEntries(PART.formatToParts(new Date(iso)).map((x) => [x.type, x.value]));
}

/** "3:05 pm, 3 Dec" (SGT). */
export function timeText(iso: string): string {
  const p = parts(iso);
  return `${p.hour}:${p.minute} ${String(p.dayPeriod).toLowerCase()}, ${p.day} ${p.month}`;
}

/** "3:05 pm" (SGT), for the end of a session on the same line as its start. */
export function clockText(iso: string): string {
  const p = parts(iso);
  return `${p.hour}:${p.minute} ${String(p.dayPeriod).toLowerCase()}`;
}

/** "in 3 h 20 min", "in 20 min", "in less than a minute" or "now" once passed. */
export function remainingText(expiresAt: string, now: Date): string {
  const ms = new Date(expiresAt).getTime() - now.getTime();
  if (ms <= 0) return 'now';
  const min = Math.floor(ms / 60_000);
  if (min < 1) return 'in less than a minute';
  const h = Math.floor(min / 60);
  const m = min % 60;
  if (!h) return `in ${m} min`;
  return m ? `in ${h} h ${m} min` : `in ${h} h`;
}

/** A live grant whose end has passed while the page was open reads as ended. */
export const isLive = (g: Pick<SupportGrant, 'state' | 'expiresAt'>, now: Date) =>
  g.state === 'active' && new Date(g.expiresAt).getTime() > now.getTime();

export const openSession = (g: Pick<SupportGrant, 'sessions'>) =>
  g.sessions.find((s) => s.endedAt === null) ?? null;

/** The "Used by" value on the current grant. */
export function usedByText(g: Pick<SupportGrant, 'sessions'>): string {
  const open = openSession(g);
  if (open) return `${open.operatorName}, since ${timeText(open.startedAt)}`;
  const last = g.sessions[0];
  return last ? sessionText(last) : 'Not used yet';
}

/** "Sam Tan, 3:05 pm, 3 Dec – 3:40 pm" (or "– now" while open). */
export function sessionText(s: SupportGrantSession): string {
  const end = s.endedAt ? clockText(s.endedAt) : 'now';
  return `${s.operatorName}, ${timeText(s.startedAt)} – ${end}`;
}

/** The history's Ended chip text. */
export function endedText(g: Pick<SupportGrant, 'state' | 'revokedBy'>): string {
  if (g.state === 'revoked') return `Revoked by ${g.revokedBy?.name ?? 'a former member'}`;
  return 'Expired';
}

/** When it ended: the revoke time, else the expiry. */
export const endedAt = (g: Pick<SupportGrant, 'revokedAt' | 'expiresAt'>) =>
  g.revokedAt ?? g.expiresAt;

/** "{time} by {name}" for Granted. */
export const grantedText = (g: Pick<SupportGrant, 'grantedAt' | 'grantedBy'>) =>
  `${timeText(g.grantedAt)} by ${g.grantedBy?.name ?? 'a former member'}`;

export const AREAS_ERROR = 'Choose at least one.';

/** The grant form's errors (only `areas` can be wrong; the note is capped by `maxLength`). */
export function grantErrors(draft: { areas: readonly SupportArea[]; note: string }) {
  return {
    areas: draft.areas.length ? undefined : AREAS_ERROR,
    note:
      draft.note.trim().length > SUPPORT_NOTE_MAX
        ? `Keep it to ${SUPPORT_NOTE_MAX} characters.`
        : undefined,
  };
}

export const noteCount = (note: string) => `${note.length}/${SUPPORT_NOTE_MAX}`;

/** The body sent to the API: areas in their fixed order, an empty note left out. */
export function grantBody(draft: {
  areas: readonly SupportArea[];
  hours: SupportHours;
  note: string;
}) {
  const note = draft.note.trim();
  return {
    hours: draft.hours,
    areas: AREA_CHOICES.map((c) => c.area).filter((a) => draft.areas.includes(a)),
    ...(note ? { note } : {}),
  };
}

export const isCode = (err: unknown, code: string) => err instanceof ApiError && err.code === code;

/** The page-wide banner sentence, or null when no grant is live (every member). */
export function bannerText(access: Me['supportAccess'] | undefined): string | null {
  if (!access) return null;
  const base = `KakiAgent support can see your ${areasText(access.areas)} (read-only) until ${timeText(access.expiresAt)}.`;
  return access.inUse ? `${base} Viewing now.` : base;
}
