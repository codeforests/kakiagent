import type { HomeView, KpiRate, NeedsYouItem } from '@kaki/contracts';
import { useQuery } from '@tanstack/react-query';
import { api } from './api.ts';
import { durationText, headingOf } from './approvals.ts';
import { CHANNEL_LABEL, visitorLabel } from './inbox.ts';

/**
 * Home (SCR-APP-013; DSH-01; FEAT-065 ui-design): the query and the pure display rules. The API
 * returns raw counts (D8); deltas, rates and row texts are worked out here.
 */

export const HOME_KEY = ['home'] as const;

/** `GET /home`, refetched every 60 s and on focus (AC-9: at most 5 minutes old). */
export function useHome() {
  return useQuery({
    queryKey: HOME_KEY,
    queryFn: api.home,
    refetchInterval: 60_000,
    refetchOnWindowFocus: true,
  });
}

export type Tone = 'success' | 'danger' | 'neutral';
export interface Delta {
  /** Visible text after the arrow, e.g. "12% on the 7 days before". */
  text: string;
  tone: Tone;
  arrow: 'up' | 'down' | null;
}

const BEFORE = 'on the 7 days before';
const SAME: Delta = { text: 'Same as the 7 days before', tone: 'neutral', arrow: null };

function toneOf(arrow: 'up' | 'down', goodWhen: 'up' | 'down'): Tone {
  return arrow === goodWhen ? 'success' : 'danger';
}

/**
 * design.md `kpi-tile`: a percentage when the previous window had 10 or more, otherwise the
 * absolute difference; within 2 % (or no change) it is "Same as the 7 days before".
 */
export function deltaOf(current: number, previous: number, goodWhen: 'up' | 'down'): Delta {
  const diff = current - previous;
  if (diff === 0) return SAME;
  const arrow = diff > 0 ? 'up' : 'down';
  if (previous >= 10) {
    const pct = Math.round((Math.abs(diff) / previous) * 100);
    if (pct <= 2) return SAME;
    return { text: `${pct}% ${BEFORE}`, tone: toneOf(arrow, goodWhen), arrow };
  }
  return { text: `${Math.abs(diff)} ${BEFORE}`, tone: toneOf(arrow, goodWhen), arrow };
}

/** AI resolution as a whole percent; null when nothing closed (the tile shows "—"). */
export function rateOf(r: Pick<KpiRate, 'resolved' | 'closed'>): number | null {
  return r.closed === 0 ? null : Math.round((r.resolved / r.closed) * 100);
}

/** The change in percentage points; null when either window closed nothing. */
export function rateDelta(r: KpiRate): Delta | null {
  const now = rateOf(r);
  const before = rateOf({ resolved: r.previousResolved, closed: r.previousClosed });
  if (now === null || before === null) return null;
  const diff = now - before;
  if (diff === 0) return SAME;
  const arrow = diff > 0 ? 'up' : 'down';
  const n = Math.abs(diff);
  return { text: `${n} ${n === 1 ? 'pt' : 'pts'} ${BEFORE}`, tone: toneOf(arrow, 'up'), arrow };
}

/** Where each tile goes (AC-10). */
export const kpiLinks = {
  conversations: '/inbox',
  aiResolution: '/inbox?view=closed',
  escalations: '/inbox?view=escalated',
  leads: '/leads',
  pendingApprovals: '/approvals',
} as const;

/** "25 min", "3 h", "2 days" since an ISO time. */
export function ageText(since: string, now: Date): string {
  const min = Math.max(1, Math.floor((now.getTime() - new Date(since).getTime()) / 60_000));
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h} h`;
  const d = Math.floor(h / 24);
  return `${d} ${d === 1 ? 'day' : 'days'}`;
}

export interface RowChip {
  text: string;
  tone: 'danger' | 'neutral' | 'info';
}
export interface NeedsYouRow {
  key: string;
  href: string;
  primary: string;
  meta: string;
  metaDanger: boolean;
  chips: RowChip[];
}

/** One "Needs you" row (ui-design §Needs you). */
export function needsYouText(item: NeedsYouItem, now: Date): NeedsYouRow {
  if (item.kind === 'escalation') {
    const chips: RowChip[] = [];
    if (item.urgent) chips.push({ text: 'Urgent', tone: 'danger' });
    if (item.afterHours) chips.push({ text: 'After hours', tone: 'neutral' });
    if (item.mine) chips.push({ text: 'Assigned to you', tone: 'info' });
    return {
      key: `e-${item.conversationId}`,
      href: `/inbox/${item.conversationId}`,
      primary: `${visitorLabel(item.channel, item.contactName)} is waiting for a person`,
      meta: `${CHANNEL_LABEL[item.channel]} · ${ageText(item.since, now)}`,
      metaDanger: false,
      chips,
    };
  }
  const left = Math.ceil((new Date(item.slaDueAt).getTime() - now.getTime()) / 60_000);
  return {
    key: `a-${item.approvalId}`,
    href: `/approvals/${item.approvalId}`,
    primary: `${headingOf({ kind: item.approvalKind, contactName: item.contactName })} needs approval`,
    meta: left <= 0 ? `Overdue by ${durationText(-left)}` : `Due in ${durationText(left)}`,
    metaDanger: left <= 0,
    chips: item.urgent ? [{ text: 'Urgent', tone: 'danger' }] : [],
  };
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** Review count rows under the items (Owner/Admin, only counts above 0). */
export function reviewRows(kb: HomeView['kbHealth']): { href: string; text: string }[] {
  if (!kb) return [];
  const rows: { href: string; text: string }[] = [];
  if (kb.needsReview > 0)
    rows.push({
      href: '/review',
      text: plural(kb.needsReview, 'fact needs', 'facts need') + ' review',
    });
  if (kb.conflicts > 0)
    rows.push({
      href: '/review/conflicts',
      text: `${plural(kb.conflicts, 'conflict', 'conflicts')} to resolve`,
    });
  if (kb.openCorrections > 0)
    rows.push({
      href: '/review/corrections',
      text: `${plural(kb.openCorrections, 'correction', 'corrections')} to look at`,
    });
  return rows;
}

const clock = new Intl.DateTimeFormat('en-GB', {
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
  timeZone: 'Asia/Singapore',
});
/** "Updated 14:05" (SGT, 24 h). */
export const updatedText = (iso: string) => `Updated ${clock.format(new Date(iso))}`;
