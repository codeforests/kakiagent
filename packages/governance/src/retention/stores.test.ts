import { TENANT_SCOPED_TABLES } from '@kaki/db';
import { describe, expect, it } from 'vitest';
import { DSR_STORES } from '../dsr/stores.js';
import { RETENTION_KEEP_REASONS, RETENTION_STORES } from './stores.js';

describe('RETENTION_STORES (FEAT-059 §5.2, AC-9)', () => {
  it('classifies every tenant-scoped table', () => {
    expect(TENANT_SCOPED_TABLES.filter((t) => !(t in RETENTION_STORES))).toEqual([]);
  });
  it('names no table that does not exist', () => {
    const tables = new Set<string>(TENANT_SCOPED_TABLES);
    expect(Object.keys(RETENTION_STORES).filter((t) => !tables.has(t))).toEqual([]);
  });
  it('keeps a table a data request erases only for a reason listed in D9', () => {
    const erased = Object.entries(DSR_STORES)
      .filter(([, d]) => d.action !== 'keep')
      .map(([t]) => t);
    const kept = erased.filter((t) => RETENTION_STORES[t]!.action === 'keep');
    expect(kept.sort()).toEqual(Object.keys(RETENTION_KEEP_REASONS).sort());
  });
});
