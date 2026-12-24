import type { ZoneDb } from '@kaki/db';
import { sendIncidentNotices, sweepIncidentDue, type IncidentSendResult } from '@kaki/governance';
import type { Mailer } from '@kaki/platform';

interface Log {
  info(obj: object, msg: string): void;
  warn(obj: object, msg: string): void;
  error(obj: object, msg: string): void;
}

export interface IncidentNoticeDeps {
  send: (zdb: ZoneDb, mailer: Mailer, now: Date) => Promise<IncidentSendResult>;
  sweep: (zdb: ZoneDb, now: Date) => Promise<number>;
}

/**
 * One run of the incident tick (GOV-10; FEAT-072 §5.4): sends queued tenant notices, then
 * raises `incident_notice_due` alerts for affected tenants 12 h past confirmation with no sent
 * notice (the hourly operator alert email sends them). Logs counts only and never throws.
 */
export async function incidentNoticesOnce(
  zdb: ZoneDb,
  mailer: Mailer,
  logger: Log,
  now: () => Date = () => new Date(),
  deps: IncidentNoticeDeps = { send: sendIncidentNotices, sweep: sweepIncidentDue },
): Promise<void> {
  try {
    const out = await deps.send(zdb, mailer, now());
    if (out.failed > 0)
      logger.error({ event: 'incident.notice_failed', ...out }, 'incident notices failed for 24 h');
    else if (out.retried > 0) logger.warn(out, 'incident notices will retry');
    else if (out.sent > 0) logger.info(out, 'incident notices sent');
  } catch (err) {
    logger.error({ err }, 'incident notice send failed; retrying on the next tick');
  }
  try {
    const raised = await deps.sweep(zdb, now());
    if (raised > 0)
      logger.warn({ event: 'incident.notice_due', raised }, 'incident notice due alerts raised');
  } catch (err) {
    logger.error({ err }, 'incident due sweep failed; retrying on the next tick');
  }
}
