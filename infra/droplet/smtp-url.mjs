// Turns the `kaki-smtp` IAM user's access key into the SMTP_URL line for kaki.env (ADR-028).
// SES derives the SMTP password from the secret key with AWS's documented algorithm
// (SES developer guide, "Obtaining Amazon SES SMTP credentials").
//
//   AWS_ACCESS_KEY_ID=... AWS_SECRET_ACCESS_KEY=... node infra/droplet/smtp-url.mjs
import { createHmac } from 'node:crypto';

const id = process.env.AWS_ACCESS_KEY_ID;
const secret = process.env.AWS_SECRET_ACCESS_KEY;
const region = process.env.AWS_REGION ?? 'ap-southeast-1';
if (!id || !secret) {
  console.error('set AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY to the kaki-smtp key');
  process.exit(2);
}
const sign = (key, msg) => createHmac('sha256', key).update(msg, 'utf8').digest();
let sig = sign(`AWS4${secret}`, '11111111');
for (const part of [region, 'ses', 'aws4_request', 'SendRawEmail']) sig = sign(sig, part);
const password = Buffer.concat([Buffer.from([0x04]), sig]).toString('base64');
console.log(
  `SMTP_URL=smtps://${encodeURIComponent(id)}:${encodeURIComponent(password)}` +
    `@email-smtp.${region}.amazonaws.com:465`,
);
