import type { RetentionObjectsJob } from '@kaki/contracts';
import { withTenant, type ZoneDb } from '@kaki/db';
import { audit } from '../audit.js';
import type { DsrObjectStore } from '../dsr/workers.js';

/**
 * The agent-worker's `retention_objects` job (FEAT-059 §5.3; AC-3): deletes the purged
 * conversations' attachment files (a key already gone counts as deleted), then audits the count.
 * A redelivered job deletes again and audits again: counts only, an accepted duplicate.
 */
export async function removeRetentionObjects(
  zdb: ZoneDb,
  store: DsrObjectStore,
  job: RetentionObjectsJob,
): Promise<void> {
  await store.deleteKeys(job.keys);
  await withTenant(zdb, job.tenantId, (tx) =>
    audit.append(tx, job.tenantId, {
      action: 'retention.objects_removed',
      actorType: 'system',
      subjectType: 'tenant',
      subjectId: job.tenantId,
      payload: { count: job.keys.length },
    }),
  );
}
