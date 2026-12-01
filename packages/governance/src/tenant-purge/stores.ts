import {
  DeleteObjectsCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  type ListObjectsV2CommandOutput,
  type S3Client,
} from '@aws-sdk/client-s3';

/**
 * Where a purged tenant's files live (FEAT-010 §5.3): every key a module writes starts with
 * one of these prefixes followed by `<tenantId>/` (`kb/sources.ts`, `channels/email/receive.ts`,
 * `kb/ingest/files/attachment-scan.ts`, `governance/export/build.ts`). A new tenant-keyed
 * object path is added here; the purge deletes only what this map names.
 */
export const TENANT_OBJECT_PREFIXES = {
  quarantine: ['uploads/', 'email/'],
  sources: ['files/'],
  attachments: ['email/'],
  exports: ['exports/'],
} as const satisfies Record<string, readonly string[]>;
export type TenantBucket = keyof typeof TENANT_OBJECT_PREFIXES;

/** The chain archive (Object Lock bucket, architecture Q5): written once per head. */
export interface ArchiveStore {
  exists(key: string): Promise<boolean>;
  /** Compliance-mode retention until `retainUntil`; never shortened. */
  put(key: string, body: Buffer, retainUntil: Date): Promise<void>;
}

/** Deletes every object under a prefix of one of the tenant buckets; returns how many. */
export interface ObjectPurgeStore {
  deletePrefix(bucket: TenantBucket, prefix: string): Promise<number>;
}

const isNotFound = (e: unknown) => {
  const err = e as { name?: string; $metadata?: { httpStatusCode?: number } };
  return err.name === 'NotFound' || err.$metadata?.httpStatusCode === 404;
};

/** The audit bucket's `archive/` prefix (ADR-014; the anchors live under `audit/`). */
export function createS3ArchiveStore(cfg: { s3: S3Client; bucket: string }): ArchiveStore {
  return {
    async exists(key) {
      try {
        await cfg.s3.send(new HeadObjectCommand({ Bucket: cfg.bucket, Key: key }));
        return true;
      } catch (e) {
        if (isNotFound(e)) return false;
        throw e;
      }
    },
    async put(key, body, retainUntil) {
      await cfg.s3.send(
        new PutObjectCommand({
          Bucket: cfg.bucket,
          Key: key,
          Body: body,
          ContentType: 'application/gzip',
          ObjectLockMode: 'COMPLIANCE',
          ObjectLockRetainUntilDate: retainUntil,
          // Object Lock requires an integrity checksum on every put.
          ChecksumAlgorithm: 'SHA256',
        }),
      );
    },
  };
}

const BATCH = 1000;

/** The four data buckets, by their logical names. */
export function createS3ObjectPurgeStore(cfg: {
  s3: S3Client;
  buckets: Record<TenantBucket, string>;
}): ObjectPurgeStore {
  return {
    async deletePrefix(bucket, prefix) {
      const Bucket = cfg.buckets[bucket];
      let deleted = 0;
      // Each page is deleted before the next listing, so the listing restarts from the top.
      for (;;) {
        const page: ListObjectsV2CommandOutput = await cfg.s3.send(
          new ListObjectsV2Command({ Bucket, Prefix: prefix, MaxKeys: BATCH }),
        );
        const keys = (page.Contents ?? []).flatMap((o) => (o.Key ? [{ Key: o.Key }] : []));
        if (keys.length === 0) return deleted;
        const out = await cfg.s3.send(
          new DeleteObjectsCommand({ Bucket, Delete: { Objects: keys, Quiet: true } }),
        );
        if (out.Errors?.length) {
          throw new Error(`tenant purge: ${out.Errors.length} objects not deleted in ${bucket}`);
        }
        deleted += keys.length;
      }
    },
  };
}
