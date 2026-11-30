/**
 * Retention routes (FEAT-059 §3, §5.5; AC-1, AC-2, AC-10): Owner and Admin read, preview and
 * save the periods; an Agent gets 403 on every route; tenant B is isolated; a period off the
 * list is 400 `invalid_period`, a stale version 409; shortening needs a fresh re-auth,
 * lengthening doesn't; the hosted notice states the periods in force.
 */
import { ReauthRequired, RetentionPreview, RetentionSettings } from '@kaki/contracts';
import { startTestDatabase, TENANT_A, TENANT_B, type TestDatabase } from '@kaki/db/testing';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { buildApp } from '../src/app.js';
import { sessionCookie, testApp } from './support.js';

let tdb: TestDatabase;
let app: Awaited<ReturnType<typeof buildApp>>;
let owner: pg.Client;
let asA: string;
let asAdmin: string;
let asAgent: string;
let asB: string;
let ownerId: string;
const BASE = '/api/v1/settings/privacy/retention';

const call = (method: 'GET' | 'PUT', url: string, cookie: string, payload?: unknown) =>
  app.inject({
    method,
    url,
    headers: { cookie },
    ...(payload !== undefined ? { payload: payload as Record<string, unknown> } : {}),
  });
const reauth = (fresh: boolean) =>
  owner.query(
    `update sessions set reauth_at = now() - ($2 || ' minutes')::interval where user_id = $1`,
    [ownerId, fresh ? '0' : '11'],
  );

beforeAll(async () => {
  tdb = await startTestDatabase();
  app = await testApp(tdb);
  owner = new pg.Client({ connectionString: tdb.ownerUrl });
  await owner.connect();
  ownerId = (await owner.query(`select id from users where email = 'owner@kaki-bakery.test'`))
    .rows[0].id;
  for (const [email, role] of [
    ['admin@kaki-bakery.test', 'admin'],
    ['staff@kaki-bakery.test', 'agent'],
  ] as const) {
    const u = await owner.query<{ id: string }>(
      `insert into users (email) values ($1) returning id`,
      [email],
    );
    await owner.query(`insert into memberships (tenant_id, user_id, role) values ($1, $2, $3)`, [
      TENANT_A,
      u.rows[0]!.id,
      role,
    ]);
  }
  asA = await sessionCookie(tdb, 'owner@kaki-bakery.test');
  asAdmin = await sessionCookie(tdb, 'admin@kaki-bakery.test');
  asAgent = await sessionCookie(tdb, 'staff@kaki-bakery.test');
  asB = await sessionCookie(tdb, 'owner@second-tenant.test');
});
afterAll(async () => {
  await app?.close();
  await owner?.end();
  await tdb?.stop();
});

describe('retention settings routes (FEAT-059 §3)', () => {
  it('Owner and Admin read the defaults; an Agent gets 403 on every route', async () => {
    for (const cookie of [asA, asAdmin]) {
      const res = await call('GET', BASE, cookie);
      expect(res.statusCode, res.body).toBe(200);
      expect(RetentionSettings.parse(res.json())).toMatchObject({
        version: 0,
        conversationMonths: 24,
        leadMonths: 24,
        lastRun: null,
      });
    }
    for (const [method, url, body] of [
      ['GET', BASE, undefined],
      ['GET', `${BASE}/preview?conversationMonths=12&leadMonths=12`, undefined],
      ['PUT', BASE, { version: 0, conversationMonths: 36, leadMonths: 36 }],
    ] as const)
      expect((await call(method, url, asAgent, body)).statusCode).toBe(403);
  });

  it('refuses periods off the list (400 invalid_period)', async () => {
    const put = await call('PUT', BASE, asA, {
      version: 0,
      conversationMonths: 25,
      leadMonths: 24,
    });
    expect(put.statusCode).toBe(400);
    expect(put.json().error).toBe('invalid_period');
    const preview = await call('GET', `${BASE}/preview?conversationMonths=2&leadMonths=24`, asA);
    expect(preview.statusCode).toBe(400);
    expect(preview.json().error).toBe('invalid_period');
  });

  it('lengthens without re-auth; shortening needs a fresh re-auth; stale versions are 409', async () => {
    await reauth(false);
    const longer = await call('PUT', BASE, asA, {
      version: 0,
      conversationMonths: 36,
      leadMonths: 60,
    });
    expect(longer.statusCode, longer.body).toBe(200);
    expect(RetentionSettings.parse(longer.json())).toMatchObject({
      version: 1,
      conversationMonths: 36,
      leadMonths: 60,
    });
    const shorter = { version: 1, conversationMonths: 12, leadMonths: 60 };
    const refused = await call('PUT', BASE, asA, shorter);
    expect(refused.statusCode).toBe(403);
    expect(ReauthRequired.parse(refused.json()).error).toBe('reauth_required');
    await reauth(true);
    const ok = await call('PUT', BASE, asA, shorter);
    expect(ok.statusCode, ok.body).toBe(200);
    expect(ok.json()).toMatchObject({ version: 2, conversationMonths: 12 });
    const stale = await call('PUT', BASE, asA, { ...shorter, conversationMonths: 18 });
    expect(stale.statusCode).toBe(409);
    expect(stale.json().error).toBe('state_changed');
    // Tenant B still sees its own defaults.
    expect((await call('GET', BASE, asB)).json()).toMatchObject({
      version: 0,
      conversationMonths: 24,
    });
    const { rows } = await owner.query(
      `select tenant_id, conversation_months from retention_settings where tenant_id in ($1, $2)`,
      [TENANT_A, TENANT_B],
    );
    expect(rows).toEqual([{ tenant_id: TENANT_A, conversation_months: 12 }]);
  });

  it('previews what the next run would delete under the proposed periods', async () => {
    await owner.query(
      `insert into conversations (tenant_id, channel, visitor_id, last_message_at)
       values ($1, 'widget', gen_random_uuid(), now() - interval '13 months')`,
      [TENANT_A],
    );
    const at = async (c: number, cookie = asA) =>
      RetentionPreview.parse(
        (
          await call('GET', `${BASE}/preview?conversationMonths=${c}&leadMonths=120`, cookie)
        ).json(),
      );
    const six = await at(6);
    const twelve = await at(12);
    const eighteen = await at(18);
    expect(twelve.conversations).toBe(eighteen.conversations + 1);
    expect(six.conversations).toBeGreaterThanOrEqual(twelve.conversations);
    expect(six.capped).toBe(false);
    // Tenant B has no aged chats.
    expect((await at(12, asB)).conversations).toBe(0);
  });

  it('the hosted notice states the periods in force (AC-10)', async () => {
    const notice = await call('PUT', '/api/v1/settings/privacy/notice', asA, {
      version: 0,
      mode: 'template',
      fields: {
        contactName: 'Mei Lin',
        contactEmail: 'dpo@kakibakery.test',
        contactPhone: null,
        address: null,
        extra: null,
      },
    });
    expect(notice.statusCode, notice.body).toBe(200);
    const page = async () =>
      (await app.inject({ method: 'GET', url: '/privacy/wk_dev_bakery' })).body;
    expect(await page()).toContain(
      'We delete chat conversations and their attachments 1 year after the last message, and enquiry details 5 years after your last contact with us',
    );
    await reauth(true);
    const saved = await call('PUT', BASE, asA, {
      version: 2,
      conversationMonths: 24,
      leadMonths: 18,
    });
    expect(saved.statusCode, saved.body).toBe(200);
    expect(await page()).toContain(
      'attachments 2 years after the last message, and enquiry details 18 months after',
    );
  });
});
