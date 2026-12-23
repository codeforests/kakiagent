/**
 * Insights figures for a chosen date range (DSH-02; FEAT-066 §5.1, §5.2). Computed live per
 * request (D1) inside the caller's `withTenant` transaction: RLS applies, and every query also
 * filters `tenant_id` explicitly (ADR-005). Facts and gap items come back as ids; the API layer
 * adds their labels, so analytics never imports kb or inbox.
 */
import { sql, type Tx } from '@kaki/db';
import { ConversationChannel, type AnalyticsQuery, type AnalyticsView } from '@kaki/contracts';
import { approvalStats } from './approval-stats.js';

const DAY_MS = 86_400_000;
const SGT_OFFSET_MS = 8 * 3_600_000;
/** Longest range (§3). */
export const MAX_RANGE_DAYS = 366;
/** Daily buckets up to this many days, Monday weeks beyond (D4). */
export const DAILY_BUCKET_MAX_DAYS = 92;
const TOP = 10;

/** 400 `invalid_range`: a bad date, `from > to`, `to` after today (SGT), or more than 366 days. */
export class InvalidRange extends Error {
  readonly code = 'invalid_range';
  constructor(message: string) {
    super(message);
    this.name = 'InvalidRange';
  }
}

export interface InsightsRange {
  from: string;
  to: string;
  days: number;
  bucket: 'day' | 'week';
  /** `from` 00:00 SGT. */
  start: Date;
  /** min(`to` + 1 day 00:00 SGT, now): rows are counted in `[start, end)`. */
  end: Date;
  /** Bucket start dates, oldest first. */
  buckets: string[];
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
/** Midnight UTC of a plain date, for calendar arithmetic only. */
function utcDay(v: string): number {
  if (!DATE_RE.test(v)) throw new InvalidRange(`Not a date: ${v}`);
  const ms = Date.parse(`${v}T00:00:00Z`);
  if (Number.isNaN(ms) || new Date(ms).toISOString().slice(0, 10) !== v) {
    throw new InvalidRange(`Not a calendar date: ${v}`);
  }
  return ms;
}
const plain = (utcMs: number) => new Date(utcMs).toISOString().slice(0, 10);
/** Today's date in Singapore. */
export const sgtToday = (now: Date) => plain(now.getTime() + SGT_OFFSET_MS);

/** The range's instants and buckets, or `InvalidRange` (AC-1). Pure. */
export function rangeOf(query: AnalyticsQuery, now: Date): InsightsRange {
  const fromMs = utcDay(query.from);
  const toMs = utcDay(query.to);
  if (fromMs > toMs) throw new InvalidRange('from is after to');
  if (query.to > sgtToday(now)) throw new InvalidRange('to is after today');
  const days = Math.round((toMs - fromMs) / DAY_MS) + 1;
  if (days > MAX_RANGE_DAYS) throw new InvalidRange(`More than ${MAX_RANGE_DAYS} days`);
  const start = new Date(fromMs - SGT_OFFSET_MS);
  const end = new Date(Math.min(toMs + DAY_MS - SGT_OFFSET_MS, now.getTime()));
  const bucket = days > DAILY_BUCKET_MAX_DAYS ? 'week' : 'day';
  const buckets: string[] = [];
  if (bucket === 'day') {
    for (let d = fromMs; d <= toMs; d += DAY_MS) buckets.push(plain(d));
  } else {
    const weekday = (new Date(fromMs).getUTCDay() + 6) % 7; // Monday = 0
    for (let d = fromMs - weekday * DAY_MS; d <= toMs; d += 7 * DAY_MS) buckets.push(plain(d));
  }
  return { from: query.from, to: query.to, days, bucket, start, end, buckets };
}

export interface InsightsInput {
  tenantId: string;
  userId: string;
  /** Agents get their own stats (D3). */
  role: 'owner' | 'admin' | 'agent';
  canApprove: boolean;
  /** Unanswered topics need `kb.manage` (they show visitor questions, as Coverage does). */
  kbManage: boolean;
  range: InsightsRange;
  now: Date;
}

/** `AnalyticsView` before the API adds labels. */
export type InsightsMetrics = Omit<AnalyticsView, 'topQuestions' | 'unanswered' | 'approvals'> & {
  topQuestions: { factId: string; answers: number }[] | null;
  unanswered:
    | (Omit<NonNullable<AnalyticsView['unanswered']>, 'topics'> & {
        topics: { correctionId: string; asks: number; open: boolean }[];
      })
    | null;
  approvals: AnalyticsView['approvals'];
};

const num = (v: unknown) => Number(v ?? 0);
const secs = (v: unknown) => (v === null || v === undefined ? null : Math.round(Number(v)));

/** Every figure of `GET /api/v1/analytics` except labels. */
export async function insightsMetrics(tx: Tx, input: InsightsInput): Promise<InsightsMetrics> {
  const { tenantId: t, userId: me, range: r } = input;
  const business = input.role !== 'agent';
  const start = r.start.toISOString();
  const end = r.end.toISOString();
  const unit = r.bucket;
  const inRange = (col: ReturnType<typeof sql.raw>) =>
    sql`${col} >= ${start}::timestamptz and ${col} < ${end}::timestamptz`;
  const bucketOf = (col: ReturnType<typeof sql.raw>) =>
    sql`to_char(date_trunc(${sql.raw(`'${unit}'`)}, ${col} at time zone 'Asia/Singapore'), 'YYYY-MM-DD')`;

  // Trend: conversations by channel and bucket; an Agent's are those they replied in (D3).
  const trendRows = business
    ? await tx.execute<{ channel: string; bucket: string; n: number }>(
        sql`select channel, ${bucketOf(sql.raw('created_at'))} as bucket, count(*)::int as n
              from conversations
             where tenant_id = ${t} and ${inRange(sql.raw('created_at'))}
             group by 1, 2`,
      )
    : await tx.execute<{ channel: string; bucket: string; n: number }>(
        sql`with mine as (
              select conversation_id, min(created_at) as first
                from messages
               where tenant_id = ${t} and author = 'staff' and author_user_id = ${me}
                 and ${inRange(sql.raw('created_at'))}
               group by conversation_id)
            select c.channel, ${bucketOf(sql.raw('m.first'))} as bucket, count(*)::int as n
              from mine m join conversations c on c.tenant_id = ${t} and c.id = m.conversation_id
             group by 1, 2`,
      );
  const index = new Map(r.buckets.map((b, i) => [b, i]));
  const channels = ConversationChannel.options.map((channel) => {
    const counts = r.buckets.map(() => 0);
    for (const row of trendRows.rows) {
      const i = index.get(row.bucket);
      if (row.channel === channel && i !== undefined) counts[i]! += num(row.n);
    }
    return { channel, total: counts.reduce((a, b) => a + b, 0), counts };
  });
  const trend = {
    buckets: r.buckets,
    channels,
    total: channels.reduce((a, c) => a + c.total, 0),
  };

  // Top questions: facts the AI answered with, one count per reply (D5).
  let topQuestions: InsightsMetrics['topQuestions'] = null;
  if (business) {
    const res = await tx.execute<{ fact_id: string; n: number }>(
      sql`select f.fact_id, count(distinct m.id)::int as n
            from messages m cross join lateral unnest(m.fact_ids) as f(fact_id)
           where m.tenant_id = ${t} and m.author = 'agent' and 'answer' = any(m.task_kinds)
             and ${inRange(sql.raw('m.created_at'))}
           group by f.fact_id
           order by n desc, f.fact_id
           limit ${TOP}`,
    );
    topQuestions = res.rows.map((row) => ({ factId: row.fact_id, answers: num(row.n) }));
  }

  // Unanswered topics: coverage-gap asks in the range, by gap item (D6).
  let unanswered: InsightsMetrics['unanswered'] = null;
  if (business && input.kbManage) {
    const totals = await tx.execute<Record<string, number>>(
      sql`select count(*)::int as asks,
                 count(*) filter (where gap_correction_id is null)::int as ungrouped,
                 count(*) filter (where gap_reason = 'unavailable')::int as unavailable,
                 count(*) filter (where gap_reason = 'unsure')::int as unsure,
                 count(*) filter (where gap_reason = 'escalated')::int as escalated
            from messages
           where tenant_id = ${t} and author = 'visitor' and gap_reason is not null
             and ${inRange(sql.raw('created_at'))}`,
    );
    const topics = await tx.execute<{ id: string; n: number; open: boolean }>(
      sql`select m.gap_correction_id as id, count(*)::int as n, bool_or(c.status = 'open') as open
            from messages m join corrections c on c.tenant_id = ${t} and c.id = m.gap_correction_id
           where m.tenant_id = ${t} and m.author = 'visitor' and m.gap_correction_id is not null
             and ${inRange(sql.raw('m.created_at'))}
           group by m.gap_correction_id
           order by n desc, max(m.created_at) desc
           limit ${TOP}`,
    );
    const row = totals.rows[0] ?? {};
    unanswered = {
      asks: num(row.asks),
      ungrouped: num(row.ungrouped),
      byReason: {
        unavailable: num(row.unavailable),
        unsure: num(row.unsure),
        escalated: num(row.escalated),
      },
      topics: topics.rows.map((x) => ({ correctionId: x.id, asks: num(x.n), open: !!x.open })),
    };
  }

  // Conversion: conversations started in the range with a live lead by `end` (D7).
  let conversion: InsightsMetrics['conversion'] = null;
  if (business) {
    const res = await tx.execute<{ channel: string; conversations: number; with_lead: number }>(
      sql`select c.channel, count(*)::int as conversations,
                 count(*) filter (where exists (
                   select 1 from leads l
                    where l.tenant_id = ${t} and l.conversation_id = c.id
                      and l.superseded_by is null and l.created_at < ${end}::timestamptz))::int as with_lead
            from conversations c
           where c.tenant_id = ${t} and ${inRange(sql.raw('c.created_at'))}
           group by c.channel`,
    );
    const byChannel = ConversationChannel.options.map((channel) => {
      const row = res.rows.find((x) => x.channel === channel);
      return {
        channel,
        conversations: num(row?.conversations),
        withLead: num(row?.with_lead),
      };
    });
    conversion = {
      conversations: byChannel.reduce((a, c) => a + c.conversations, 0),
      withLead: byChannel.reduce((a, c) => a + c.withLead, 0),
      byChannel,
    };
  }

  // AI reply time: reply − the visitor message it answers.
  let ai: InsightsMetrics['responseTimes']['ai'] = null;
  if (business) {
    const res = await tx.execute<{ n: number; med: number | null; p90: number | null }>(
      sql`with d as (
            select extract(epoch from (r.created_at - q.created_at)) as s
              from messages r join messages q on q.tenant_id = ${t} and q.id = r.in_reply_to
             where r.tenant_id = ${t} and r.author = 'agent' and r.in_reply_to is not null
               and ${inRange(sql.raw('r.created_at'))})
          select count(*)::int as n,
                 percentile_cont(0.5) within group (order by s) as med,
                 percentile_cont(0.9) within group (order by s) as p90
            from d`,
    );
    const row = res.rows[0];
    ai = { count: num(row?.n), medianSeconds: secs(row?.med), p90Seconds: secs(row?.p90) };
  }

  // Staff reply time: escalation → first staff message after it (own: assigned to me, by me).
  const ownEsc = business ? sql`` : sql`and e.assignee_user_id = ${me}`;
  const ownMsg = business ? sql`` : sql`and m.author_user_id = ${me}`;
  const staffRes = await tx.execute<{
    n: number;
    unanswered: number;
    med: number | null;
    p90: number | null;
  }>(
    sql`with d as (
          select (select extract(epoch from (min(m.created_at) - e.created_at))
                    from messages m
                   where m.tenant_id = ${t} and m.conversation_id = e.conversation_id
                     and m.author = 'staff' ${ownMsg}
                     and m.created_at >= e.created_at and m.created_at < ${end}::timestamptz) as s
            from escalations e
           where e.tenant_id = ${t} ${ownEsc} and ${inRange(sql.raw('e.created_at'))})
        select count(s)::int as n,
               count(*) filter (where s is null)::int as unanswered,
               percentile_cont(0.5) within group (order by s) as med,
               percentile_cont(0.9) within group (order by s) as p90
          from d`,
  );
  const sr = staffRes.rows[0];
  const staff = {
    count: num(sr?.n),
    medianSeconds: secs(sr?.med),
    p90Seconds: secs(sr?.p90),
    unanswered: num(sr?.unanswered),
  };

  // Visitor feedback: thumbs-down corrections (FEAT-031 adds thumbs up and ratings).
  let feedback: InsightsMetrics['feedback'] = null;
  if (business) {
    const res = await tx.execute<{ n: number; c: number }>(
      sql`select count(*)::int as n, count(distinct conversation_ref)::int as c
            from corrections
           where tenant_id = ${t} and source_type = 'thumbs_down'
             and ${inRange(sql.raw('created_at'))}`,
    );
    feedback = { thumbsDown: num(res.rows[0]?.n), conversations: num(res.rows[0]?.c) };
  }

  return {
    scope: business ? 'business' : 'own',
    generatedAt: input.now.toISOString(),
    range: { from: r.from, to: r.to, days: r.days, bucket: r.bucket },
    trend,
    topQuestions,
    unanswered,
    conversion,
    responseTimes: { ai, staff },
    feedback,
    approvals: input.canApprove
      ? await approvalStats(tx, { tenantId: t, range: r, ...(business ? {} : { decidedBy: me }) })
      : null,
  };
}
