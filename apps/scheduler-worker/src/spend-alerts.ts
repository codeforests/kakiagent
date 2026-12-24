import type { ZoneDb } from '@kaki/db';
import { emailOperatorAlerts, sweepSpend } from '@kaki/governance';
import type { Mailer } from '@kaki/platform';

interface Log {
  info(obj: object, msg: string): void;
  warn(obj: object, msg: string): void;
  error(obj: object, msg: string): void;
}

export interface SpendAlertDeps {
  sweep: (zdb: ZoneDb) => Promise<number>;
  email: (
    zdb: ZoneDb,
    mailer: Mailer,
    consoleUrl: string,
  ) => Promise<{ alerts: number; sent: number; failed: number }>;
}

/**
 * One run of the operator alerts tick (GOV-13; FEAT-071 §5.4, D4, D7): the spend sweep raises
 * `spend_spike` alerts, then every new alert (spend and abuse flags) is emailed once to the active
 * operators. Logs counts only (a `spend.spike` warn for CloudWatch) and never throws.
 */
export async function spendAlertsOnce(
  zdb: ZoneDb,
  mailer: Mailer,
  consoleUrl: string,
  logger: Log,
  deps: SpendAlertDeps = { sweep: (z) => sweepSpend(z), email: emailOperatorAlerts },
): Promise<void> {
  try {
    const raised = await deps.sweep(zdb);
    if (raised > 0) logger.warn({ event: 'spend.spike', raised }, 'spend spike alerts raised');
  } catch (err) {
    logger.error({ err }, 'spend sweep failed; retrying on the next tick');
  }
  try {
    const out = await deps.email(zdb, mailer, consoleUrl);
    if (out.failed > 0)
      logger.error(out, 'operator alert emails failed; the console still lists them');
    else if (out.alerts > 0) logger.info(out, 'operator alerts emailed');
  } catch (err) {
    logger.error({ err }, 'operator alert email failed; retrying on the next tick');
  }
}
