import type {
  OpsLegalOverview,
  OpsLegalVersion,
  OpsLegalVersionSummary,
  SnapshotDiff,
} from '@kaki/contracts';
import { LEGAL_DOCUMENTS } from '@kaki/contracts';
import { sql, type Tx } from '@kaki/db';
import { registrySnapshot, snapshotDiff } from './diff.js';
import { earliestEffective, sgtDay } from './rules.js';
import {
  allVersions,
  inEffect,
  LEGAL_TITLES,
  scheduledOf,
  statusOf,
  versionById,
  type LegalVersion,
} from './versions.js';

/** History rows per document on the overview (§3). */
export const LEGAL_HISTORY_MAX = 50;

const iso = (d: Date | string | null) => (d === null ? null : new Date(d).toISOString());
const isMaterialTerms = (v: LegalVersion) => v.document !== 'subprocessors' && v.material;

async function operatorNames(tx: Tx, ids: string[]): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const { rows } = await tx.execute<{ id: string; display_name: string }>(
    sql`select id, display_name from operators where id = any(${`{${ids.join(',')}}`}::uuid[])`,
  );
  return new Map(rows.map((r) => [r.id, r.display_name]));
}

async function acceptanceOf(tx: Tx, id: string) {
  const { rows } = await tx.execute<{ tenant_id: string; accepted_at: string | null }>(
    sql`select tenant_id, accepted_at from ops_legal_acceptance(${id})`,
  );
  return rows;
}

type NoticeRow = {
  target_tenant_id: string;
  sent_at: string | null;
  failed_at: string | null;
  cancelled_at: string | null;
  attempts: number;
  recipients: number | null;
};
async function noticesOf(tx: Tx, id: string): Promise<NoticeRow[]> {
  const { rows } = await tx.execute<NoticeRow>(
    sql`select target_tenant_id, sent_at, failed_at, cancelled_at, attempts, recipients
          from legal_notices where version_id = ${id} and kind = 'notice'`,
  );
  return rows;
}

async function summaryOf(
  tx: Tx,
  v: LegalVersion,
  current: LegalVersion | null,
  names: Map<string, string>,
  now: Date,
): Promise<OpsLegalVersionSummary> {
  let acceptance: OpsLegalVersionSummary['acceptance'] = null;
  if (isMaterialTerms(v)) {
    const a = await acceptanceOf(tx, v.id);
    acceptance = { accepted: a.filter((r) => r.accepted_at !== null).length, total: a.length };
  }
  let notices: OpsLegalVersionSummary['notices'] = null;
  if (v.needsNotice) {
    const n = await noticesOf(tx, v.id);
    notices = {
      total: n.length,
      sent: n.filter((r) => r.sent_at).length,
      failed: n.filter((r) => r.failed_at).length,
      pending: n.filter((r) => !r.sent_at && !r.failed_at && !r.cancelled_at).length,
    };
  }
  return {
    id: v.id,
    document: v.document,
    version: v.version,
    summary: v.summary,
    material: v.material,
    publishedAt: iso(v.publishedAt)!,
    publishedBy: v.publishedBy
      ? { id: v.publishedBy, name: names.get(v.publishedBy) ?? 'Operator' }
      : null,
    effectiveAt: iso(v.effectiveAt)!,
    withdrawnAt: iso(v.withdrawnAt),
    status: statusOf(v, current, now),
    acceptance,
    notices,
  };
}

/** The list a sub-processor version replaced: the newest standing one before it. */
function previousList(rows: LegalVersion[], v: LegalVersion): LegalVersion | null {
  return (
    rows
      .filter((r) => r.document === v.document && r.seq < v.seq && !r.withdrawnAt)
      .sort((a, b) => b.seq - a.seq)[0] ?? null
  );
}

/** `GET /ops/v1/legal` (FEAT-073 §3), operator zone. */
export async function opsLegalOverview(tx: Tx, now: Date): Promise<OpsLegalOverview> {
  const rows = await allVersions(tx);
  const names = await operatorNames(tx, [
    ...new Set(rows.flatMap((r) => (r.publishedBy ? [r.publishedBy] : []))),
  ]);
  const documents: OpsLegalOverview['documents'] = [];
  for (const document of LEGAL_DOCUMENTS) {
    const mine = rows.filter((r) => r.document === document);
    const current = inEffect(mine, now)!;
    const scheduled = scheduledOf(mine, now);
    const history = [...mine].sort((a, b) => b.seq - a.seq).slice(0, LEGAL_HISTORY_MAX);
    documents.push({
      document,
      title: LEGAL_TITLES[document],
      current: await summaryOf(tx, current, current, names, now),
      scheduled: scheduled ? await summaryOf(tx, scheduled, current, names, now) : null,
      history: await Promise.all(history.map((v) => summaryOf(tx, v, current, names, now))),
    });
  }
  const lists = rows.filter((r) => r.document === 'subprocessors' && !r.withdrawnAt);
  const newest = lists.sort((a, b) => b.seq - a.seq)[0]!;
  const snapshot = registrySnapshot();
  return {
    documents,
    registry: { snapshot, diff: snapshotDiff(newest.snapshot!, snapshot) },
    earliest: { notice: earliestEffective(now, true), immediate: sgtDay(now) },
  };
}

/** `GET /ops/v1/legal/versions/:id` (FEAT-073 §3, AC-8), operator zone; null when unknown. */
export async function opsLegalVersion(
  tx: Tx,
  id: string,
  now: Date,
): Promise<OpsLegalVersion | null> {
  const v = await versionById(tx, id);
  if (!v) return null;
  const rows = await allVersions(tx, v.document);
  const current = inEffect(rows, now);
  const names = await operatorNames(tx, v.publishedBy ? [v.publishedBy] : []);
  const summary = await summaryOf(tx, v, current, names, now);
  let diff: SnapshotDiff | null = null;
  if (v.snapshot) {
    const prev = previousList(rows, v);
    diff = prev?.snapshot ? snapshotDiff(prev.snapshot, v.snapshot) : null;
  }
  const notices = v.needsNotice ? await noticesOf(tx, v.id) : [];
  const accepted = isMaterialTerms(v) ? await acceptanceOf(tx, v.id) : [];
  const tenantIds = isMaterialTerms(v)
    ? accepted.map((a) => a.tenant_id)
    : notices.map((n) => n.target_tenant_id);
  const { rows: tenantNames } = tenantIds.length
    ? await tx.execute<{ id: string; name: string }>(
        sql`select id, name from ops_tenant_names(${`{${tenantIds.join(',')}}`}::uuid[])`,
      )
    : { rows: [] as { id: string; name: string }[] };
  const nameOf = new Map(tenantNames.map((t) => [t.id, t.name]));
  const noticeOf = new Map(notices.map((n) => [n.target_tenant_id, n]));
  const acceptedOf = new Map(accepted.map((a) => [a.tenant_id, a.accepted_at]));
  const businesses = tenantIds
    .map((tid) => {
      const n = noticeOf.get(tid);
      return {
        tenant: { id: tid, name: nameOf.get(tid) ?? 'Deleted business' },
        acceptedAt: iso(acceptedOf.get(tid) ?? null),
        notice: n
          ? {
              sentAt: iso(n.sent_at),
              failedAt: iso(n.failed_at),
              attempts: n.attempts,
              recipients: n.recipients,
            }
          : null,
      };
    })
    .sort((a, b) => a.tenant.name.localeCompare(b.tenant.name));
  return {
    ...summary,
    title: v.title,
    body: v.body,
    snapshot: v.snapshot,
    diff,
    noticeText: v.noticeBody,
    businesses,
  };
}
