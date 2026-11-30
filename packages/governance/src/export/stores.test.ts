import { EXPORT_STEPS } from '@kaki/contracts';
import { getTableColumns, schema, TENANT_SCOPED_TABLES } from '@kaki/db';
import { describe, expect, it } from 'vitest';
import { EXPORT_STORES, exportedStores } from './stores.js';

const NAME = Symbol.for('drizzle:Name');
/** Column names per table, from the Drizzle schema. */
const columnsOf = new Map<string, Set<string>>();
for (const v of Object.values(schema) as unknown[]) {
  if (v && typeof v === 'object' && NAME in v) {
    const table = v as Parameters<typeof getTableColumns>[0] & { [NAME]: string };
    columnsOf.set(
      table[NAME],
      new Set(Object.values(getTableColumns(table)).map((c) => (c as { name: string }).name)),
    );
  }
}

describe('EXPORT_STORES (FEAT-062 §5.2, AC-10)', () => {
  it('classifies every tenant-scoped table and names no other', () => {
    expect(TENANT_SCOPED_TABLES.filter((t) => !(t in EXPORT_STORES))).toEqual([]);
    const tables = new Set<string>(TENANT_SCOPED_TABLES);
    expect(Object.keys(EXPORT_STORES).filter((t) => !tables.has(t))).toEqual([]);
  });

  it('omits, orders by and shows only columns the tables have', () => {
    for (const [table, s] of Object.entries(EXPORT_STORES)) {
      const cols = columnsOf.get(table);
      expect(cols, table).toBeDefined();
      const named =
        s.kind === 'export'
          ? [...(s.omit ?? []), ...s.orderBy, ...(s.nestIn ? [s.nestIn.childKey] : [])]
          : (s.columns ?? []);
      expect(
        named.filter((c) => !cols!.has(c)),
        table,
      ).toEqual([]);
    }
  });

  it('every exported table has a file or a parent, in step order, with unique paths', () => {
    const files = new Set<string>();
    let step = 0;
    for (const [table, s] of exportedStores()) {
      const i = EXPORT_STEPS.indexOf(s.step);
      expect(i, table).toBeGreaterThanOrEqual(step);
      step = i;
      if (s.nestIn) {
        expect(s.file, table).toBeUndefined();
        expect(EXPORT_STORES[s.nestIn.table]?.kind, table).toBe('export');
        expect(columnsOf.get(s.nestIn.table)?.has(s.nestIn.parentKey), table).toBe(true);
      } else {
        expect(s.file && s.format, table).toBeTruthy();
        expect(files.has(s.file!), s.file).toBe(false);
        files.add(s.file!);
        expect(s.file!.endsWith(`.${s.format}`), s.file).toBe(true);
      }
    }
  });

  it('never exports secrets, token hashes or embeddings (D4)', () => {
    const risky = /ciphertext|secret|token_hash|code_hash|embedding|salt|upload_key/;
    for (const [table, s] of exportedStores()) {
      const leaked = [...columnsOf.get(table)!].filter(
        (c) => risky.test(c) && !(s.omit ?? []).includes(c),
      );
      expect(leaked, table).toEqual([]);
    }
    for (const t of ['audit_pii', 'kb_chunks', 'channel_connections', 'telegram_settings'])
      expect(EXPORT_STORES[t]?.kind, t).toBe('omit');
  });
});
