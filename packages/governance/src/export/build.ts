import type {
  ExportCounts,
  ExportDeleteJob,
  ExportFailure,
  ExportStep,
  TenantExportJob,
} from '@kaki/contracts';
import { EXPORT_STEPS } from '@kaki/contracts';
import { sql, withTenant, type Tx, type ZoneDb } from '@kaki/db';
import { notify } from '@kaki/platform/notifications';
import { Zip, ZipDeflate, ZipPassThrough } from 'fflate';
import type pg from 'pg';
import { AUDIT_CSV_HEADER, auditCsvRow } from '../audit-export.js';
import { toRecord as auditRecordOf, type RecordRow } from '../audit-read.js';
import { auditCode } from '../payload.js';
import { EXPORT_FORMAT_VERSION, EXPORT_README } from './readme.js';
import { auditExport, EXPORT_TTL_MS } from './requests.js';
import {
  EXPORT_STORES,
  exportColumns,
  exportedStores,
  nestedInto,
  type ExportedStore,
} from './stores.js';
import {
  csvHeader,
  csvRow,
  csvLine,
  EntryStats,
  jsonLine,
  jsonOf,
  safeName,
  utf8,
} from './writers.js';

// ---- Ports (S3 in the ingest-worker, in-memory fakes in tests) -------------------------------

/** One multipart upload; parts are the implementation's (16 MiB in S3). */
export interface ExportUpload {
  write(chunk: Uint8Array): Promise<void>;
  complete(): Promise<void>;
  abort(): Promise<void>;
}

export interface ExportObjectStore {
  startUpload(key: string): Promise<ExportUpload>;
  /** Aborts every unfinished upload under the prefix (an earlier attempt's). */
  abortUploads(prefix: string): Promise<void>;
  /** Deletes every version of the key; a missing key is success. */
  deleteAllVersions(key: string): Promise<void>;
}

/** Reads an object of an existing bucket; null when it doesn't exist. */
export interface ObjectReader {
  open(key: string): Promise<AsyncIterable<Uint8Array> | null>;
}

export interface ExportLog {
  info(obj: object, msg?: string): void;
  warn(obj: object, msg?: string): void;
}

export interface ExportLimits {
  /** D10: fflate writes ZIP32, so stay well under 65,535 entries and 4 GiB. */
  maxEntries: number;
  maxBytes: number;
}
export const EXPORT_LIMITS: ExportLimits = { maxEntries: 60_000, maxBytes: 3.5 * 1024 ** 3 };
export const EXPORT_MAX_ATTEMPTS = 3;
/** Messages per conversation line, then the conversation continues on the next (§5.3). */
export const NESTED_PER_LINE = 5_000;
const FETCH = 1_000;
const FLUSH_BYTES = 1024 * 1024;
const TEXT_CHUNK = 64 * 1024;

export interface ExportDeps {
  /** The export zone (`app_export`). */
  exportDb: ZoneDb;
  store: ExportObjectStore;
  files: { sources: ObjectReader; attachments: ObjectReader };
  now?: () => Date;
  log?: ExportLog;
  limits?: ExportLimits;
  /** Progress is written every this many rows (5,000). */
  progressEvery?: number;
  /** Visibility is extended every this many ms (5 minutes). */
  extendEveryMs?: number;
}

/** What the queue gives the job: an optional visibility extension (platform `queue.ts`). */
export interface ExportMessage {
  extendVisibility?: (seconds: number) => Promise<void>;
}

export type ExportOutcome = 'ready' | 'failed' | 'skipped';

export class ExportTooLarge extends Error {
  constructor(what: string) {
    super(`export: too large (${what})`);
    this.name = 'ExportTooLarge';
  }
}

/** D10's guard (pure): the reason an archive of this size is too large, or null. */
export function overLimit(
  at: { entries: number; written: number; entryBytes?: number },
  limits: ExportLimits,
): 'entries' | 'bytes' | 'entry bytes' | null {
  if (at.entries > limits.maxEntries) return 'entries';
  if (at.written > limits.maxBytes) return 'bytes';
  if ((at.entryBytes ?? 0) > limits.maxBytes) return 'entry bytes';
  return null;
}

export const exportKey = (tenantId: string, exportId: string, attempt: number) =>
  `exports/${tenantId}/${exportId}/${attempt}.zip`;

// ---- The ZIP sink -----------------------------------------------------------------------------

interface FileStats {
  rows: number;
  bytes: number;
  sha256: string;
}

/** Streams fflate's output into the upload, with D10's limits on entries and bytes. */
class ZipSink {
  private readonly zip: Zip;
  private pending: Uint8Array[] = [];
  private pendingBytes = 0;
  private failed: Error | null = null;
  written = 0;
  entries = 0;
  readonly files = new Map<string, FileStats>();

  constructor(
    private readonly upload: ExportUpload,
    private readonly limits: ExportLimits,
  ) {
    this.zip = new Zip((err, data) => {
      if (err) {
        this.failed = err;
        return;
      }
      this.pending.push(data);
      this.pendingBytes += data.length;
      this.written += data.length;
    });
  }

  async flush(force = false): Promise<void> {
    if (this.failed) throw this.failed;
    const over = overLimit(this, this.limits);
    if (over) throw new ExportTooLarge(over);
    if (this.pendingBytes === 0 || (!force && this.pendingBytes < FLUSH_BYTES)) return;
    const chunk = Buffer.concat(this.pending, this.pendingBytes);
    this.pending = [];
    this.pendingBytes = 0;
    await this.upload.write(chunk);
  }

  /** Opens one entry; text is buffered and deflated in 64 KiB pieces. */
  open(path: string, compress = true) {
    this.entries += 1;
    const over = overLimit(this, this.limits);
    if (over) throw new ExportTooLarge(over);
    const file = compress ? new ZipDeflate(path, { level: 6 }) : new ZipPassThrough(path);
    this.zip.add(file);
    const stats = new EntryStats();
    let text = '';
    const pushBytes = async (b: Uint8Array) => {
      stats.add(b);
      const over = overLimit(
        { entries: this.entries, written: this.written, entryBytes: stats.bytes },
        this.limits,
      );
      if (over) throw new ExportTooLarge(over);
      file.push(b, false);
      await this.flush();
    };
    return {
      stats,
      async text(s: string) {
        text += s;
        if (text.length >= TEXT_CHUNK) {
          const t = text;
          text = '';
          await pushBytes(utf8(t));
        }
      },
      bytes: pushBytes,
      close: async (): Promise<FileStats> => {
        if (text) await pushBytes(utf8(text));
        text = '';
        file.push(new Uint8Array(0), true);
        await this.flush();
        const done = { rows: stats.rows, bytes: stats.bytes, sha256: stats.digest() };
        this.files.set(path, done);
        return done;
      },
    };
  }

  async end(): Promise<void> {
    this.zip.end();
    await this.flush(true);
  }
}

// ---- The snapshot reader ----------------------------------------------------------------------

const ident = (s: string) => `"${s.replace(/"/g, '""')}"`;
const list = (cols: readonly string[]) => cols.map(ident).join(', ');

class Snapshot {
  private n = 0;
  constructor(private readonly client: pg.PoolClient) {}

  async *rows(text: string, params: unknown[] = []): AsyncGenerator<Record<string, unknown>> {
    const name = `c${++this.n}`;
    await this.client.query(`declare ${name} no scroll cursor for ${text}`, params);
    try {
      for (;;) {
        const { rows } = await this.client.query(`fetch ${FETCH} from ${name}`);
        for (const r of rows) yield r as Record<string, unknown>;
        if (rows.length < FETCH) break;
      }
    } finally {
      await this.client.query(`close ${name}`);
    }
  }

  async count(text: string): Promise<number> {
    const { rows } = await this.client.query<{ n: string }>(
      `select count(*) as n from (${text}) q`,
    );
    return Number(rows[0]!.n);
  }
}

/** Peeks one row ahead, so a parent can take the children whose key matches it. */
class Peek {
  private next: IteratorResult<Record<string, unknown>> | null = null;
  constructor(private readonly it: AsyncGenerator<Record<string, unknown>>) {}
  async peek() {
    if (!this.next) this.next = await this.it.next();
    return this.next.done ? null : this.next.value;
  }
  async take() {
    const v = await this.peek();
    this.next = null;
    return v;
  }
  async close() {
    await this.it.return(undefined);
  }
}

const selectOf = (table: string, s: ExportedStore) =>
  `select ${list(exportColumns(table))} from ${ident(table)} order by ${list(s.orderBy)}`;

// ---- The job ----------------------------------------------------------------------------------

interface Ctx {
  deps: ExportDeps;
  tenantId: string;
  exportId: string;
  snap: Snapshot;
  sink: ZipSink;
  tableRows: Map<string, number>;
  msg: ExportMessage;
  lastExtend: number;
  step: { name: ExportStep; done: number; total: number; lastWritten: number };
}

async function writeProgress(c: Ctx, force = false) {
  const every = c.deps.progressEvery ?? 5_000;
  if (!force && c.step.done - c.step.lastWritten < every) return;
  c.step.lastWritten = c.step.done;
  await withTenant(c.deps.exportDb, c.tenantId, (tx) =>
    tx.execute(
      sql`update tenant_exports set step = ${c.step.name}, progress_done = ${c.step.done},
            progress_total = ${c.step.total}
          where id = ${c.exportId} and status = 'running'`,
    ),
  );
}

async function tick(c: Ctx, rows = 1) {
  c.step.done += rows;
  await writeProgress(c);
  const every = c.deps.extendEveryMs ?? 300_000;
  if (c.msg.extendVisibility && Date.now() - c.lastExtend >= every) {
    c.lastExtend = Date.now();
    await c.msg.extendVisibility(900);
  }
}

const bump = (c: Ctx, table: string, n = 1) =>
  c.tableRows.set(table, (c.tableRows.get(table) ?? 0) + n);

const memberSql = `select user_id, email, display_name, role, status, approval_rights, joined_at from export_team()`;
const channelSql = `select ${list(exportColumns('channel_connections'))} from channel_connections order by created_at, id`;
const auditSql = `select e.tenant_id, e.seq, e.ts, e.actor_type, e.actor_ref, e.event_type, e.subject_refs,
    e.payload, e.pii_ref, e.pii_commitment, e.prev_hash, e.hash,
    case when e.pii_ref is null then 'none' when p.id is not null then 'kept' else 'erased' end as pii
  from audit_entries e left join audit_pii p on p.tenant_id = e.tenant_id and p.id = e.pii_ref
  order by e.seq`;
const kbFilesSql = `select id, name, file_key as key from kb_sources where file_key is not null order by id`;
const attachmentFilesSql = `select id, name, object_key as key from email_attachments
  where status = 'clean' and object_key is not null order by id`;

/** The SQL whose rows count towards a step's progress total. */
function stepQueries(step: ExportStep): string[] {
  const q: string[] = [];
  for (const [table, s] of exportedStores())
    if (s.step === step)
      q.push(
        table === 'memberships'
          ? memberSql
          : table === 'audit_entries'
            ? auditSql
            : selectOf(table, s),
      );
  if (step === 'settings') q.push(channelSql);
  if (step === 'files') q.push(kbFilesSql, attachmentFilesSql);
  return q;
}

async function startStep(c: Ctx, name: ExportStep) {
  let total = 0;
  for (const q of stepQueries(name)) total += await c.snap.count(q);
  c.step = { name, done: 0, total, lastWritten: 0 };
  await writeProgress(c, true);
}

async function writeJsonFile(c: Ctx, path: string, text: string, single: boolean) {
  const rows: Record<string, unknown>[] = [];
  for await (const r of c.snap.rows(text)) rows.push(r);
  const f = c.sink.open(path);
  f.stats.rows = rows.length;
  await f.text(jsonOf(single ? (rows[0] ?? null) : rows, 2) + '\n');
  await f.close();
  return rows.length;
}

async function writeTable(c: Ctx, table: string, s: ExportedStore, names: Map<string, string>) {
  const path = s.file!;
  if (s.format === 'json') {
    const n = await writeJsonFile(c, path, selectOf(table, s), !!s.single);
    bump(c, table, n);
    await tick(c, n);
    return;
  }
  const f = c.sink.open(path);
  if (s.format === 'csv') {
    if (table === 'audit_entries') {
      await f.text(csvHeader(AUDIT_CSV_HEADER));
      for await (const r of c.snap.rows(auditSql)) {
        await f.text(csvLine(auditCsvRow(auditRecordOf(r as RecordRow), names)));
        f.stats.rows += 1;
        bump(c, table);
        await tick(c);
      }
    } else {
      const text = table === 'memberships' ? memberSql : selectOf(table, s);
      const cols =
        table === 'memberships'
          ? ['user_id', 'email', 'display_name', 'role', 'status', 'approval_rights', 'joined_at']
          : exportColumns(table);
      await f.text(csvHeader(cols));
      for await (const r of c.snap.rows(text)) {
        await f.text(csvRow(r, cols));
        f.stats.rows += 1;
        bump(c, table);
        await tick(c);
      }
    }
    await f.close();
    return;
  }
  // JSON Lines, with the nested tables' rows under each line.
  const children = nestedInto(table);
  const cursors = children.map(([child, cs]) => ({
    child,
    nest: cs.nestIn!,
    peek: new Peek(c.snap.rows(selectOf(child, cs))),
  }));
  try {
    for await (const r of c.snap.rows(selectOf(table, s))) {
      bump(c, table);
      const lines: Record<string, unknown>[] = [];
      // Children whose key sorts before this parent have no parent (never, with the FKs).
      const parts = new Map<string, Record<string, unknown>[][]>();
      for (const cur of cursors) {
        const key = String(r[cur.nest.parentKey]);
        const chunks: Record<string, unknown>[][] = [[]];
        for (;;) {
          const next = await cur.peek.peek();
          if (!next) break;
          const k = String(next[cur.nest.childKey]);
          if (k < key) {
            await cur.peek.take();
            continue;
          }
          if (k !== key) break;
          if (chunks.at(-1)!.length === NESTED_PER_LINE) chunks.push([]);
          chunks.at(-1)!.push((await cur.peek.take())!);
          bump(c, cur.child);
          await tick(c);
        }
        parts.set(cur.nest.as, chunks);
      }
      const n = Math.max(1, ...[...parts.values()].map((p) => p.length));
      for (let i = 0; i < n; i++) {
        const line: Record<string, unknown> = { ...r };
        if (table === 'conversations') line.part = i + 1;
        for (const [as, chunks] of parts) line[as] = chunks[i] ?? [];
        lines.push(line);
      }
      for (const l of lines) {
        await f.text(jsonLine(l));
        f.stats.rows += 1;
      }
      await tick(c);
    }
  } finally {
    for (const cur of cursors) await cur.peek.close();
  }
  await f.close();
}

async function writeFiles(c: Ctx, missing: { kind: string; id: string }[]) {
  const sets = [
    { kind: 'kb', sql: kbFilesSql, reader: c.deps.files.sources },
    { kind: 'attachments', sql: attachmentFilesSql, reader: c.deps.files.attachments },
  ];
  let written = 0;
  for (const set of sets)
    for await (const r of c.snap.rows(set.sql)) {
      const id = String(r.id);
      const body = await set.reader.open(String(r.key));
      if (!body) {
        missing.push({ kind: set.kind, id });
      } else {
        const f = c.sink.open(
          `files/${set.kind}/${id}-${safeName(r.name as string | null)}`,
          false,
        );
        for await (const chunk of body) {
          await f.bytes(chunk);
          await tick(c, 0);
        }
        f.stats.rows = 1;
        await f.close();
        written += 1;
      }
      await tick(c);
    }
  return written;
}

function countsOf(c: Ctx, files: number): ExportCounts {
  const n = (t: string) => c.tableRows.get(t) ?? 0;
  return {
    facts: n('facts'),
    sources: n('kb_sources'),
    conversations: n('conversations'),
    messages: n('messages'),
    attachments: n('email_attachments'),
    contacts: n('contacts'),
    leads: n('leads'),
    consents: n('consents'),
    auditEntries: n('audit_entries'),
    files,
  };
}

/** The requester, if still a member (an alert row needs a membership). */
async function stillMember(tx: Tx, userId: string): Promise<string[]> {
  const { rows } = await tx.execute(
    sql`select 1 from memberships where user_id = ${userId} and status = 'active'`,
  );
  return rows.length > 0 ? [userId] : [];
}

/** Marks the export failed, alerts the requester and audits it, in one transaction (D8). */
async function failExport(
  deps: ExportDeps,
  job: TenantExportJob,
  failure: ExportFailure,
  now: Date,
): Promise<void> {
  await withTenant(deps.exportDb, job.tenantId, async (tx: Tx) => {
    const { rows } = await tx.execute<{ requested_by: string }>(
      sql`update tenant_exports set status = 'failed', failure = ${failure}, failed_at = ${now.toISOString()}
          where id = ${job.exportId} and status in ('queued', 'running')
          returning requested_by`,
    );
    if (!rows[0]) return;
    await notify(tx, {
      tenantId: job.tenantId,
      kind: 'export_failed',
      recipients: await stillMember(tx, rows[0].requested_by),
      subject: { type: 'export', id: job.exportId },
      dedupeKey: `export_failed:${job.exportId}`,
    });
    await auditExport(tx, job.tenantId, {
      event: 'failed',
      exportId: job.exportId,
      actor: { type: 'system' },
      payload: { failure: auditCode(failure) },
    });
  });
}

/**
 * Builds one tenant's export (GOV-12; FEAT-062 §5.3): claims the row, reads every exported
 * table in one REPEATABLE READ snapshot (D9) into a streamed ZIP with the files, a manifest and
 * the README, uploads it, then marks it ready with the alert and the audit entry in one
 * transaction. Idempotent on redelivery; any other error rethrows for SQS to retry (D8).
 */
export async function runTenantExport(
  deps: ExportDeps,
  job: TenantExportJob,
  msg: ExportMessage = {},
): Promise<ExportOutcome> {
  const now = deps.now ?? (() => new Date());
  const log = deps.log;
  // 1. Claim.
  const attempt = await withTenant(deps.exportDb, job.tenantId, async (tx) => {
    const { rows } = await tx.execute<{ attempt: number }>(
      sql`update tenant_exports set status = 'running', attempt = attempt + 1,
            started_at = coalesce(started_at, ${now().toISOString()}::timestamptz)
          where id = ${job.exportId} and status in ('queued', 'running')
          returning attempt`,
    );
    return rows[0]?.attempt ?? null;
  });
  if (attempt === null) {
    log?.info({ exportId: job.exportId }, 'export: nothing to build');
    return 'skipped';
  }
  if (attempt > EXPORT_MAX_ATTEMPTS) {
    await failExport(deps, job, 'internal', now());
    log?.warn({ exportId: job.exportId, attempt }, 'export: failed after retries');
    return 'failed';
  }

  // 2. Upload.
  const prefix = `exports/${job.tenantId}/${job.exportId}/`;
  await deps.store.abortUploads(prefix);
  const key = exportKey(job.tenantId, job.exportId, attempt);
  const upload = await deps.store.startUpload(key);
  const sink = new ZipSink(upload, deps.limits ?? EXPORT_LIMITS);
  const client = await deps.exportDb.pool.connect();
  const started = Date.now();
  let counts: ExportCounts;
  try {
    // 3. Read, in one snapshot.
    await client.query('begin isolation level repeatable read read only');
    await client.query(`select set_config('app.tenant_id', $1, true)`, [job.tenantId]);
    const snapshotAt = (
      await client.query<{ now: Date }>('select now() as now')
    ).rows[0]!.now.toISOString();
    const c: Ctx = {
      deps,
      tenantId: job.tenantId,
      exportId: job.exportId,
      snap: new Snapshot(client),
      sink,
      tableRows: new Map(),
      msg,
      lastExtend: Date.now(),
      step: { name: 'settings', done: 0, total: 0, lastWritten: 0 },
    };
    const names = new Map<string, string>();
    for await (const m of c.snap.rows(memberSql))
      names.set(
        String(m.user_id),
        (m.display_name as string | null) ?? String(m.email).split('@')[0]!,
      );

    for (const step of EXPORT_STEPS) {
      if (step === 'files' || step === 'finishing') continue;
      await startStep(c, step);
      for (const [table, s] of exportedStores())
        if (s.step === step && !s.nestIn) await writeTable(c, table, s, names);
      if (step === 'settings') {
        const n = await writeJsonFile(c, 'settings/channels.json', channelSql, false);
        await tick(c, n);
      }
    }
    // 4. Files.
    await startStep(c, 'files');
    const missingFiles: { kind: string; id: string }[] = [];
    const files = await writeFiles(c, missingFiles);
    await client.query('commit');

    // 5. Finish.
    await startStep(c, 'finishing');
    const businessRows = await withTenant(deps.exportDb, job.tenantId, (tx) =>
      tx.execute<{ name: string }>(sql`select name from tenants where id = ${job.tenantId}`),
    );
    counts = countsOf(c, files);
    const manifest = {
      formatVersion: EXPORT_FORMAT_VERSION,
      business: businessRows.rows[0]?.name ?? null,
      tenantId: job.tenantId,
      exportId: job.exportId,
      generatedAt: now().toISOString(),
      snapshotAt,
      files: Object.fromEntries(
        [...sink.files].map(([p, f]) => [p, { rows: f.rows, bytes: f.bytes, sha256: f.sha256 }]),
      ),
      missingFiles,
      counts,
    };
    const m = sink.open('manifest.json');
    await m.text(jsonOf(manifest, 2) + '\n');
    await m.close();
    const readme = sink.open('README.md');
    await readme.text(EXPORT_README);
    await readme.close();
    await sink.end();
    await upload.complete();
  } catch (err) {
    await client.query('rollback').catch(() => undefined);
    await upload.abort().catch(() => undefined);
    if (err instanceof ExportTooLarge) {
      await failExport(deps, job, 'too_large', now());
      log?.warn(
        { exportId: job.exportId, entries: sink.entries, bytes: sink.written },
        'export: too large',
      );
      return 'failed';
    }
    throw err;
  } finally {
    client.release();
  }

  // Ready: the alert and the audit entry commit with the status (AC-5, AC-8).
  const readyAt = now();
  const done = await withTenant(deps.exportDb, job.tenantId, async (tx) => {
    const { rows } = await tx.execute<{ requested_by: string }>(
      sql`update tenant_exports set status = 'ready', step = 'finishing', progress_done = null,
            progress_total = null, ready_at = ${readyAt.toISOString()},
            expires_at = ${new Date(readyAt.getTime() + EXPORT_TTL_MS).toISOString()},
            object_key = ${key}, bytes = ${sink.written}, counts = ${JSON.stringify(counts)}::jsonb
          where id = ${job.exportId} and status = 'running' and attempt = ${attempt}
          returning requested_by`,
    );
    if (!rows[0]) return false;
    await notify(tx, {
      tenantId: job.tenantId,
      kind: 'export_ready',
      recipients: await stillMember(tx, rows[0].requested_by),
      subject: { type: 'export', id: job.exportId },
      dedupeKey: `export_ready:${job.exportId}`,
    });
    await auditExport(tx, job.tenantId, {
      event: 'completed',
      exportId: job.exportId,
      actor: { type: 'system' },
      payload: { ...counts, bytes: sink.written },
    });
    return true;
  });
  const seconds = (Date.now() - started) / 1000;
  log?.info(
    {
      exportId: job.exportId,
      attempt,
      bytes: sink.written,
      entries: sink.entries,
      seconds,
      superseded: !done,
    },
    'export: built',
  );
  if (!done) {
    // The sweep timed it out meanwhile: the file is orphaned, so remove it now.
    await deps.store.deleteAllVersions(key);
    return 'skipped';
  }
  return 'ready';
}

/** Deletes an expired export's file, every version (D12); a missing key is success. */
export async function deleteExportObject(
  store: ExportObjectStore,
  job: ExportDeleteJob,
): Promise<void> {
  if (!job.key.startsWith(`exports/${job.tenantId}/${job.exportId}/`))
    throw new Error('export_delete: key outside the export prefix');
  await store.deleteAllVersions(job.key);
}

/** Every file path the registry writes (for tests and the README check). */
export const exportFilePaths = (): string[] => [
  ...exportedStores()
    .map(([, s]) => s.file)
    .filter((f): f is string => !!f),
  'settings/channels.json',
];
export { EXPORT_STORES };
