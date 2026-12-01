/**
 * The tenant purge end to end (FEAT-010 T5, §5.3, D14; AC-8, AC-9, AC-10): the timer claims a
 * due tenant once and reminds once; the job archives the chain to the Object Lock bucket,
 * deletes the tenant's files and every row with a `tenant_id` (the catalogue test), survives a
 * failure at each step and a chain that moved, and leaves the other tenant untouched.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import {
  CreateBucketCommand,
  GetObjectCommand,
  HeadObjectCommand,
  type BucketLocationConstraint,
  ListObjectsV2Command,
  PutObjectCommand,
} from '@aws-sdk/client-s3';
import { withTenant } from '@kaki/db';
import { startTestDatabase, TENANT_A, TENANT_B, type TestDatabase } from '@kaki/db/testing';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { audit, ChainVerifier, verifyChain, type ChainEntry } from '../src/index.js';
import {
  createS3ArchiveStore,
  createS3ObjectPurgeStore,
  runTenantPurge,
  sweepTenantDeletions,
  TENANT_OBJECT_PREFIXES,
  type ArchiveStore,
  type ObjectPurgeStore,
  type TenantBucket,
} from '../src/tenant-purge/index.js';
import { seedSubject } from './dsr-seed.js';
import { startTestS3, type TestS3 } from './s3.js';

let tdb: TestDatabase;
let ts3: TestS3;
let owner: pg.Client;
let auditBucket: string;
let buckets: Record<TenantBucket, string>;
let archive: ArchiveStore;
let objects: ObjectPurgeStore;

const q = <T extends pg.QueryResultRow = Record<string, unknown>>(s: string, a: unknown[] = []) =>
  owner.query<T>(s, a);
const deps = (o: Partial<{ archive: ArchiveStore; objects: ObjectPurgeStore }> = {}) => ({
  zdb: tdb.zone('ingest'),
  archive: o.archive ?? archive,
  objects: o.objects ?? objects,
});

/** Every base table with a `tenant_id` column, except the deletion record itself. */
async function tenantTables(): Promise<string[]> {
  const { rows } = await q<{ table_name: string }>(
    `select c.table_name from information_schema.columns c
       join information_schema.tables t
         on t.table_schema = c.table_schema and t.table_name = c.table_name
      where c.table_schema = 'public' and c.column_name = 'tenant_id'
        and t.table_type = 'BASE TABLE' and c.table_name <> 'tenant_deletions'
      order by 1`,
  );
  return rows.map((r) => r.table_name);
}
async function counts(t: string): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const table of await tenantTables()) {
    const { rows } = await q<{ n: number }>(
      `select count(*)::int as n from ${table} where tenant_id = $1`,
      [t],
    );
    out[table] = rows[0]!.n;
  }
  out.tenants = (
    await q<{ n: number }>(`select count(*)::int as n from tenants where id = $1`, [t])
  ).rows[0]!.n;
  return out;
}
async function keysUnder(bucket: string, prefix: string): Promise<string[]> {
  const out = await ts3.s3.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix }));
  return (out.Contents ?? []).map((o) => o.Key!);
}
async function putTenantObjects(t: string) {
  for (const [bucket, prefixes] of Object.entries(TENANT_OBJECT_PREFIXES)) {
    for (const p of prefixes) {
      for (const n of [1, 2]) {
        await ts3.s3.send(
          new PutObjectCommand({
            Bucket: buckets[bucket as TenantBucket],
            Key: `${p}${t}/obj-${n}`,
            Body: 'x',
          }),
        );
      }
    }
  }
}
const ownerOf = async (t: string) =>
  (
    await q<{ user_id: string }>(
      `select user_id from memberships where tenant_id = $1 and role = 'owner'`,
      [t],
    )
  ).rows[0]!.user_id;

let ownerB: string;
let sessionB: string;

beforeAll(async () => {
  [tdb, ts3] = await Promise.all([startTestDatabase(), startTestS3()]);
  owner = new pg.Client({ connectionString: tdb.ownerUrl });
  await owner.connect();
  auditBucket = await ts3.lockedBucket();
  buckets = {} as Record<TenantBucket, string>;
  for (const b of Object.keys(TENANT_OBJECT_PREFIXES) as TenantBucket[]) {
    buckets[b] = `${b}-${randomUUID().slice(0, 8)}`;
    await ts3.s3.send(
      new CreateBucketCommand({
        Bucket: buckets[b],
        CreateBucketConfiguration: { LocationConstraint: ts3.region as BucketLocationConstraint },
      }),
    );
  }
  archive = createS3ArchiveStore({ s3: ts3.s3, bucket: auditBucket });
  objects = createS3ObjectPurgeStore({ s3: ts3.s3, buckets });

  // Both tenants: the dev seed plus every find+erase store and a few more tenant tables.
  for (const t of [TENANT_A, TENANT_B]) {
    await seedSubject(owner, t);
    await putTenantObjects(t);
    const o = await ownerOf(t);
    const admin = (
      await q<{ id: string }>(`insert into users (email) values ($1) returning id`, [
        `purge-${randomUUID()}@example.test`,
      ])
    ).rows[0]!.id;
    await q(
      `insert into memberships (tenant_id, user_id, role, status) values ($1, $2, 'admin', 'active')`,
      [t, admin],
    );
    await q(
      `insert into ownership_transfers (tenant_id, from_user, to_user, expires_at)
       values ($1, $2, $3, now() + interval '7 days')`,
      [t, o, admin],
    );
    await q(
      `insert into support_grants (tenant_id, areas, hours, granted_by, expires_at)
       values ($1, '{conversations}', 1, $2, now() + interval '1 hour')`,
      [t, o],
    );
    await q(`insert into tenant_exports (tenant_id, requested_by) values ($1, $2)`, [t, o]);
    await q(
      `insert into invitations (tenant_id, email, role, invited_by, token_hash, expires_at)
       values ($1, $2, 'agent', $3, $4, now() + interval '7 days')`,
      [t, `invite-${randomUUID()}@example.test`, o, randomBytes(32)],
    );
  }
  ownerB = await ownerOf(TENANT_B);
  sessionB = (
    await q<{ id: string }>(
      `insert into sessions (user_id, token_hash, auth_method, expires_at, active_tenant_id)
       values ($1, $2, 'magic_link', now() + interval '30 days', $3) returning id`,
      [ownerB, randomBytes(32), TENANT_B],
    )
  ).rows[0]!.id;
  await withTenant(tdb.zone('dashboard'), TENANT_B, (tx) =>
    audit.append(tx, TENANT_B, {
      action: 'test.before_purge',
      actorType: 'system',
      subjectType: 'tenant',
      subjectId: TENANT_B,
    }),
  );
}, 120_000);

afterAll(async () => {
  await owner?.end();
  await Promise.all([tdb?.stop(), ts3?.stop()]);
});

describe('the deletion timer (AC-8, AC-10)', () => {
  it('reminds the Owner once, 7 days before', async () => {
    const ownerA = await ownerOf(TENANT_A);
    await q(
      `update tenants set deletion_requested_at = now() - interval '25 days',
              delete_after = now() + interval '5 days' where id = $1`,
      [TENANT_A],
    );
    try {
      expect(await sweepTenantDeletions(tdb.zone('outbox'))).toEqual({ claimed: 0, reminded: 1 });
      expect(await sweepTenantDeletions(tdb.zone('outbox'))).toEqual({ claimed: 0, reminded: 0 });
      const { rows } = await q<{ user_id: string }>(
        `select distinct user_id from notifications
          where tenant_id = $1 and kind = 'tenant_deletion_reminder'`,
        [TENANT_A],
      );
      expect(rows.map((r) => r.user_id)).toEqual([ownerA]);
    } finally {
      await q(
        `update tenants set deletion_requested_at = null, delete_after = null,
                deletion_reminded_at = null where id = $1`,
        [TENANT_A],
      );
    }
  });

  it('claims a due tenant once and queues its purge', async () => {
    await q(
      `update tenants set deletion_requested_at = now() - interval '30 days',
              deletion_requested_by = $2, delete_after = now() - interval '1 minute' where id = $1`,
      [TENANT_B, ownerB],
    );
    expect((await sweepTenantDeletions(tdb.zone('outbox'))).claimed).toBe(1);
    expect((await sweepTenantDeletions(tdb.zone('outbox'))).claimed).toBe(0);
    const { rows } = await q<{ payload: unknown; topic: string }>(
      `select payload, topic from outbox where tenant_id = $1 and payload->>'kind' = 'tenant_purge'`,
      [TENANT_B],
    );
    expect(rows).toEqual([
      { topic: 'ingest', payload: { kind: 'tenant_purge', tenantId: TENANT_B } },
    ]);
  });
});

describe('purge coverage by catalogue (D14)', () => {
  // Verify: the zero-rows check below only catches a missed table that the seeds fill, so
  // every table with a tenant_id must also be named in tenant_purge() and be deletable by
  // kaki_tenant_purge under a policy that applies to it.
  it('tenant_purge() names every tenant table, with DELETE and a policy for its role', async () => {
    const def = (
      await q<{ d: string }>(
        `select pg_get_functiondef('tenant_purge(uuid,bigint,text,text,jsonb,boolean)'::regprocedure) as d`,
      )
    ).rows[0]!.d;
    const named = [...def.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);
    const missing: string[] = [];
    for (const table of await tenantTables()) {
      const ok = (
        await q<{ priv: boolean; pol: boolean }>(
          `select has_table_privilege('kaki_tenant_purge', $1, 'DELETE') as priv,
                  exists (select 1 from pg_policies p
                           where p.schemaname = 'public' and p.tablename = $1
                             and p.cmd in ('ALL', 'DELETE')
                             and ('public' = any(p.roles) or 'kaki_tenant_purge' = any(p.roles))) as pol`,
          [table],
        )
      ).rows[0]!;
      if (!named.includes(table) || !ok.priv || !ok.pol) missing.push(table);
    }
    expect(missing).toEqual([]);
  });
});

describe('the purge job (AC-8, AC-9)', () => {
  let otherBefore: Record<string, number>;

  it('a failure at each step leaves the rows; a rerun continues', async () => {
    otherBefore = await counts(TENANT_A);
    const before = await counts(TENANT_B);
    const failingArchive: ArchiveStore = {
      exists: archive.exists,
      put: async () => {
        throw new Error('archive down');
      },
    };
    await expect(
      runTenantPurge(deps({ archive: failingArchive }), { tenantId: TENANT_B }),
    ).rejects.toThrow('archive down');
    const failingObjects: ObjectPurgeStore = {
      deletePrefix: async (bucket, prefix) => {
        if (bucket === 'exports') throw new Error('s3 down');
        return objects.deletePrefix(bucket, prefix);
      },
    };
    await expect(
      runTenantPurge(deps({ objects: failingObjects }), { tenantId: TENANT_B }),
    ).rejects.toThrow('s3 down');
    expect(await counts(TENANT_B)).toEqual(before);
    // The row step fails (forced) after archive and objects: the transaction rolls back.
    await q(`create function fail_purge() returns trigger language plpgsql as $$
        begin raise exception 'forced'; end $$`);
    await q(`create trigger fail_purge before insert on tenant_deletions for each row
        execute function fail_purge()`);
    try {
      await expect(runTenantPurge(deps(), { tenantId: TENANT_B })).rejects.toThrow();
    } finally {
      await q(`drop trigger fail_purge on tenant_deletions`);
      await q(`drop function fail_purge()`);
    }
    expect(await counts(TENANT_B)).toEqual(before);
  });

  it('a chain that moved after the archive is archived again (KT001), then everything goes', async () => {
    let moved = false;
    const movingObjects: ObjectPurgeStore = {
      deletePrefix: async (bucket, prefix) => {
        if (!moved) {
          moved = true;
          await withTenant(tdb.zone('dashboard'), TENANT_B, (tx) =>
            audit.append(tx, TENANT_B, {
              action: 'test.during_purge',
              actorType: 'system',
              subjectType: 'tenant',
              subjectId: TENANT_B,
            }),
          );
        }
        return objects.deletePrefix(bucket, prefix);
      },
    };
    const out = await runTenantPurge(deps({ objects: movingObjects }), { tenantId: TENANT_B });
    expect(out.status).toBe('purged');

    // The catalogue (D14): no row of the tenant in any table with a tenant_id.
    const left = await counts(TENANT_B);
    expect(Object.entries(left).filter(([, n]) => n > 0)).toEqual([]);

    // The other tenant: rows, files and chain untouched.
    expect(await counts(TENANT_A)).toEqual(otherBefore);
    expect((await verifyChain(tdb.zone('dashboard'), TENANT_A)).ok).toBe(true);
    for (const [bucket, prefixes] of Object.entries(TENANT_OBJECT_PREFIXES)) {
      for (const p of prefixes) {
        const b = buckets[bucket as TenantBucket];
        expect(await keysUnder(b, `${p}${TENANT_B}/`)).toEqual([]);
        expect(await keysUnder(b, `${p}${TENANT_A}/`)).toHaveLength(2);
      }
    }

    // The deletion record: counts and the head, nothing that names the business or a person.
    const rec = (await q(`select * from tenant_deletions where deleted_tenant_id = $1`, [TENANT_B]))
      .rows[0]!;
    expect(rec.chain_ok).toBe(true);
    expect(rec.rows).toMatchObject({ tenants: 1, memberships: expect.any(Number) });
    expect(Object.keys(rec).sort()).toEqual(
      [
        'archive_key',
        'chain_hash',
        'chain_ok',
        'chain_seq',
        'delete_after',
        'deleted_tenant_id',
        'objects',
        'purge_started_at',
        'purged_at',
        'requested_at',
        'rows',
      ].sort(),
    );
    expect(JSON.stringify(rec)).not.toMatch(/@|kaki|bakery/i);

    // Two archives: the first head, then the moved one; the record names the second.
    const archives = await keysUnder(auditBucket, `archive/${TENANT_B}/`);
    expect(archives).toHaveLength(2);
    const key = rec.archive_key as string;
    expect(key).toBe(archives.sort().at(-1));
    const obj = await ts3.s3.send(new GetObjectCommand({ Bucket: auditBucket, Key: key }));
    const text = gunzipSync(Buffer.from(await obj.Body!.transformToByteArray())).toString();
    const entries = text
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l) as ChainEntry);
    const v = new ChainVerifier(TENANT_B, []);
    v.feed(entries);
    expect(v.result()).toMatchObject({ ok: true, headSeq: Number(rec.chain_seq) });
    expect(entries.at(-1)).toMatchObject({ hash: rec.chain_hash, eventType: 'test.during_purge' });
    expect(text).not.toMatch(/mei\.tan|\+6591234567/);
    const head = await ts3.s3.send(new HeadObjectCommand({ Bucket: auditBucket, Key: key }));
    expect(head.ObjectLockMode).toBe('COMPLIANCE');
    expect(head.ObjectLockRetainUntilDate!.getTime()).toBeGreaterThanOrEqual(
      Date.now() + 364 * 86_400_000,
    );

    // Sessions that pointed at the tenant now have none.
    expect(
      (await q(`select active_tenant_id from sessions where id = $1`, [sessionB])).rows[0],
    ).toEqual({ active_tenant_id: null });
  });

  it('a redelivered job after the purge does nothing', async () => {
    expect(await runTenantPurge(deps(), { tenantId: TENANT_B })).toEqual({
      status: 'already_purged',
    });
  });

  it('an unclaimed tenant is not purged', async () => {
    expect(await runTenantPurge(deps(), { tenantId: TENANT_A })).toEqual({ status: 'not_claimed' });
    expect((await counts(TENANT_A)).tenants).toBe(1);
  });
});
