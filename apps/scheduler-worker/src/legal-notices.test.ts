import type { ZoneDb } from '@kaki/db';
import type { Mailer } from '@kaki/platform';
import { describe, expect, it, vi } from 'vitest';
import { legalNoticesOnce } from './legal-notices.js';

const zdb = {} as ZoneDb;
const mailer = {} as Mailer;
const logger = () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() });
const NOW = new Date('2026-12-24T06:00:00Z');

describe('legalNoticesOnce (FEAT-073 §5.4)', () => {
  it('sends with the explicit now and logs counts only', async () => {
    const log = logger();
    const send = vi.fn(async () => ({ notices: 2, sent: 2, retried: 0, failed: 0 }));
    await legalNoticesOnce(zdb, mailer, log, () => NOW, send);
    expect(send).toHaveBeenCalledWith(zdb, mailer, NOW);
    expect(log.info).toHaveBeenCalledWith(
      { notices: 2, sent: 2, retried: 0, failed: 0 },
      'legal notices sent',
    );
  });

  it('logs failures as an error event and never throws', async () => {
    const log = logger();
    await legalNoticesOnce(
      zdb,
      mailer,
      log,
      () => NOW,
      async () => ({
        notices: 1,
        sent: 0,
        retried: 0,
        failed: 1,
      }),
    );
    expect(log.error).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'legal.notice_failed', failed: 1 }),
      expect.any(String),
    );
    await legalNoticesOnce(
      zdb,
      mailer,
      log,
      () => NOW,
      async () => {
        throw new Error('db down');
      },
    );
    expect(log.error).toHaveBeenCalledTimes(2);
  });
});
