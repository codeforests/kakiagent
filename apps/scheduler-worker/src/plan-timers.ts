import type { ZoneDb } from '@kaki/db';
import { sweepPlans, type PlanSweepResult } from '@kaki/tenancy';

interface Log {
  info(obj: object, msg: string): void;
  error(obj: object, msg: string): void;
}

/**
 * One run of the plan timer (DSH-07, DSH-08; FEAT-067 §5.3): applies due downgrades (one
 * tenant per transaction) and sends usage alerts. Logs counts and tenant IDs only and never
 * throws, so a failed run is retried on the next tick.
 */
export async function planTimersOnce(
  zdb: ZoneDb,
  logger: Log,
  run: (
    zdb: ZoneDb,
    onError: (err: unknown, tenantId: string) => void,
  ) => Promise<PlanSweepResult> = sweepPlans,
): Promise<void> {
  try {
    const out = await run(zdb, (err, tenantId) =>
      logger.error({ err, tenantId }, 'plan downgrade failed; retrying on the next tick'),
    );
    if (out.applied > 0 || out.failed > 0 || out.alerts > 0) logger.info(out, 'plan sweep');
  } catch (err) {
    logger.error({ err }, 'plan sweep failed; retrying on the next tick');
  }
}
