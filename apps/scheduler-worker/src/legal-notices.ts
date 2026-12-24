import type { ZoneDb } from '@kaki/db';
import { sendLegalNotices, type LegalSendResult } from '@kaki/governance';
import type { Mailer } from '@kaki/platform';

interface Log {
  info(obj: object, msg: string): void;
  warn(obj: object, msg: string): void;
  error(obj: object, msg: string): void;
}

export type LegalSend = (zdb: ZoneDb, mailer: Mailer, now: Date) => Promise<LegalSendResult>;

/**
 * One run of the legal notice tick (GOV-07; FEAT-073 §5.4): sends queued notices of new terms
 * and sub-processor versions, and withdrawals. Logs counts only and never throws.
 */
export async function legalNoticesOnce(
  zdb: ZoneDb,
  mailer: Mailer,
  logger: Log,
  now: () => Date = () => new Date(),
  send: LegalSend = sendLegalNotices,
): Promise<void> {
  try {
    const out = await send(zdb, mailer, now());
    if (out.failed > 0)
      logger.error({ event: 'legal.notice_failed', ...out }, 'legal notices failed for 24 h');
    else if (out.retried > 0) logger.warn(out, 'legal notices will retry');
    else if (out.sent > 0) logger.info(out, 'legal notices sent');
  } catch (err) {
    logger.error({ err }, 'legal notice send failed; retrying on the next tick');
  }
}
