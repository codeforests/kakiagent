/**
 * `pnpm tenant:create --name "BrainBubblz" --slug brainbubblz --owner owner@example.com
 *   --origin https://brainbubblz.com [--origin https://www.brainbubblz.com]`
 *
 * Creates a real tenant and its Owner (ADR-028: no self-serve sign-up in the MVP). The
 * Owner then signs in at the dashboard by magic link and finishes onboarding. Reads
 * DATABASE_OWNER_URL from the environment (packages/db/.env locally, /etc/kaki/kaki.env on
 * the droplet). Running it again with the same slug prints the existing tenant.
 */
import { existsSync } from 'node:fs';
import { parseArgs } from 'node:util';
import pg from 'pg';
import { createTenant } from '../src/setup.js';

if (existsSync('.env')) process.loadEnvFile('.env');

const { values } = parseArgs({
  options: {
    name: { type: 'string' },
    slug: { type: 'string' },
    owner: { type: 'string' },
    origin: { type: 'string', multiple: true, default: [] },
  },
});
const ownerUrl = process.env.DATABASE_OWNER_URL;
if (!values.name || !values.slug || !values.owner || !ownerUrl) {
  console.error(
    'usage: tenant-create --name <business name> --slug <slug> --owner <email> --origin <https://site> (DATABASE_OWNER_URL set)',
  );
  process.exit(2);
}

const client = new pg.Client({ connectionString: ownerUrl });
await client.connect();
try {
  const r = await createTenant(client, {
    name: values.name,
    slug: values.slug,
    ownerEmail: values.owner,
    allowedOrigins: values.origin,
  });
  console.log(
    `${r.created ? 'created' : 'already exists'}: tenant ${r.tenantId}, widget key ${r.widgetKey}`,
  );
} finally {
  await client.end();
}
