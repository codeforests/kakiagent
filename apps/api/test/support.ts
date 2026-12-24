import { fakeAgentScript } from '@kaki/agent';
import { sql } from '@kaki/db';
import type { TestDatabase } from '@kaki/db/testing';
import type pg from 'pg';
import type { AnchorSource } from '@kaki/governance';
import { SESSION_COOKIE, startSession, type GoogleSignIn } from '@kaki/identity';
import type { Resolver } from '@kaki/kb';
import { gatewayFromConfig, type LlmGateway } from '@kaki/llm-gateway';
import {
  createLogger,
  memoryRateLimiter,
  type Email,
  type RateLimiter,
  type Mailer,
  type Publisher,
} from '@kaki/platform';
import { buildApp } from '../src/app.js';
import { schema as configSchema } from '../src/config.js';
import type { DownloadSigner, EmailDeps, TelegramDeps, UploadSigner } from '../src/server.js';

export const APP_URL = 'http://localhost:5173';

/** Records emails; `down` makes every send fail like an unreachable provider. */
export function fakeMailer() {
  const sent: Email[] = [];
  const m = {
    sent,
    down: false,
    async send(e: Email) {
      if (m.down) throw new Error('smtp down');
      sent.push(e);
    },
    async close() {},
  };
  return m satisfies Mailer;
}

/** Records what it signed and answers a recognisable URL. */
export function fakeSigner() {
  const signed: { key: string; sizeBytes: number; expiresInS: number }[] = [];
  return {
    signed,
    async sign(key: string, sizeBytes: number, expiresInS: number) {
      signed.push({ key, sizeBytes, expiresInS });
      return {
        url: `https://quarantine.test/${key}?signed`,
        headers: { 'Content-Type': 'application/octet-stream' },
      };
    },
  } satisfies UploadSigner & { signed: unknown[] };
}

export const tokenIn = (e: Email) => /#token=([A-Za-z0-9_-]{43})/.exec(e.text)![1]!;

export function testConfig(tdb: TestDatabase, env: Record<string, string> = {}) {
  return configSchema.parse({
    NODE_ENV: 'test',
    VALKEY_URL: 'redis://localhost:6379',
    DASHBOARD_DATABASE_URL: tdb.urlFor('app_dashboard'),
    VISITOR_DATABASE_URL: tdb.urlFor('app_agent_visitor'),
    IDENTITY_DATABASE_URL: tdb.urlFor('app_identity'),
    OPERATOR_DATABASE_URL: tdb.urlFor('app_operator'),
    OPERATOR_LINK_SECRET: 'o'.repeat(32),
    PUBLIC_REALTIME_URL: 'http://localhost:3001',
    PUBLIC_WIDGET_PANEL_URL: 'http://localhost:5175/w/v1/panel.js',
    PUBLIC_WIDGET_LOADER_URL: 'http://localhost:5175/w/v1/loader.js',
    PUBLIC_WIDGET_PREVIEW_URL: 'http://localhost:5175/w/v1/preview.html',
    PUBLIC_API_URL: 'http://localhost:3000',
    PUBLIC_APP_URL: APP_URL,
    VISITOR_TOKEN_SECRET: 'v'.repeat(32),
    SESSION_SECRET: 's'.repeat(32),
    MAGIC_LINK_SECRET: 'm'.repeat(32),
    HANDOFF_LINK_SECRET: 'h'.repeat(32),
    MFA_SECRET_KEY: Buffer.alloc(32, 7).toString('base64url'),
    CHANNEL_SECRET_KEY: Buffer.alloc(32, 9).toString('base64url'),
    PUBLIC_HOOKS_URL: 'http://localhost:3000',
    SMTP_URL: 'smtp://localhost:1025',
    QUARANTINE_BUCKET: 'kaki-test-quarantine',
    EMAIL_INBOUND_DOMAIN: 'in.kaki.test',
    ATTACHMENTS_BUCKET: 'kaki-test-attachments',
    AUDIT_ANCHOR_BUCKET: 'kaki-test-audit-anchors',
    EXPORTS_BUCKET: 'kaki-test-exports',
    EMAIL_IDENTITY_PROVIDER: 'fixture',
    ...env,
  });
}

/** The api on the test database, with fakes for email, rate limits and pub/sub. */
export async function testApp(
  tdb: TestDatabase,
  opts: {
    env?: Record<string, string>;
    publisher?: Publisher;
    mailer?: Mailer;
    google?: GoogleSignIn | null;
    resolve?: Resolver;
    uploads?: UploadSigner;
    llm?: LlmGateway;
    rateLimiter?: RateLimiter;
    logger?: ReturnType<typeof createLogger>;
    email?: EmailDeps;
    telegram?: TelegramDeps;
    auditAnchors?: AnchorSource;
    auditExportMax?: number;
    exportDownloads?: DownloadSigner;
    now?: () => Date;
  } = {},
) {
  return buildApp({
    config: testConfig(tdb, opts.env),
    logger:
      opts.logger ?? createLogger('api-test', (process.env.API_TEST_LOG as 'error') ?? 'silent'),
    dashboardDb: tdb.zone('dashboard'),
    visitorDb: tdb.zone('visitor'),
    identityDb: tdb.zone('identity'),
    operatorDb: tdb.zone('operator'),
    publisher: opts.publisher ?? { publish: async () => {}, close: async () => {} },
    llm: opts.llm ?? gatewayFromConfig({ provider: 'fake', fakeScript: fakeAgentScript }),
    mailer: opts.mailer ?? fakeMailer(),
    rateLimiter: opts.rateLimiter ?? memoryRateLimiter(),
    google: opts.google ?? null,
    uploads: opts.uploads ?? fakeSigner(),
    ...(opts.resolve ? { resolve: opts.resolve } : {}),
    ...(opts.email ? { email: opts.email } : {}),
    ...(opts.telegram ? { telegram: opts.telegram } : {}),
    auditAnchors: opts.auditAnchors ?? { list: async () => [] },
    ...(opts.auditExportMax === undefined ? {} : { auditExportMax: opts.auditExportMax }),
    ...(opts.exportDownloads ? { exportDownloads: opts.exportDownloads } : {}),
    ...(opts.now ? { now: opts.now } : {}),
  });
}

/** A real session cookie for an existing user, as a sign-in would create (FEAT-005 §5.4). */
export async function sessionCookie(tdb: TestDatabase, email: string): Promise<string> {
  const zone = tdb.zone('identity');
  const { token } = await zone.db.transaction(async (tx) => {
    const { rows } = await tx.execute<{ id: string }>(
      sql`select id from users where email = ${email}`,
    );
    return startSession(tx, rows[0]!.id, 'magic_link');
  });
  return `${SESSION_COOKIE}=${token}`;
}

/**
 * Puts a tenant on Starter (50 files, FEAT-067 D2) with `room` file slots left, by adding
 * placeholder file sources as the database owner. Callers' cleanup deletes `kb_sources` and
 * calls `resetPlans`.
 */
export async function starterWithFileRoom(owner: pg.Client, tenantId: string, room: number) {
  await owner.query(`update tenants set plan = 'starter', plan_assigned_at = now() where id = $1`, [
    tenantId,
  ]);
  await owner.query(
    `insert into kb_sources (tenant_id, kind, name, upload_key, file_size, created_by, status)
     select $1, 'file', 'placeholder.pdf', 'placeholder/' || gen_random_uuid(), 10, 'test', 'ready'
       from generate_series(1, $2::int)`,
    [tenantId, 50 - room],
  );
}

/** Every tenant back on the trial (Growth, unassigned), as seeded. */
export async function resetPlans(owner: pg.Client) {
  await owner.query(`update tenants set plan = 'growth', plan_assigned_at = null`);
}
