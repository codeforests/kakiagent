import type { RetentionCounts } from '@kaki/contracts';
import { sql, type ZoneDb } from '@kaki/db';
import { audit } from '../audit.js';
import { ZERO_RETENTION_COUNTS } from './settings.js';

interface BatchResult {
  counts: Record<string, number>;
  objectKeys: string[];
  more: boolean;
}

export interface TenantPurge {
  tenantId: string;
  counts: RetentionCounts;
  objects: number;
  batches: number;
  complete: boolean;
  error?: true;
}

/** The five numbers a run reports (§3) from `retention_purge_batch()`'s per-table counts. */
export function summaryCounts(perTable: Record<string, number>): RetentionCounts {
  const n = (k: string) => Number(perTable[k] ?? 0);
  return {
    conversations: n('conversations'),
    messages: n('messages'),
    attachments: n('email_attachments'),
    leads: n('leads'),
    contacts: n('contacts'),
  };
}

const add = (a: RetentionCounts, b: RetentionCounts): RetentionCounts => ({
  conversations: a.conversations + b.conversations,
  messages: a.messages + b.messages,
  attachments: a.attachments + b.attachments,
  leads: a.leads + b.leads,
  contacts: a.contacts + b.contacts,
});
const anyDeleted = (c: Record<string, number>) => Object.values(c).some((v) => Number(v) > 0);

/**
 * The daily purge (GOV-06; FEAT-059 §5.3, D7). `retention_claim_due()` returns the tenants
 * whose run for `now`'s Singapore day is due (from 03:00); each is purged in batches of `batch`
 * rows per stage, each batch its own transaction holding the deletion, its `retention.purged`
 * audit entry (counts only) and the `retention_objects` jobs for its attachment files (written
 * by `retention_purge_batch()` itself: app_outbox may not insert outbox rows), so nothing is
 * committed unrecorded. A tenant stops when a batch finds no more or at `maxBatches` (the run
 * stays incomplete and the next tick claims it again). One tenant's failure doesn't stop the
 * others; it is reported with `error`.
 */
export async function runRetentionPurge(
  zdb: ZoneDb,
  opts: { batch?: number; maxBatches?: number; now?: Date } = {},
): Promise<TenantPurge[]> {
  const batch = opts.batch ?? 200;
  const maxBatches = opts.maxBatches ?? 25;
  const now = opts.now ?? new Date();
  const due = await zdb.db.transaction(async (tx) => {
    const { rows } = await tx.execute<{ tenant_id: string; run_on: string }>(
      sql`select tenant_id, run_on::text as run_on from retention_claim_due(${now.toISOString()}::timestamptz)`,
    );
    return rows;
  });

  const out: TenantPurge[] = [];
  for (const { tenant_id: tenantId, run_on: runOn } of due) {
    const result: TenantPurge = {
      tenantId,
      counts: { ...ZERO_RETENTION_COUNTS },
      objects: 0,
      batches: 0,
      complete: false,
    };
    try {
      let more = true;
      while (more && result.batches < maxBatches) {
        const r = await zdb.db.transaction(async (tx) => {
          await tx.execute(sql`select set_config('app.tenant_id', ${tenantId}, true)`);
          const { rows } = await tx.execute<{ r: BatchResult }>(
            sql`select retention_purge_batch(${tenantId}::uuid, ${batch}::int) as r`,
          );
          const res = rows[0]!.r;
          if (anyDeleted(res.counts)) {
            const c = summaryCounts(res.counts);
            await audit.append(tx, tenantId, {
              action: 'retention.purged',
              actorType: 'system',
              subjectType: 'tenant',
              subjectId: tenantId,
              payload: { ...c },
            });
          }
          return res;
        });
        result.batches += 1;
        result.counts = add(result.counts, summaryCounts(r.counts));
        result.objects += r.objectKeys.length;
        more = r.more;
      }
      result.complete = !more;
      await zdb.db.transaction(async (tx) => {
        await tx.execute(sql`select set_config('app.tenant_id', ${tenantId}, true)`);
        await tx.execute(
          sql`select retention_finish_run(${tenantId}::uuid, ${runOn}::date, ${JSON.stringify(result.counts)}::jsonb, ${result.complete})`,
        );
      });
    } catch {
      result.error = true;
    }
    out.push(result);
  }
  return out;
}
