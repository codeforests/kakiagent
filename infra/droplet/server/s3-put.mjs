// Uploads one file to S3 with the release's own AWS SDK (no AWS CLI on the droplet).
//   node s3-put.mjs <bucket> <key> <file>
import { createReadStream, statSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(new URL('../package.json', import.meta.url));
const { S3Client, PutObjectCommand } = require('@aws-sdk/client-s3');
const [bucket, key, file] = process.argv.slice(2);
if (!bucket || !key || !file) {
  console.error('usage: s3-put.mjs <bucket> <key> <file>');
  process.exit(2);
}
const s3 = new S3Client({ region: process.env.AWS_REGION ?? 'ap-southeast-1' });
await s3.send(
  new PutObjectCommand({
    Bucket: bucket,
    Key: key,
    Body: createReadStream(file),
    ContentLength: statSync(file).size,
  }),
);
console.log(`uploaded s3://${bucket}/${key}`);
