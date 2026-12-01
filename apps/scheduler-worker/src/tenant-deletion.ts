import type { ZoneDb } from '@kaki/db';
import { sweepTenantDeletions } from '@kaki/governance/tenant-purge';

interface Log {
  info(obj: object, msg: string): void;
  error(obj: object, msg: string): void;
}

/**
 * One run of the deletion timer (AUTH-07; FEAT-010 §5.3, D10): claims tenants whose 30 days
 * are over (queueing a `tenant_purge` job each) and reminds Owners 7 days before. Logs counts
 * only and never throws, so a failed run is retried on the next tick.
 */
export async function tenantDeletionOnce(
  zdb: ZoneDb,
  logger: Log,
  run: (zdb: ZoneDb) => Promise<{ claimed: number; reminded: number }> = sweepTenantDeletions,
): Promise<void> {
  try {
    const out = await run(zdb);
    if (out.claimed > 0 || out.reminded > 0) logger.info(out, 'tenant deletion sweep');
  } catch (err) {
    logger.error({ err }, 'tenant deletion sweep failed; retrying on the next tick');
  }
}
