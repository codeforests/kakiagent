import { sql, withTenant, type ZoneDb } from '@kaki/db';
import { notify } from '@kaki/platform/notifications';
import { applyDue } from './downgrade.js';

/**
 * The plan timer (DSH-07, DSH-08; FEAT-067 §5.3), run by the scheduler on the outbox zone.
 * Due downgrades apply one tenant per transaction, so one failing tenant doesn't stop the
 * others; usage alerts come from `plan_usage_sweep()` with their `notify` in the same
 * transaction, so a level is recorded only with its alert (ADR-012).
 */
export interface PlanSweepResult {
  applied: number;
  failed: number;
  alerts: number;
}

export async function sweepPlans(
  zdb: ZoneDb,
  onError: (err: unknown, tenantId: string) => void = () => {},
): Promise<PlanSweepResult> {
  const out: PlanSweepResult = { applied: 0, failed: 0, alerts: 0 };
  const { rows: due } = await zdb.db.execute<{
    tenant_id: string;
    id: string;
    owner_id: string | null;
  }>(sql`select tenant_id, id, owner_id from plan_downgrades_due()`);
  for (const d of due) {
    try {
      if (await withTenant(zdb, d.tenant_id, (tx) => applyDue(tx, d.tenant_id, d.id, d.owner_id)))
        out.applied += 1;
    } catch (err) {
      out.failed += 1;
      onError(err, d.tenant_id);
    }
  }
  out.alerts = await zdb.db.transaction(async (tx) => {
    const { rows } = await tx.execute<{
      tenant_id: string;
      metric: string;
      level: number;
      period: string;
      owner_id: string | null;
    }>(sql`select tenant_id, metric, level, period, owner_id from plan_usage_sweep()`);
    // One alert per metric: the highest level reached in this run.
    const top = new Map<string, (typeof rows)[number]>();
    for (const r of rows) {
      const k = `${r.tenant_id}:${r.metric}`;
      if (!top.has(k) || Number(top.get(k)!.level) < Number(r.level)) top.set(k, r);
    }
    const day = new Date().toISOString().slice(0, 10);
    let n = 0;
    for (const r of top.values()) {
      if (!r.owner_id) continue;
      await tx.execute(sql`select set_config('app.tenant_id', ${r.tenant_id}, true)`);
      n += await notify(tx, {
        tenantId: r.tenant_id,
        kind: 'plan_usage',
        recipients: [r.owner_id],
        subject: { type: 'plan', id: r.tenant_id },
        // A stock level re-arms when usage falls back, so the day keeps a later alert apart.
        dedupeKey: `plan_usage:${r.metric}:${r.level}:${r.period}:${day}`,
      });
    }
    await tx.execute(sql`select set_config('app.tenant_id', '', true)`);
    return n;
  });
  return out;
}
