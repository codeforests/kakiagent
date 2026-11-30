import type { ZoneDb } from '@kaki/db';
import { describe, expect, it, vi } from 'vitest';
import { exportSweepOnce } from './export-sweep.js';

const zdb = {} as ZoneDb;
const logger = () => ({ info: vi.fn(), error: vi.fn() });

describe('exportSweepOnce (FEAT-062 §5.4; AC-6, AC-7)', () => {
  it('runs the sweep on the given zone and logs counts only', async () => {
    const log = logger();
    const run = vi.fn(async () => ({ expired: 2, timedOut: 1 }));
    await exportSweepOnce(zdb, log, run);
    expect(run).toHaveBeenCalledWith(zdb);
    expect(log.info).toHaveBeenCalledWith({ expired: 2, timedOut: 1 }, 'export sweep');
  });

  it('stays quiet when nothing is due', async () => {
    const log = logger();
    await exportSweepOnce(zdb, log, async () => ({ expired: 0, timedOut: 0 }));
    expect(log.info).not.toHaveBeenCalled();
  });

  it('survives an error and logs it', async () => {
    const log = logger();
    const err = new Error('db down');
    await expect(
      exportSweepOnce(zdb, log, async () => {
        throw err;
      }),
    ).resolves.toBeUndefined();
    expect(log.error).toHaveBeenCalledWith({ err }, expect.stringContaining('retrying'));
  });
});
