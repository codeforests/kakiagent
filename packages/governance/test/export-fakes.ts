/** In-memory export store and object readers for the export suites (FEAT-062 T3). */
import type { ExportObjectStore, ExportUpload, ObjectReader } from '../src/index.js';

export class MemoryExportStore implements ExportObjectStore {
  /** Completed objects (latest version) by key. */
  readonly objects = new Map<string, Buffer>();
  /** Versions written per key (the bucket is versioned). */
  readonly versions = new Map<string, number>();
  readonly open = new Set<string>();
  readonly aborted: string[] = [];
  /** Throws from the n-th write when set (a failing build). */
  failAfterWrites: number | null = null;
  private writes = 0;

  async startUpload(key: string): Promise<ExportUpload> {
    const chunks: Buffer[] = [];
    this.open.add(key);
    return {
      write: async (chunk) => {
        this.writes += 1;
        if (this.failAfterWrites !== null && this.writes >= this.failAfterWrites)
          throw new Error('s3: write failed');
        chunks.push(Buffer.from(chunk));
      },
      complete: async () => {
        this.open.delete(key);
        this.objects.set(key, Buffer.concat(chunks));
        this.versions.set(key, (this.versions.get(key) ?? 0) + 1);
      },
      abort: async () => {
        this.open.delete(key);
        this.aborted.push(key);
      },
    };
  }
  async abortUploads(prefix: string) {
    for (const k of [...this.open]) if (k.startsWith(prefix)) this.open.delete(k);
  }
  async deleteAllVersions(key: string) {
    this.objects.delete(key);
    this.versions.delete(key);
  }
}

export function memoryReader(objects: Record<string, string | Buffer>): ObjectReader {
  return {
    async open(key) {
      const v = objects[key];
      if (v === undefined) return null;
      const buf = Buffer.from(v);
      return (async function* () {
        // Two chunks, so streaming is exercised.
        yield buf.subarray(0, Math.floor(buf.length / 2));
        yield buf.subarray(Math.floor(buf.length / 2));
      })();
    },
  };
}
