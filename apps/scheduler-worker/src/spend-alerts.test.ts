import type { ZoneDb } from '@kaki/db';
import type { Mailer } from '@kaki/platform';
import { describe, expect, it, vi } from 'vitest';
import { spendAlertsOnce } from './spend-alerts.js';

const zdb = {} as ZoneDb;
const mailer = {} as Mailer;
const logger = () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() });

describe('spendAlertsOnce (FEAT-071 §5.4; AC-6, AC-7)', () => {
  it('sweeps, then emails, and logs counts only', async () => {
    const log = logger();
    const sweep = vi.fn(async () => 2);
    const email = vi.fn(async () => ({ alerts: 3, sent: 6, failed: 0 }));
    await spendAlertsOnce(zdb, mailer, 'http://c', log, { sweep, email });
    expect(sweep).toHaveBeenCalledWith(zdb);
    expect(email).toHaveBeenCalledWith(zdb, mailer, 'http://c');
    expect(log.warn).toHaveBeenCalledWith({ event: 'spend.spike', raised: 2 }, expect.any(String));
    expect(log.info).toHaveBeenCalledWith(
      { alerts: 3, sent: 6, failed: 0 },
      'operator alerts emailed',
    );
  });

  it('stays quiet when nothing happened', async () => {
    const log = logger();
    await spendAlertsOnce(zdb, mailer, 'http://c', log, {
      sweep: async () => 0,
      email: async () => ({ alerts: 0, sent: 0, failed: 0 }),
    });
    expect(log.info).not.toHaveBeenCalled();
    expect(log.warn).not.toHaveBeenCalled();
  });

  it('a failed sweep still emails; errors are logged, never thrown', async () => {
    const log = logger();
    const email = vi.fn(async () => ({ alerts: 1, sent: 0, failed: 2 }));
    await expect(
      spendAlertsOnce(zdb, mailer, 'http://c', log, {
        sweep: async () => {
          throw new Error('db down');
        },
        email,
      }),
    ).resolves.toBeUndefined();
    expect(email).toHaveBeenCalled();
    expect(log.error).toHaveBeenCalledTimes(2);
  });
});
