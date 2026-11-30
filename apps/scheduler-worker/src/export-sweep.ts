import type { ZoneDb } from '@kaki/db';
import { sweepExports } from '@kaki/governance';

interface Log {
  info(obj: object, msg: string): void;
  error(obj: object, msg: string): void;
}

/**
 * One run of the tenant export sweep (GOV-12; FEAT-062 §5.4, D8, D12): expired exports get
 * their file deleted (an `export_delete` job) and an audit entry; exports stuck for 2 hours fail
 * `timed_out` with the requester's alert. Logs counts only and never throws, so a failed run is
 * retried on the next tick.
 */
export async function exportSweepOnce(
  zdb: ZoneDb,
  logger: Log,
  run: (zdb: ZoneDb) => Promise<{ expired: number; timedOut: number }> = sweepExports,
): Promise<void> {
  try {
    const out = await run(zdb);
    if (out.expired > 0 || out.timedOut > 0) logger.info(out, 'export sweep');
  } catch (err) {
    logger.error({ err }, 'export sweep failed; retrying on the next tick');
  }
}
