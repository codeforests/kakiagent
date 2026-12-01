import { sql, type ZoneDb } from '@kaki/db';
import { notify } from '@kaki/platform/notifications';
import { auditCode } from '../payload.js';
import { auditExport } from './requests.js';

/**
 * One run of the export sweep (FEAT-062 §5.4; AC-6, AC-7), in the outbox zone:
 * `tenant_exports_sweep()` expires ready exports past their 24 hours (queueing each file's
 * deletion in the same statement) and fails queued or running ones older than 2 hours; here,
 * in the same transaction, each expiry is audited and each timeout alerts the requester (when
 * still an Owner or Admin) and is audited. Returns the counts.
 */
export async function sweepExports(
  zdb: ZoneDb,
  now: Date = new Date(),
): Promise<{ expired: number; timedOut: number }> {
  return zdb.db.transaction(async (tx) => {
    const { rows } = await tx.execute<{
      tenant_id: string;
      export_id: string;
      requested_by: string;
      action: 'expired' | 'timed_out';
    }>(
      sql`select tenant_id, export_id, requested_by, action
          from tenant_exports_sweep(${now.toISOString()}::timestamptz)`,
    );
    let expired = 0;
    let timedOut = 0;
    for (const r of rows) {
      await tx.execute(sql`select set_config('app.tenant_id', ${r.tenant_id}, true)`);
      if (r.action === 'expired') {
        expired += 1;
        await auditExport(tx, r.tenant_id, {
          event: 'expired',
          exportId: r.export_id,
          actor: { type: 'system' },
        });
        continue;
      }
      timedOut += 1;
      const managers = await tx.execute<{ user_id: string }>(
        sql`select user_id from channel_alert_recipients()`,
      );
      await notify(tx, {
        tenantId: r.tenant_id,
        kind: 'export_failed',
        recipients: managers.rows.some((m) => m.user_id === r.requested_by) ? [r.requested_by] : [],
        subject: { type: 'export', id: r.export_id },
        dedupeKey: `export_failed:${r.export_id}`,
      });
      await auditExport(tx, r.tenant_id, {
        event: 'failed',
        exportId: r.export_id,
        actor: { type: 'system' },
        payload: { failure: auditCode('timed_out') },
      });
    }
    return { expired, timedOut };
  });
}
