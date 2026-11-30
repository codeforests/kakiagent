import type { ZoneDb } from '@kaki/db';
import { runRetentionPurge, type TenantPurge } from '@kaki/governance';

interface Log {
  info(obj: object, msg: string): void;
  error(obj: object, msg: string): void;
}

export interface RetentionPurgeOptions {
  batch: number;
  maxBatches: number;
}

/**
 * One tick of the retention purge (GOV-06; FEAT-059 §5.4, D7): from 03:00 Singapore time each
 * tenant's run for the day deletes what is past its periods, in batches; an unfinished run is
 * picked up by the next tick. Logs counts per tenant only and never throws.
 */
export async function retentionPurgeOnce(
  zdb: ZoneDb,
  logger: Log,
  opts: RetentionPurgeOptions,
  run: (
    zdb: ZoneDb,
    o: { batch: number; maxBatches: number },
  ) => Promise<TenantPurge[]> = runRetentionPurge,
): Promise<void> {
  try {
    for (const t of await run(zdb, opts)) {
      if (t.error)
        logger.error(
          { tenantId: t.tenantId, batches: t.batches, ...t.counts },
          'retention purge failed for a tenant; retrying on the next tick',
        );
      else
        logger.info(
          { tenantId: t.tenantId, batches: t.batches, complete: t.complete, ...t.counts },
          'retention purge',
        );
    }
  } catch (err) {
    logger.error({ err }, 'retention purge failed; retrying on the next tick');
  }
}
