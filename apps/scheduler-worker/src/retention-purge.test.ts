import type { ZoneDb } from '@kaki/db';
import type { TenantPurge } from '@kaki/governance';
import { describe, expect, it, vi } from 'vitest';
import { retentionPurgeOnce } from './retention-purge.js';

const zdb = {} as ZoneDb;
const logger = () => ({ info: vi.fn(), error: vi.fn() });
const opts = { batch: 200, maxBatches: 25 };
const counts = { conversations: 3, messages: 9, attachments: 1, leads: 1, contacts: 2 };

describe('retentionPurgeOnce (FEAT-059 §5.4)', () => {
  it('runs the purge with the batch settings and logs counts per tenant only', async () => {
    const log = logger();
    const result: TenantPurge[] = [
      { tenantId: 't1', counts, objects: 1, batches: 1, complete: true },
      { tenantId: 't2', counts, objects: 0, batches: 25, complete: false, error: true },
    ];
    const run = vi.fn(async () => result);
    await retentionPurgeOnce(zdb, log, opts, run);
    expect(run).toHaveBeenCalledWith(zdb, opts);
    expect(log.info).toHaveBeenCalledWith(
      { tenantId: 't1', batches: 1, complete: true, ...counts },
      'retention purge',
    );
    expect(log.error).toHaveBeenCalledWith(
      { tenantId: 't2', batches: 25, ...counts },
      expect.stringContaining('retrying'),
    );
    for (const [obj] of [...log.info.mock.calls, ...log.error.mock.calls])
      expect(Object.values(obj as object).every((v) => typeof v !== 'object')).toBe(true);
  });

  it('stays quiet when no tenant is due', async () => {
    const log = logger();
    await retentionPurgeOnce(zdb, log, opts, async () => []);
    expect(log.info).not.toHaveBeenCalled();
  });

  it('never throws', async () => {
    const log = logger();
    const err = new Error('db down');
    await expect(
      retentionPurgeOnce(zdb, log, opts, async () => {
        throw err;
      }),
    ).resolves.toBeUndefined();
    expect(log.error).toHaveBeenCalledWith({ err }, expect.stringContaining('retrying'));
  });
});
