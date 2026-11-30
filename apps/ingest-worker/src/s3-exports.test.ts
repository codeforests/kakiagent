import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CreateMultipartUploadCommand,
  DeleteObjectsCommand,
  ListObjectVersionsCommand,
  S3Client,
  UploadPartCommand,
} from '@aws-sdk/client-s3';
import { describe, expect, it } from 'vitest';
import { s3ExportStore } from './s3-exports.js';

function fakeS3(answers: (cmd: unknown) => unknown = () => ({})) {
  const sent: unknown[] = [];
  const s3 = new S3Client({ region: 'ap-southeast-1' });
  s3.send = (async (cmd: unknown) => {
    sent.push(cmd);
    if (cmd instanceof CreateMultipartUploadCommand) return { UploadId: 'u1' };
    if (cmd instanceof UploadPartCommand) return { ETag: `e${cmd.input.PartNumber}` };
    return answers(cmd);
  }) as typeof s3.send;
  return { s3, sent };
}

describe('s3ExportStore (FEAT-062 §5.4)', () => {
  it('uploads parts of the configured size and completes with their ETags', async () => {
    const { s3, sent } = fakeS3();
    const store = s3ExportStore({ s3, bucket: 'exports', partBytes: 4 });
    const up = await store.startUpload('exports/t/e/1.zip');
    await up.write(new Uint8Array([1, 2, 3]));
    await up.write(new Uint8Array([4, 5]));
    await up.write(new Uint8Array([6]));
    await up.complete();
    const parts = sent.filter((c) => c instanceof UploadPartCommand) as UploadPartCommand[];
    expect(parts.map((p) => [p.input.PartNumber, (p.input.Body as Buffer).length])).toEqual([
      [1, 5],
      [2, 1],
    ]);
    const done = sent.find(
      (c) => c instanceof CompleteMultipartUploadCommand,
    ) as CompleteMultipartUploadCommand;
    expect(done.input.MultipartUpload?.Parts).toEqual([
      { ETag: 'e1', PartNumber: 1 },
      { ETag: 'e2', PartNumber: 2 },
    ]);
  });

  it('aborts its upload', async () => {
    const { s3, sent } = fakeS3();
    const up = await s3ExportStore({ s3, bucket: 'exports' }).startUpload('k');
    await up.abort();
    expect(sent.some((c) => c instanceof AbortMultipartUploadCommand)).toBe(true);
  });

  it('deletes every version of the key, and nothing for a missing key', async () => {
    const { s3, sent } = fakeS3((cmd) =>
      cmd instanceof ListObjectVersionsCommand
        ? {
            Versions: [
              { Key: 'exports/t/e/1.zip', VersionId: 'v1' },
              { Key: 'exports/t/e/1.zip.other', VersionId: 'x' },
            ],
            DeleteMarkers: [{ Key: 'exports/t/e/1.zip', VersionId: 'd1' }],
          }
        : {},
    );
    await s3ExportStore({ s3, bucket: 'exports' }).deleteAllVersions('exports/t/e/1.zip');
    const del = sent.find((c) => c instanceof DeleteObjectsCommand) as DeleteObjectsCommand;
    expect(del.input.Delete?.Objects).toEqual([
      { Key: 'exports/t/e/1.zip', VersionId: 'v1' },
      { Key: 'exports/t/e/1.zip', VersionId: 'd1' },
    ]);
    const none = fakeS3((cmd) => (cmd instanceof ListObjectVersionsCommand ? {} : {}));
    await s3ExportStore({ s3: none.s3, bucket: 'exports' }).deleteAllVersions('missing');
    expect(none.sent.some((c) => c instanceof DeleteObjectsCommand)).toBe(false);
  });
});
