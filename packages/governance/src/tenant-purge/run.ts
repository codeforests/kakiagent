import { gzipSync } from 'node:zlib';
import type { TenantPurgeJob } from '@kaki/contracts';
import { sql, type ZoneDb } from '@kaki/db';
import type { ChainEntry } from '../chain.js';
import { ChainVerifier } from '../verify.js';
import {
  TENANT_OBJECT_PREFIXES,
  type ArchiveStore,
  type ObjectPurgeStore,
  type TenantBucket,
} from './stores.js';

/** The archive stays 12 months after the purge (architecture Q5), then expires (lifecycle). */
export const ARCHIVE_RETENTION_DAYS = 365;
const PAGE = 1000;
const MAX_ROUNDS = 3;
const SEQ_DIGITS = 20;

export interface TenantPurgeDeps {
  /** The ingest zone: the only role with EXECUTE on the purge functions. */
  zdb: ZoneDb;
  archive: ArchiveStore;
  objects: ObjectPurgeStore;
  now?: () => Date;
}

export type TenantPurgeOutcome =
  | { status: 'purged'; rows: Record<string, number>; objects: Record<string, number> }
  | { status: 'already_purged' }
  | { status: 'not_claimed' };

interface ChainRow extends Record<string, unknown> {
  seq: string | number;
  ts: Date | string;
  actor_type: string;
  actor_ref: string | null;
  event_type: string;
  subject_refs: string[];
  payload: unknown;
  pii_ref: string | null;
  pii_commitment: string | null;
  prev_hash: string;
  hash: string;
}

const sqlState = (e: unknown): string | undefined =>
  (e as { cause?: { code?: string } }).cause?.code ?? (e as { code?: string }).code;

class Stop extends Error {
  constructor(readonly outcome: TenantPurgeOutcome) {
    super(outcome.status);
  }
}

/** `KT002` already purged and `KT000` not claimed end the job quietly; anything else rethrows. */
function stopOn(e: unknown): never {
  const code = sqlState(e);
  if (code === 'KT002') throw new Stop({ status: 'already_purged' });
  if (code === 'KT000') throw new Stop({ status: 'not_claimed' });
  throw e;
}

export const archiveKey = (tenantId: string, seq: number, hash: string) =>
  `archive/${tenantId}/chain-${String(seq).padStart(SEQ_DIGITS, '0')}-${hash || 'empty'}.jsonl.gz`;

/**
 * Step 1 (§5.3): pages the whole chain through `tenant_purge_chain()` into gzipped JSONL,
 * recomputing every hash and link on the way (`chainOk`). Entries carry no PII (ADR-014);
 * `audit_pii` is never read.
 */
async function archiveChain(deps: TenantPurgeDeps, tenantId: string) {
  const v = new ChainVerifier(tenantId, []);
  const lines: string[] = [];
  let after = 0;
  let head = { seq: 0, hash: '' };
  for (;;) {
    const { rows } = await deps.zdb.db
      .execute<ChainRow>(sql`select * from tenant_purge_chain(${tenantId}, ${after}, ${PAGE})`)
      .catch(stopOn);
    const entries: ChainEntry[] = rows.map((r) => ({
      tenantId,
      seq: Number(r.seq),
      ts: new Date(r.ts).toISOString(),
      actorType: r.actor_type,
      actorRef: r.actor_ref,
      eventType: r.event_type,
      subjectRefs: r.subject_refs,
      payload: r.payload,
      piiRef: r.pii_ref,
      piiCommitment: r.pii_commitment,
      prevHash: r.prev_hash,
      hash: r.hash,
    }));
    v.feed(entries);
    for (const e of entries) lines.push(JSON.stringify(e));
    const last = entries.at(-1);
    if (last) head = { seq: last.seq, hash: last.hash };
    if (rows.length < PAGE) break;
    after = head.seq;
  }
  const key = archiveKey(tenantId, head.seq, head.hash);
  if (!(await deps.archive.exists(key))) {
    const now = deps.now?.() ?? new Date();
    const retainUntil = new Date(now.getTime() + ARCHIVE_RETENTION_DAYS * 86_400_000);
    const body = gzipSync(Buffer.from(lines.length ? `${lines.join('\n')}\n` : ''));
    await deps.archive.put(key, body, retainUntil);
  }
  return { key, head, chainOk: v.result().ok };
}

/** Step 2: every object under the tenant's prefixes in the four data buckets. */
async function deleteObjects(deps: TenantPurgeDeps, tenantId: string) {
  const counts: Record<string, number> = {};
  for (const [bucket, prefixes] of Object.entries(TENANT_OBJECT_PREFIXES)) {
    let n = 0;
    for (const p of prefixes) {
      n += await deps.objects.deletePrefix(bucket as TenantBucket, `${p}${tenantId}/`);
    }
    counts[bucket] = n;
  }
  return counts;
}

/**
 * The ingest-worker's `tenant_purge` job (AUTH-07, UC-08 4; FEAT-010 §5.3, AC-8): archive the
 * chain, delete the files, then delete every tenant row in one transaction through
 * `tenant_purge()`. Every step is idempotent, so a redelivered job starts again from the top;
 * a chain that moved between the archive and the delete (`KT001`) is archived again.
 */
export async function runTenantPurge(
  deps: TenantPurgeDeps,
  job: Pick<TenantPurgeJob, 'tenantId'>,
): Promise<TenantPurgeOutcome> {
  const { tenantId } = job;
  try {
    for (let round = 1; ; round++) {
      const archived = await archiveChain(deps, tenantId);
      const objects = await deleteObjects(deps, tenantId);
      try {
        const rows = await deps.zdb.db.transaction(async (tx) => {
          const { rows: out } = await tx.execute<{ c: Record<string, number> }>(
            sql`select tenant_purge(${tenantId}, ${archived.head.seq}, ${archived.head.hash},
                                    ${archived.key}, ${JSON.stringify(objects)}::jsonb,
                                    ${archived.chainOk}) as c`,
          );
          return out[0]!.c;
        });
        return { status: 'purged', rows, objects };
      } catch (e) {
        if (sqlState(e) === 'KT001' && round < MAX_ROUNDS) continue;
        stopOn(e);
      }
    }
  } catch (e) {
    if (e instanceof Stop) return e.outcome;
    throw e;
  }
}
