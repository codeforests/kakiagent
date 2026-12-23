/**
 * Home dashboard figures (DSH-01; FEAT-065 §5.1). Computed live per request over the last
 * 14 days (D1), inside the caller's `withTenant` transaction: RLS applies, and every query
 * also filters `tenant_id` explicitly (ADR-005). The API returns raw counts; the dashboard
 * turns them into deltas and percentages (D8).
 */
import { sql, type Tx } from '@kaki/db';
import { openStatus, visitorTenantState } from '@kaki/tenancy';
import type { HomeView, NeedsYouItem } from '@kaki/contracts';

const DAY_MS = 86_400_000;
const WINDOW_DAYS = 7;
/** At most this many escalations, then this many approvals, in "Needs you" (D5). */
export const NEEDS_YOU_EACH = 5;
/** An approval this close to its SLA (or past it) is urgent, as the Approvals queue shows it. */
const APPROVAL_URGENT_MINUTES = 30;

export interface HomeWindows {
  /** now − 7 days: start of the current window `[current, now)`. */
  current: Date;
  /** now − 14 days: start of the previous window `[previous, current)`. */
  previous: Date;
  now: Date;
}

/** The rolling 7-day window and the 7 days before it (D7); a row at `current` is in the later one. */
export function windowsOf(now: Date): HomeWindows {
  const current = new Date(now.getTime() - WINDOW_DAYS * DAY_MS);
  const previous = new Date(now.getTime() - 2 * WINDOW_DAYS * DAY_MS);
  return { current, previous, now };
}

export interface HomeMetricsInput {
  tenantId: string;
  userId: string;
  /** Owners and Admins see business figures; Agents their own (D3). */
  scope: 'business' | 'own';
  canApprove: boolean;
  now: Date;
}

type Pair = { cur: number; prev: number };

async function pairOf(tx: Tx, query: ReturnType<typeof sql>): Promise<Pair> {
  const res = await tx.execute<Pair>(query);
  const row = res.rows[0];
  return { cur: Number(row?.cur ?? 0), prev: Number(row?.prev ?? 0) };
}

const iso = (d: Date) => d.toISOString();

/** Everything `GET /api/v1/home` returns except KB health, which kb `reviewSummary` gives. */
export async function homeMetrics(
  tx: Tx,
  input: HomeMetricsInput,
): Promise<Omit<HomeView, 'kbHealth'>> {
  const { tenantId: t, userId: me, scope, canApprove } = input;
  const w = windowsOf(input.now);
  const cur = iso(w.current);
  const prev = iso(w.previous);
  const now = iso(w.now);
  const business = scope === 'business';

  const conversations = business
    ? await pairOf(
        tx,
        sql`select count(*) filter (where created_at >= ${cur}::timestamptz)::int as cur,
                   count(*) filter (where created_at < ${cur}::timestamptz)::int as prev
              from conversations
             where tenant_id = ${t} and created_at >= ${prev}::timestamptz and created_at < ${now}::timestamptz`,
      )
    : await pairOf(
        tx,
        sql`select count(distinct conversation_id) filter (where created_at >= ${cur}::timestamptz)::int as cur,
                   count(distinct conversation_id) filter (where created_at < ${cur}::timestamptz)::int as prev
              from messages
             where tenant_id = ${t} and author = 'staff' and author_user_id = ${me}
               and created_at >= ${prev}::timestamptz and created_at < ${now}::timestamptz`,
      );

  const escalations = await pairOf(
    tx,
    sql`select count(*) filter (where created_at >= ${cur}::timestamptz)::int as cur,
               count(*) filter (where created_at < ${cur}::timestamptz)::int as prev
          from escalations
         where tenant_id = ${t} and created_at >= ${prev}::timestamptz and created_at < ${now}::timestamptz
           ${business ? sql`` : sql`and assignee_user_id = ${me}`}`,
  );

  const aiResolution = business ? await resolutionOf(tx, t, cur, prev, now) : null;
  const leads = business ? await leadsOf(tx, t, cur, prev, now) : null;

  let pendingApprovals: HomeView['kpis']['pendingApprovals'] = null;
  if (canApprove) {
    const res = await tx.execute<{ value: number; overdue: number }>(
      sql`select count(*)::int as value,
                 count(*) filter (where sla_due_at < ${now}::timestamptz)::int as overdue
            from approvals where tenant_id = ${t} and status = 'pending'`,
    );
    const r = res.rows[0];
    pendingApprovals = { value: Number(r?.value ?? 0), overdue: Number(r?.overdue ?? 0) };
  }

  const needsYou = await needsYouOf(tx, { t, me, business, canApprove, now });

  return {
    scope,
    generatedAt: now,
    windowStart: cur,
    kpis: {
      conversations: { value: conversations.cur, previous: conversations.prev },
      aiResolution,
      escalations: { value: escalations.cur, previous: escalations.prev },
      leads,
      pendingApprovals,
    },
    needsYou,
  };
}

/**
 * AI resolution (SRS §1.4, D4): of the conversations closed in a window, those with no
 * escalation, no staff message, no takeover, no approval still pending at close and no
 * thumbs-down correction.
 */
async function resolutionOf(
  tx: Tx,
  t: string,
  cur: string,
  prev: string,
  now: string,
): Promise<NonNullable<HomeView['kpis']['aiResolution']>> {
  const res = await tx.execute<{
    closed: number;
    resolved: number;
    previous_closed: number;
    previous_resolved: number;
  }>(sql`
    with closed as (
      select c.closed_at,
             not (
               exists (select 1 from escalations e
                        where e.tenant_id = c.tenant_id and e.conversation_id = c.id)
               or exists (select 1 from messages m
                           where m.tenant_id = c.tenant_id and m.conversation_id = c.id
                             and m.author = 'staff')
               or exists (select 1 from audit_entries a
                           where a.tenant_id = c.tenant_id
                             and a.event_type = 'conversation.state_changed'
                             and a.payload->>'to' = 'human'
                             and a.subject_refs @> array['conversation:' || c.id::text])
               or exists (select 1 from approvals p
                           where p.tenant_id = c.tenant_id and p.conversation_id = c.id
                             and p.created_at <= c.closed_at
                             and (p.decided_at is null or p.decided_at > c.closed_at))
               or exists (select 1 from corrections r
                           where r.tenant_id = c.tenant_id and r.conversation_ref = c.id
                             and r.source_type = 'thumbs_down')
             ) as resolved
        from conversations c
       where c.tenant_id = ${t} and c.closed_at is not null
         and c.closed_at >= ${prev}::timestamptz and c.closed_at < ${now}::timestamptz
    )
    select count(*) filter (where closed_at >= ${cur}::timestamptz)::int as closed,
           count(*) filter (where closed_at >= ${cur}::timestamptz and resolved)::int as resolved,
           count(*) filter (where closed_at < ${cur}::timestamptz)::int as previous_closed,
           count(*) filter (where closed_at < ${cur}::timestamptz and resolved)::int as previous_resolved
      from closed`);
  const r = res.rows[0];
  return {
    resolved: Number(r?.resolved ?? 0),
    closed: Number(r?.closed ?? 0),
    previousResolved: Number(r?.previous_resolved ?? 0),
    previousClosed: Number(r?.previous_closed ?? 0),
  };
}

/** Leads per window, superseded ones excluded; after-hours by the current opening hours (D6). */
async function leadsOf(
  tx: Tx,
  t: string,
  cur: string,
  prev: string,
  now: string,
): Promise<NonNullable<HomeView['kpis']['leads']>> {
  const res = await tx.execute<{ created_at: string | Date }>(sql`
    select created_at from leads
     where tenant_id = ${t} and superseded_by is null
       and created_at >= ${prev}::timestamptz and created_at < ${now}::timestamptz`);
  const curStart = new Date(cur).getTime();
  const times = res.rows.map((r) => new Date(r.created_at));
  const current = times.filter((d) => d.getTime() >= curStart);
  const state = await visitorTenantState(tx);
  const hours = state?.hours ?? null;
  const afterHours =
    state && hours
      ? current.filter(
          (d) => !openStatus(hours, state.openOnPublicHolidays, d, state.holidays).open,
        ).length
      : null;
  return { value: current.length, previous: times.length - current.length, afterHours };
}

async function needsYouOf(
  tx: Tx,
  q: { t: string; me: string; business: boolean; canApprove: boolean; now: string },
): Promise<HomeView['needsYou']> {
  const { t, me, business, canApprove, now } = q;
  const mineOrNobody = business
    ? sql``
    : sql`and (e.assignee_user_id = ${me} or e.assignee_user_id is null)`;
  const esc = await tx.execute<{
    conversation_id: string;
    channel: string;
    contact_name: string | null;
    urgent: boolean;
    after_hours: boolean;
    created_at: string | Date;
    assignee_user_id: string | null;
    total: number;
  }>(sql`
    select e.conversation_id, c.channel, k.name as contact_name, e.urgent, e.after_hours,
           e.created_at, e.assignee_user_id, count(*) over ()::int as total
      from escalations e
      join conversations c on c.tenant_id = e.tenant_id and c.id = e.conversation_id
      left join contacts k on k.tenant_id = c.tenant_id and k.id = c.contact_id
     where e.tenant_id = ${t} and e.resolved_at is null ${mineOrNobody}
     order by e.urgent desc, e.created_at, e.id
     limit ${NEEDS_YOU_EACH}`);
  const items: NeedsYouItem[] = esc.rows.map((r) => ({
    kind: 'escalation',
    conversationId: r.conversation_id,
    channel: r.channel as 'widget' | 'email' | 'telegram',
    contactName: r.contact_name,
    urgent: r.urgent,
    afterHours: r.after_hours,
    since: new Date(r.created_at).toISOString(),
    mine: r.assignee_user_id === me,
  }));
  const escalations = Number(esc.rows[0]?.total ?? 0);

  let approvals = 0;
  if (canApprove) {
    const ap = await tx.execute<{
      id: string;
      kind: string;
      contact_name: string | null;
      sla_due_at: string | Date;
      urgent: boolean;
      total: number;
    }>(sql`
      select p.id, p.kind, k.name as contact_name, p.sla_due_at,
             (p.sla_due_at <= ${now}::timestamptz + make_interval(mins => ${APPROVAL_URGENT_MINUTES})) as urgent,
             count(*) over ()::int as total
        from approvals p
        join conversations c on c.tenant_id = p.tenant_id and c.id = p.conversation_id
        left join contacts k on k.tenant_id = c.tenant_id and k.id = c.contact_id
       where p.tenant_id = ${t} and p.status = 'pending'
       order by p.sla_due_at, p.id
       limit ${NEEDS_YOU_EACH}`);
    approvals = Number(ap.rows[0]?.total ?? 0);
    for (const r of ap.rows)
      items.push({
        kind: 'approval',
        approvalId: r.id,
        approvalKind: r.kind as 'quote' | 'discount' | 'commitment',
        contactName: r.contact_name,
        slaDueAt: new Date(r.sla_due_at).toISOString(),
        urgent: r.urgent,
      });
  }
  return { items, escalations, approvals };
}
