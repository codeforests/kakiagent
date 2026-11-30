import { describe, expect, it } from 'vitest';
import { EXPORT_LIMITS, overLimit } from './build.js';
import { effectiveStatus, exportFileName, toTenantExport, type ExportRecord } from './requests.js';
import { cellOf, csvHeader, csvRow, jsonLine, safeName } from './writers.js';

const at = new Date('2026-11-30T02:00:00Z');
const rec = (over: Partial<ExportRecord> = {}): ExportRecord => ({
  id: '7f1c2a8e-3b4d-4e5f-8a9b-0c1d2e3f4a5b',
  status: 'ready',
  step: 'finishing',
  progressDone: null,
  progressTotal: null,
  requestedAt: at,
  requestedBy: '1f1c2a8e-3b4d-4e5f-8a9b-0c1d2e3f4a5b',
  startedAt: at,
  readyAt: at,
  expiresAt: new Date(at.getTime() + 24 * 3600_000),
  bytes: 10,
  counts: null,
  failure: null,
  downloads: 0,
  objectKey: 'exports/t/e/1.zip',
  ...over,
});

describe('too_large guard (D10)', () => {
  it('fails past 60,000 entries or 3.5 GiB, in an entry or in total', () => {
    expect(overLimit({ entries: 60_000, written: 3.5 * 1024 ** 3 }, EXPORT_LIMITS)).toBeNull();
    expect(overLimit({ entries: 60_001, written: 0 }, EXPORT_LIMITS)).toBe('entries');
    expect(overLimit({ entries: 1, written: 3.5 * 1024 ** 3 + 1 }, EXPORT_LIMITS)).toBe('bytes');
    expect(
      overLimit({ entries: 1, written: 0, entryBytes: 3.5 * 1024 ** 3 + 1 }, EXPORT_LIMITS),
    ).toBe('entry bytes');
    expect(EXPORT_LIMITS.maxEntries).toBeLessThan(65_535);
    expect(EXPORT_LIMITS.maxBytes).toBeLessThan(4 * 1024 ** 3);
  });
});

describe('export requests (pure)', () => {
  it('a ready export past its expiry reads as expired; progress only while live', () => {
    expect(effectiveStatus(rec(), at)).toBe('ready');
    expect(effectiveStatus(rec(), new Date(at.getTime() + 24 * 3600_000))).toBe('expired');
    const t = toTenantExport(rec(), null, at);
    expect(t.requestedBy.name).toBe('Former member');
    expect([t.step, t.progress]).toEqual([null, null]);
    const live = toTenantExport(
      rec({ status: 'running', step: 'kb', progressDone: 2, progressTotal: 9 }),
      'Ken',
      at,
    );
    expect([live.step, live.progress, live.requestedBy.name]).toEqual([
      'kb',
      { done: 2, total: 9 },
      'Ken',
    ]);
  });
  it('names the file after the business and the Singapore date', () => {
    expect(exportFileName('Kaki Bakery & Café', new Date('2026-11-30T17:00:00Z'))).toBe(
      'kaki-bakery-cafe-export-2026-12-01.zip',
    );
    expect(exportFileName('面包店', at)).toBe('business-export-2026-11-30.zip');
  });
});

describe('export writers', () => {
  it('encodes cells, CSV and JSON lines', () => {
    expect(cellOf(new Date('2026-11-30T02:00:00Z'))).toBe('2026-11-30T02:00:00.000Z');
    expect(cellOf({ a: [1] })).toBe('{"a":[1]}');
    expect(cellOf(true)).toBe('true');
    expect(cellOf(null)).toBeNull();
    expect(csvHeader(['a', 'b'])).toBe('\uFEFFa,b\r\n');
    expect(csvRow({ a: '=SUM(1)', b: 'x,"y"' }, ['a', 'b'])).toBe(`'=SUM(1),"x,""y"""\r\n`);
    expect(jsonLine({ at: new Date('2026-11-30T02:00:00Z') })).toBe(
      '{"at":"2026-11-30T02:00:00.000Z"}\n',
    );
    expect(safeName('../a/b:c.pdf')).toBe('__a_b_c.pdf');
    expect(safeName('')).toBe('file');
  });
});
