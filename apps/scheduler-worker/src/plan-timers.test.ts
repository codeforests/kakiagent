import type { ZoneDb } from '@kaki/db';
import { describe, expect, it, vi } from 'vitest';
import { planTimersOnce } from './plan-timers.js';

const zdb = {} as ZoneDb;
const logger = () => ({ info: vi.fn(), error: vi.fn() });

describe('planTimersOnce (FEAT-067 §5.3; AC-4, AC-8)', () => {
  it('runs the sweep on the given zone and logs counts only', async () => {
    const log = logger();
    const run = vi.fn(async () => ({ applied: 1, failed: 0, alerts: 2 }));
    await planTimersOnce(zdb, log, run);
    expect(run).toHaveBeenCalledWith(zdb, expect.any(Function));
    expect(log.info).toHaveBeenCalledWith({ applied: 1, failed: 0, alerts: 2 }, 'plan sweep');
  });

  it('stays quiet when nothing happened', async () => {
    const log = logger();
    await planTimersOnce(zdb, log, async () => ({ applied: 0, failed: 0, alerts: 0 }));
    expect(log.info).not.toHaveBeenCalled();
  });

  it("logs a tenant's failure with its ID and survives a failed run", async () => {
    const log = logger();
    const err = new Error('db down');
    await planTimersOnce(zdb, log, async (_z, onError) => {
      onError(err, 't1');
      return { applied: 0, failed: 1, alerts: 0 };
    });
    expect(log.error).toHaveBeenCalledWith(
      { err, tenantId: 't1' },
      expect.stringContaining('retrying'),
    );
    const log2 = logger();
    await expect(
      planTimersOnce(zdb, log2, async () => {
        throw err;
      }),
    ).resolves.toBeUndefined();
    expect(log2.error).toHaveBeenCalledWith({ err }, expect.stringContaining('retrying'));
  });
});
