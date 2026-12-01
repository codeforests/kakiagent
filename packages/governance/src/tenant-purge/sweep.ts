import { sql, type ZoneDb } from '@kaki/db';
import { notify } from '@kaki/platform/notifications';

/**
 * One run of the deletion timer (FEAT-010 §5.3, D10; AC-8, AC-10), in the outbox zone:
 * `tenant_deletion_due()` claims tenants whose 30 days are over (queuing one `tenant_purge`
 * job each) and marks the 7-day reminders once; here, in the same transaction, each reminder
 * is written to the tenant's Owner. Returns the counts.
 */
export async function sweepTenantDeletions(
  zdb: ZoneDb,
): Promise<{ claimed: number; reminded: number }> {
  return zdb.db.transaction(async (tx) => {
    const { rows } = await tx.execute<{
      tenant_id: string;
      action: 'claimed' | 'remind';
      owner_id: string | null;
      delete_after: Date | string;
    }>(sql`select tenant_id, action, owner_id, delete_after from tenant_deletion_due()`);
    let claimed = 0;
    let reminded = 0;
    for (const r of rows) {
      if (r.action === 'claimed') {
        claimed += 1;
        continue;
      }
      reminded += 1;
      await tx.execute(sql`select set_config('app.tenant_id', ${r.tenant_id}, true)`);
      await notify(tx, {
        tenantId: r.tenant_id,
        kind: 'tenant_deletion_reminder',
        recipients: r.owner_id ? [r.owner_id] : [],
        subject: { type: 'tenant', id: r.tenant_id },
        dedupeKey: `deletion_reminder:${r.tenant_id}:${new Date(r.delete_after).toISOString()}`,
      });
    }
    return { claimed, reminded };
  });
}
