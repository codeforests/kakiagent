import {
  EXPORT_REQUESTS_PER_DAY,
  EXPORT_TTL_HOURS,
  type ExportCounts,
  type ExportErrorCode,
  type ExportFailure,
  type ExportStatus,
  type ExportStep,
  type TenantExport,
  type TenantExportJob,
} from '@kaki/contracts';
import { sql, type Tx } from '@kaki/db';
import { enqueue } from '@kaki/platform/outbox';
import { audit } from '../audit.js';
import { auditId, type AuditPayload } from '../payload.js';

const DAY_MS = 24 * 3600_000;
const iso = (d: Date | null) => (d ? d.toISOString() : null);

export class ExportError extends Error {
  constructor(
    readonly code: ExportErrorCode,
    /** With `too_many_exports`. */
    readonly nextRequestAt?: string,
  ) {
    super(code);
    this.name = 'ExportError';
  }
}

/** A `tenant_exports` row as the API needs it; `toTenantExport` adds the requester's name. */
export interface ExportRecord {
  id: string;
  status: ExportStatus;
  step: ExportStep | null;
  progressDone: number | null;
  progressTotal: number | null;
  requestedAt: Date;
  requestedBy: string;
  startedAt: Date | null;
  readyAt: Date | null;
  expiresAt: Date | null;
  bytes: number | null;
  counts: ExportCounts | null;
  failure: ExportFailure | null;
  downloads: number;
  objectKey: string | null;
}

interface Row extends Record<string, unknown> {
  id: string;
  status: ExportStatus;
  step: ExportStep | null;
  progress_done: number | null;
  progress_total: number | null;
  requested_at: Date | string;
  requested_by: string;
  started_at: Date | string | null;
  ready_at: Date | string | null;
  expires_at: Date | string | null;
  bytes: string | number | null;
  counts: ExportCounts | null;
  failure: ExportFailure | null;
  downloads: number;
  object_key: string | null;
}

const date = (v: Date | string | null) => (v === null ? null : new Date(v));
const toRecord = (r: Row): ExportRecord => ({
  id: r.id,
  status: r.status,
  step: r.step,
  progressDone: r.progress_done,
  progressTotal: r.progress_total,
  requestedAt: new Date(r.requested_at),
  requestedBy: r.requested_by,
  startedAt: date(r.started_at),
  readyAt: date(r.ready_at),
  expiresAt: date(r.expires_at),
  bytes: r.bytes === null ? null : Number(r.bytes),
  counts: r.counts,
  failure: r.failure,
  downloads: r.downloads,
  objectKey: r.object_key,
});

const COLUMNS = sql`id, status, step, progress_done, progress_total, requested_at, requested_by,
  started_at, ready_at, expires_at, bytes, counts, failure, downloads, object_key`;

/** A ready export past its expiry reads as expired, before the sweep runs (§3). */
export function effectiveStatus(r: Pick<ExportRecord, 'status' | 'expiresAt'>, now: Date) {
  return r.status === 'ready' && r.expiresAt && r.expiresAt <= now ? 'expired' : r.status;
}

/** The contract shape (pure). `name` is the requester's, "Former member" when gone. */
export function toTenantExport(r: ExportRecord, name: string | null, now: Date): TenantExport {
  const status = effectiveStatus(r, now);
  const live = status === 'queued' || status === 'running';
  return {
    id: r.id,
    status,
    step: live ? r.step : null,
    progress:
      live && r.progressDone !== null && r.progressTotal !== null
        ? { done: r.progressDone, total: r.progressTotal }
        : null,
    requestedAt: r.requestedAt.toISOString(),
    requestedBy: { id: r.requestedBy, name: name ?? 'Former member' },
    startedAt: iso(r.startedAt),
    readyAt: iso(r.readyAt),
    expiresAt: iso(r.expiresAt),
    bytes: r.bytes,
    counts: r.counts,
    failure: r.failure,
    downloads: r.downloads,
  };
}

async function window(tx: Tx, now: Date) {
  const { rows } = await tx.execute<{ n: number; oldest: Date | string | null }>(
    sql`select count(*)::int as n, min(requested_at) as oldest from tenant_exports
        where requested_at > ${new Date(now.getTime() - DAY_MS).toISOString()}::timestamptz`,
  );
  const n = rows[0]!.n;
  const left = Math.max(0, EXPORT_REQUESTS_PER_DAY - n);
  const oldest = rows[0]!.oldest;
  return {
    requestsLeft: left,
    nextRequestAt:
      left === 0 && oldest ? new Date(new Date(oldest).getTime() + DAY_MS).toISOString() : null,
  };
}

/** The page's state (§3 `GET /`): the newest export and the D6 allowance. */
export async function exportOverview(
  tx: Tx,
  now: Date,
): Promise<{ latest: ExportRecord | null; requestsLeft: number; nextRequestAt: string | null }> {
  const { rows } = await tx.execute<Row>(
    sql`select ${COLUMNS} from tenant_exports order by requested_at desc, id desc limit 1`,
  );
  return { latest: rows[0] ? toRecord(rows[0]) : null, ...(await window(tx, now)) };
}

async function auditExport(
  tx: Tx,
  tenantId: string,
  e: {
    event: 'requested' | 'downloaded' | 'completed' | 'failed' | 'expired';
    exportId: string;
    actor: { type: 'user'; id: string } | { type: 'system' };
    payload?: AuditPayload;
  },
) {
  return audit.append(tx, tenantId, {
    action: `export.${e.event}`,
    actorType: e.actor.type,
    actorId: e.actor.type === 'user' ? e.actor.id : undefined,
    subjectType: 'export',
    subjectId: e.exportId,
    payload: e.payload ?? {},
  });
}
export { auditExport };

/**
 * Queues a full export (§5.1; AC-1, AC-2): one live export per tenant, 3 requests per rolling
 * 24 hours (D6). The row, the job and the audit entry commit together. Re-auth is the API's.
 */
export async function requestExport(
  tx: Tx,
  tenantId: string,
  userId: string,
  now: Date,
): Promise<ExportRecord> {
  const live = await tx.execute(
    sql`select 1 from tenant_exports where status in ('queued', 'running') limit 1`,
  );
  if (live.rows.length > 0) throw new ExportError('export_running');
  const w = await window(tx, now);
  if (w.requestsLeft === 0) throw new ExportError('too_many_exports', w.nextRequestAt!);
  let rows: Row[];
  try {
    ({ rows } = await tx.execute<Row>(
      sql`insert into tenant_exports (tenant_id, requested_by) values (${tenantId}, ${userId})
          returning ${COLUMNS}`,
    ));
  } catch (err) {
    // Two requests at once: the unique index keeps one (D6).
    if ((err as { code?: string }).code === '23505' || /tenant_exports_live_uq/.test(String(err)))
      throw new ExportError('export_running');
    throw err;
  }
  const rec = toRecord(rows[0]!);
  const job: TenantExportJob = { kind: 'tenant_export', tenantId, exportId: rec.id };
  await enqueue(tx, {
    tenantId,
    topic: 'ingest',
    groupKey: `export:${tenantId}`,
    payload: job,
  });
  await auditExport(tx, tenantId, {
    event: 'requested',
    exportId: rec.id,
    actor: { type: 'user', id: userId },
  });
  return rec;
}

/** `kaki-bakery-export-2026-11-30.zip`: the business name's slug and the SGT date (pure). */
export function exportFileName(businessName: string, readyAt: Date): string {
  const slug =
    businessName
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60)
      .replace(/-+$/, '') || 'business';
  const day = new Date(readyAt.getTime() + 8 * 3600_000).toISOString().slice(0, 10);
  return `${slug}-export-${day}.zip`;
}

/**
 * A download (§3, AC-5): only a ready export before its expiry; counts it and audits it in
 * the caller's transaction. The API signs the returned key for 5 minutes.
 */
export async function downloadExport(
  tx: Tx,
  tenantId: string,
  userId: string,
  id: string,
  now: Date,
): Promise<{ key: string; fileName: string }> {
  const { rows } = await tx.execute<Row>(
    sql`select ${COLUMNS} from tenant_exports where id = ${id} for update`,
  );
  if (!rows[0]) throw new ExportError('not_found');
  const r = toRecord(rows[0]);
  const status = effectiveStatus(r, now);
  if (status === 'expired') throw new ExportError('expired');
  if (status !== 'ready') throw new ExportError('not_ready');
  await tx.execute(sql`update tenant_exports set downloads = downloads + 1 where id = ${id}`);
  await auditExport(tx, tenantId, {
    event: 'downloaded',
    exportId: id,
    actor: { type: 'user', id: userId },
    payload: { exportId: auditId(id) },
  });
  const { rows: t } = await tx.execute<{ name: string }>(
    sql`select name from tenants where id = ${tenantId}`,
  );
  return { key: r.objectKey!, fileName: exportFileName(t[0]?.name ?? 'business', r.readyAt!) };
}

export const EXPORT_TTL_MS = EXPORT_TTL_HOURS * 3600_000;
