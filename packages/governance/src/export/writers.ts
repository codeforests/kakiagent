import { createHash, type Hash } from 'node:crypto';
import { csvCell } from '../audit-export.js';

/**
 * Cell and line encoders for the export files (FEAT-062 §5.3, D3), pure. CSV is RFC 4180 with
 * a BOM and CRLF, through FEAT-060's `csvCell` (formula guard included); JSON Lines are one
 * object per line with `\n`. Timestamps are ISO-8601 UTC; structured values are JSON.
 */
const enc = new TextEncoder();
export const BOM = '\uFEFF';

/** One database value as CSV cell text. */
export function cellOf(v: unknown): string | number | null {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) return v.toISOString();
  if (typeof v === 'number') return v;
  if (typeof v === 'string') return v;
  if (typeof v === 'boolean' || typeof v === 'bigint') return String(v);
  if (Buffer.isBuffer(v)) return v.toString('base64');
  return JSON.stringify(v);
}

export const csvLine = (cells: readonly (string | number | null)[]) =>
  `${cells.map(csvCell).join(',')}\r\n`;

export const csvHeader = (columns: readonly string[]) => `${BOM}${csvLine([...columns])}`;

export const csvRow = (row: Record<string, unknown>, columns: readonly string[]) =>
  csvLine(columns.map((c) => cellOf(row[c])));

/** JSON with Dates as ISO strings (pg returns timestamptz as Date) and Buffers as base64. */
export function jsonOf(v: unknown, space?: number): string {
  return JSON.stringify(
    v,
    function (this: unknown, _k, val: unknown) {
      if (val && typeof val === 'object' && (val as { type?: string }).type === 'Buffer')
        return Buffer.from((val as { data: number[] }).data).toString('base64');
      return typeof val === 'bigint' ? String(val) : val;
    },
    space,
  );
}

export const jsonLine = (obj: unknown) => `${jsonOf(obj)}\n`;

/** Counts and hashes one ZIP entry's uncompressed bytes as they are written. */
export class EntryStats {
  bytes = 0;
  rows = 0;
  private readonly hash: Hash = createHash('sha256');
  add(chunk: Uint8Array): void {
    this.bytes += chunk.length;
    this.hash.update(chunk);
  }
  digest(): string {
    return this.hash.digest('hex');
  }
}

export const utf8 = (s: string) => enc.encode(s);

/** A safe ZIP path segment for an uploaded name: no separators or control characters. */
export function safeName(name: string | null | undefined): string {
  const s = [...(name ?? '').normalize('NFC')]
    .map((ch) =>
      ch.charCodeAt(0) < 0x20 || ch === '\u007f' || '/\\:*?"<>|'.includes(ch) ? '_' : ch,
    )
    .join('')
    .replace(/_+/g, '_')
    .replace(/^\.+/, '_')
    .trim()
    .slice(0, 100);
  return s || 'file';
}
