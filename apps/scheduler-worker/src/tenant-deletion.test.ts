import type { ZoneDb } from '@kaki/db';
import { describe, expect, it, vi } from 'vitest';
import { tenantDeletionOnce } from './tenant-deletion.js';

const zdb = {} as ZoneDb;
const logger = () => ({ info: vi.fn(), error: vi.fn() });

describe('tenantDeletionOnce (FEAT-010 §5.3; AC-8, AC-10)', () => {
  it('runs the sweep on the given zone and logs counts only', async () => {
    const log = logger();
    const run = vi.fn(async () => ({ claimed: 1, reminded: 2 }));
    await tenantDeletionOnce(zdb, log, run);
    expect(run).toHaveBeenCalledWith(zdb);
    expect(log.info).toHaveBeenCalledWith({ claimed: 1, reminded: 2 }, 'tenant deletion sweep');
  });

  it('stays quiet when nothing is due', async () => {
    const log = logger();
    await tenantDeletionOnce(zdb, log, async () => ({ claimed: 0, reminded: 0 }));
    expect(log.info).not.toHaveBeenCalled();
  });

  it('survives an error and logs it', async () => {
    const log = logger();
    const err = new Error('db down');
    await expect(
      tenantDeletionOnce(zdb, log, async () => {
        throw err;
      }),
    ).resolves.toBeUndefined();
    expect(log.error).toHaveBeenCalledWith({ err }, expect.stringContaining('retrying'));
  });
});
