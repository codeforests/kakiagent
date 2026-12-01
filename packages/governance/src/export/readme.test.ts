import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { EXPORT_README } from './readme.js';
import { exportedStores } from './stores.js';

const DOC = new URL('../../../../docs/operations/tenant-export-format.md', import.meta.url);

describe('export README (FEAT-062 §5.3, AC-3)', () => {
  it('is the operations doc, word for word', () => {
    expect(EXPORT_README).toBe(readFileSync(DOC, 'utf8'));
  });
  it('lists every file the registry writes', () => {
    const files = exportedStores()
      .map(([, s]) => s.file)
      .filter((f): f is string => !!f);
    expect(files.filter((f) => !EXPORT_README.includes(`\`${f}\``))).toEqual([]);
    for (const f of ['manifest.json', 'settings/channels.json', 'files/kb/', 'files/attachments/'])
      expect(EXPORT_README).toContain(f);
  });
});
