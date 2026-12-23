/**
 * Approval analytics (APR-05; FEAT-066 §5.3): approvals created in the range, how long they
 * took to decide, and what staff changed when they edited (D9). Runs in the caller's
 * `withTenant` transaction with an explicit `tenant_id` filter (ADR-005).
 */
import { sql, type Tx } from '@kaki/db';
import {
  ApprovalEditChange,
  ApprovalTerms,
  type AnalyticsView,
  type ApprovalLine,
} from '@kaki/contracts';

export interface ApprovalStatsInput {
  tenantId: string;
  /** The range's instants (`rangeOf`): approvals created in `[start, end)`. */
  range: { start: Date; end: Date };
  /** Own scope (an Agent with approval rights): only their decisions (D3). */
  decidedBy?: string;
}

const lineKey = (l: ApprovalLine) => l.factId ?? `label:${l.label}`;

/**
 * What an edit changed between the draft and the final terms, each kind at most once (pure).
 * Unparsable terms give no changes.
 */
export function editChangesOf(draft: unknown, final: unknown): Set<ApprovalEditChange> {
  const out = new Set<ApprovalEditChange>();
  const a = ApprovalTerms.safeParse(draft);
  const b = ApprovalTerms.safeParse(final);
  if (!a.success || !b.success) return out;
  const before = new Map<string, ApprovalLine>();
  for (const l of a.data.lines) if (!before.has(lineKey(l))) before.set(lineKey(l), l);
  const after = new Map<string, ApprovalLine>();
  for (const l of b.data.lines) if (!after.has(lineKey(l))) after.set(lineKey(l), l);
  const sameKeys = before.size === after.size && [...before.keys()].every((k) => after.has(k));
  if (!sameKeys) out.add('items');
  for (const [k, l] of before) {
    const m = after.get(k);
    if (!m) continue;
    if (m.quantity !== l.quantity) out.add('quantity');
    if (m.unitPriceCents !== l.unitPriceCents) out.add('price');
  }
  if (a.data.discountPct !== b.data.discountPct) out.add('discount');
  if (a.data.note.trim() !== b.data.note.trim()) out.add('note');
  return out;
}

const num = (v: unknown) => Number(v ?? 0);
const secs = (v: unknown) => (v === null || v === undefined ? null : Math.round(Number(v)));

export async function approvalStats(
  tx: Tx,
  input: ApprovalStatsInput,
): Promise<NonNullable<AnalyticsView['approvals']>> {
  const { tenantId: t, range: r } = input;
  const start = r.start.toISOString();
  const end = r.end.toISOString();
  const cohort = sql`tenant_id = ${t} and created_at >= ${start}::timestamptz and created_at < ${end}::timestamptz
    ${input.decidedBy ? sql`and decided_by = ${input.decidedBy}` : sql``}`;
  const decided = sql`status in ('approved', 'edited_approved', 'rejected')`;

  const counts = await tx.execute<Record<string, number | null>>(
    sql`select count(*)::int as created,
               count(*) filter (where status = 'pending')::int as pending,
               count(*) filter (where status = 'approved')::int as approved,
               count(*) filter (where status = 'edited_approved')::int as edited,
               count(*) filter (where status = 'rejected')::int as rejected,
               count(*) filter (where status = 'expired')::int as expired,
               count(*) filter (where status = 'undeliverable')::int as undeliverable,
               avg(extract(epoch from (decided_at - created_at))) filter (where ${decided}) as mean,
               percentile_cont(0.5) within group (order by extract(epoch from (decided_at - created_at)))
                 filter (where ${decided}) as median
          from approvals where ${cohort}`,
  );
  const edits = await tx.execute<{ draft: unknown; final: unknown }>(
    sql`select draft, final from approvals where ${cohort} and status = 'edited_approved'`,
  );
  const reasons = await tx.execute<{
    status: 'edited_approved' | 'rejected';
    reason: string;
    decided_at: Date | string;
  }>(
    sql`select status, reason, decided_at from approvals
         where ${cohort} and status in ('edited_approved', 'rejected')
           and btrim(coalesce(reason, '')) <> ''
         order by decided_at desc, id
         limit 5`,
  );

  const tally = new Map<ApprovalEditChange, number>();
  for (const row of edits.rows) {
    for (const c of editChangesOf(row.draft, row.final)) tally.set(c, (tally.get(c) ?? 0) + 1);
  }
  const order = ApprovalEditChange.options;
  const editChanges = [...tally]
    .map(([change, count]) => ({ change, count }))
    .sort((x, y) => y.count - x.count || order.indexOf(x.change) - order.indexOf(y.change));

  const c = counts.rows[0] ?? {};
  return {
    created: num(c.created),
    pending: num(c.pending),
    approved: num(c.approved),
    editedApproved: num(c.edited),
    rejected: num(c.rejected),
    expired: num(c.expired),
    undeliverable: num(c.undeliverable),
    meanDecideSeconds: secs(c.mean),
    medianDecideSeconds: secs(c.median),
    editChanges,
    latestReasons: reasons.rows.map((x) => ({
      status: x.status,
      reason: x.reason,
      decidedAt: new Date(x.decided_at).toISOString(),
    })),
  };
}
