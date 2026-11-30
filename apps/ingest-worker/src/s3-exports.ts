import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CreateMultipartUploadCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  ListMultipartUploadsCommand,
  ListObjectVersionsCommand,
  S3Client,
  S3ServiceException,
  UploadPartCommand,
} from '@aws-sdk/client-s3';
import type { ExportObjectStore, ExportUpload, ObjectReader } from '@kaki/governance';

/** S3's minimum part is 5 MiB; 16 MiB parts keep a 3.5 GiB export under 10,000 parts. */
export const EXPORT_PART_BYTES = 16 * 1024 * 1024;

const notFound = (err: unknown) =>
  err instanceof S3ServiceException &&
  (err.name === 'NotFound' || err.name === 'NoSuchKey' || err.$metadata.httpStatusCode === 404);

/**
 * The `exports` bucket (FEAT-062 §5.4): a multipart upload per build, aborted by prefix on a
 * retry, and deletion of every version once the export expires (the bucket is versioned).
 * The bucket's KMS default encryption applies; nothing leaves ap-southeast-1 (ADR-003).
 */
export function s3ExportStore(cfg: {
  s3: S3Client;
  bucket: string;
  partBytes?: number;
}): ExportObjectStore {
  const { s3, bucket } = cfg;
  const partBytes = cfg.partBytes ?? EXPORT_PART_BYTES;
  return {
    async startUpload(key): Promise<ExportUpload> {
      const { UploadId } = await s3.send(
        new CreateMultipartUploadCommand({
          Bucket: bucket,
          Key: key,
          ContentType: 'application/zip',
        }),
      );
      if (!UploadId) throw new Error('export: no upload ID');
      const parts: { ETag: string; PartNumber: number }[] = [];
      let buffered: Buffer[] = [];
      let size = 0;
      const sendPart = async () => {
        if (size === 0) return;
        const body = Buffer.concat(buffered, size);
        buffered = [];
        size = 0;
        const PartNumber = parts.length + 1;
        const out = await s3.send(
          new UploadPartCommand({ Bucket: bucket, Key: key, UploadId, PartNumber, Body: body }),
        );
        parts.push({ ETag: out.ETag!, PartNumber });
      };
      return {
        async write(chunk) {
          buffered.push(Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength));
          size += chunk.byteLength;
          if (size >= partBytes) await sendPart();
        },
        async complete() {
          await sendPart();
          await s3.send(
            new CompleteMultipartUploadCommand({
              Bucket: bucket,
              Key: key,
              UploadId,
              MultipartUpload: { Parts: parts },
            }),
          );
        },
        async abort() {
          await s3.send(new AbortMultipartUploadCommand({ Bucket: bucket, Key: key, UploadId }));
        },
      };
    },
    async abortUploads(prefix) {
      const out = await s3.send(
        new ListMultipartUploadsCommand({ Bucket: bucket, Prefix: prefix }),
      );
      for (const u of out.Uploads ?? [])
        await s3.send(
          new AbortMultipartUploadCommand({ Bucket: bucket, Key: u.Key!, UploadId: u.UploadId! }),
        );
    },
    async deleteAllVersions(key) {
      const out = await s3.send(new ListObjectVersionsCommand({ Bucket: bucket, Prefix: key }));
      const objects = [...(out.Versions ?? []), ...(out.DeleteMarkers ?? [])]
        .filter((v) => v.Key === key)
        .map((v) => ({ Key: key, VersionId: v.VersionId }));
      if (objects.length === 0) return;
      await s3.send(
        new DeleteObjectsCommand({ Bucket: bucket, Delete: { Objects: objects, Quiet: true } }),
      );
    },
  };
}

/** Streams an object of an existing bucket into the export; null when it is missing. */
export function s3ObjectReader(cfg: { s3: S3Client; bucket: string }): ObjectReader {
  return {
    async open(key) {
      try {
        const out = await cfg.s3.send(new GetObjectCommand({ Bucket: cfg.bucket, Key: key }));
        if (!out.Body) return null;
        return out.Body as unknown as AsyncIterable<Uint8Array>;
      } catch (err) {
        if (notFound(err)) return null;
        throw err;
      }
    },
  };
}
