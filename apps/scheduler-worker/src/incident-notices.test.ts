import type { ZoneDb } from '@kaki/db';
import type { Mailer } from '@kaki/platform';
import { describe, expect, it, vi } from 'vitest';
import { incidentNoticesOnce } from './incident-notices.js';

const zdb = {} as ZoneDb;
const mailer = {} as Mailer;
const logger = () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() });
const NOW = new Date('2026-12-24T06:00:00Z');

describe('incidentNoticesOnce (FEAT-072 §5.4)', () => {
  it('sends, then sweeps, with the same explicit now, and logs counts only', async () => {
    const log = logger();
    const send = vi.fn(async () => ({ notices: 2, sent: 2, retried: 0, failed: 0 }));
    const sweep = vi.fn(async () => 1);
    await incidentNoticesOnce(zdb, mailer, log, () => NOW, { send, sweep });
    expect(send).toHaveBeenCalledWith(zdb, mailer, NOW);
    expect(sweep).toHaveBeenCalledWith(zdb, NOW);
    expect(log.info).toHaveBeenCalledWith(
      { notices: 2, sent: 2, retried: 0, failed: 0 },
      'incident notices sent',
    );
    expect(log.warn).toHaveBeenCalledWith(
      { event: 'incident.notice_due', raised: 1 },
      expect.any(String),
    );
  });

  it('logs a failure as an error event and never throws', async () => {
    const log = logger();
    await incidentNoticesOnce(zdb, mailer, log, () => NOW, {
      send: async () => ({ notices: 1, sent: 0, retried: 0, failed: 1 }),
      sweep: async () => {
        throw new Error('db down');
      },
    });
    expect(log.error).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'incident.notice_failed', failed: 1 }),
      expect.any(String),
    );
    expect(log.error).toHaveBeenCalledTimes(2);
  });
});
