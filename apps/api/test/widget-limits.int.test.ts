/**
 * Widget limits and abuse flags (GOV-13; FEAT-071 §5.1; AC-1, AC-2, AC-4, AC-5): refused
 * requests get 429 `rate_limited` with `Retry-After` and store nothing; refusals and suspect
 * conversations raise operator alerts with numbers only; a failing limiter lets traffic through.
 */
import { randomUUID } from 'node:crypto';
import { RateLimited } from '@kaki/contracts';
import { startTestDatabase, TENANT_A, TENANT_B, type TestDatabase } from '@kaki/db/testing';
import { memoryRateLimiter, signToken, type RateLimiter } from '@kaki/platform';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { buildApp } from '../src/app.js';
import { testApp } from './support.js';

const VISITOR_SECRET = 'v'.repeat(32);
const ORIGIN = 'http://localhost:5175';
const HUMAN = 'v1;w0;i1;t2400';

let tdb: TestDatabase;
let app: Awaited<ReturnType<typeof buildApp>>;
let owner: pg.Client;
let clock = 1_000_000;
let limiter = memoryRateLimiter(() => clock);
let failing = false;
const rateLimiter: RateLimiter = {
  hit: async (...args) => {
    if (failing) throw new Error('valkey down');
    return limiter.hit(...args);
  },
  peek: (key) => limiter.peek(key),
  close: async () => {},
};
const q = async (sql: string, args: unknown[] = []) => (await owner.query(sql, args)).rows;

const headers = (t: string, visitorId: string, signals: string | null = HUMAN) => ({
  origin: ORIGIN,
  authorization: `Bearer ${signToken(
    { t, o: ORIGIN, v: visitorId, exp: Math.floor(Date.now() / 1000) + 600 },
    VISITOR_SECRET,
  )}`,
  ...(signals === null ? {} : { 'x-kaki-signals': signals }),
});
const start = (t: string, visitorId: string, signals: string | null = HUMAN) =>
  app.inject({
    method: 'POST',
    url: '/widget/v1/conversations',
    headers: headers(t, visitorId, signals),
  });
const send = (t: string, visitorId: string, conversationId: string, n: number) =>
  app.inject({
    method: 'POST',
    url: `/widget/v1/conversations/${conversationId}/messages`,
    headers: headers(t, visitorId),
    payload: { text: `Message ${n}`, clientMessageId: `m-${visitorId}-${n}-${clock}` },
  });
const alerts = (t: string) =>
  q(`select kind, detail from operator_alerts where target_tenant_id = $1 order by raised_at`, [t]);
const count = async (table: string, where = 'true', args: unknown[] = []) =>
  (await q(`select count(*)::int n from ${table} where ${where}`, args))[0]!.n as number;

beforeAll(async () => {
  tdb = await startTestDatabase();
  app = await testApp(tdb, { env: { VISITOR_TOKEN_SECRET: VISITOR_SECRET }, rateLimiter });
  owner = new pg.Client({ connectionString: tdb.ownerUrl });
  await owner.connect();
});
afterAll(async () => {
  await app?.close();
  await owner?.end();
  await tdb?.stop();
});
beforeEach(async () => {
  limiter = memoryRateLimiter(() => clock);
  failing = false;
  await q(`delete from operator_alerts`);
});

describe('per-visitor message limit (AC-1, AC-5)', () => {
  it('refuses the 21st message in a minute with 429 and stores nothing; others are unaffected', async () => {
    const visitor = randomUUID();
    const { conversationId } = (await start(TENANT_A, visitor)).json();
    for (let i = 1; i <= 20; i++)
      expect((await send(TENANT_A, visitor, conversationId, i)).statusCode).toBe(201);
    const [messages, outbox] = [
      await count('messages', 'conversation_id = $1', [conversationId]),
      await count('outbox'),
    ];
    clock += 15_000;
    const refused = await send(TENANT_A, visitor, conversationId, 21);
    expect(refused.statusCode).toBe(429);
    const body = RateLimited.parse(refused.json());
    expect(body.retryAfterSeconds).toBe(45);
    expect(refused.headers['retry-after']).toBe('45');
    expect(refused.headers['access-control-allow-origin']).toBe(ORIGIN);
    expect(await count('messages', 'conversation_id = $1', [conversationId])).toBe(messages);
    expect(await count('outbox')).toBe(outbox);
    expect(await count('usage_events', 'conversation_id = $1', [conversationId])).toBe(0);

    // Another visitor of the same tenant is unaffected.
    const other = randomUUID();
    const c2 = (await start(TENANT_A, other)).json().conversationId;
    expect((await send(TENANT_A, other, c2, 1)).statusCode).toBe(201);

    // After the window the next message is accepted.
    clock += 45_000;
    expect((await send(TENANT_A, visitor, conversationId, 22)).statusCode).toBe(201);
    // One refusal is under the flag threshold.
    expect(await alerts(TENANT_A)).toEqual([]);
  });

  it('10 refused messages in an hour raise one message_limit flag with the visitor count', async () => {
    const [v1, v2] = [randomUUID(), randomUUID()];
    const c1 = (await start(TENANT_B, v1)).json().conversationId;
    const c2 = (await start(TENANT_B, v2)).json().conversationId;
    for (let i = 1; i <= 20; i++) {
      await send(TENANT_B, v1, c1, i);
      await send(TENANT_B, v2, c2, i);
    }
    for (let i = 0; i < 6; i++)
      expect((await send(TENANT_B, v1, c1, 100 + i)).statusCode).toBe(429);
    for (let i = 0; i < 3; i++)
      expect((await send(TENANT_B, v2, c2, 200 + i)).statusCode).toBe(429);
    expect(await alerts(TENANT_B)).toEqual([]);
    expect((await send(TENANT_B, v2, c2, 300)).statusCode).toBe(429);
    const raised = await alerts(TENANT_B);
    expect(raised).toHaveLength(1);
    expect(raised[0]).toMatchObject({
      kind: 'message_limit',
      detail: { refused: 10, visitors: 2 },
    });
    expect(Object.keys(raised[0]!.detail as object).sort()).toEqual([
      'hour',
      'refused',
      'visitors',
    ]);
    expect((raised[0]!.detail as { hour: string }).hour).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}$/);
    // The 11th updates the same alert.
    await send(TENANT_B, v1, c1, 400);
    expect(await alerts(TENANT_B)).toEqual([
      expect.objectContaining({ detail: expect.objectContaining({ refused: 11, visitors: 2 }) }),
    ]);
  });
});

describe('per-tenant new-conversation limit (AC-2, AC-5)', () => {
  it('refuses the 31st conversation in a minute, creates nothing, flags once; another tenant is unaffected', async () => {
    for (let i = 0; i < 30; i++) expect((await start(TENANT_A, randomUUID())).statusCode).toBe(201);
    const before = await count('conversations', 'tenant_id = $1', [TENANT_A]);
    const refused = await start(TENANT_A, randomUUID());
    expect(refused.statusCode).toBe(429);
    expect(RateLimited.parse(refused.json()).retryAfterSeconds).toBe(60);
    expect(await count('conversations', 'tenant_id = $1', [TENANT_A])).toBe(before);
    expect(await alerts(TENANT_A)).toEqual([
      expect.objectContaining({
        kind: 'conversation_limit',
        detail: expect.objectContaining({ refused: 1 }),
      }),
    ]);
    await start(TENANT_A, randomUUID());
    expect(await alerts(TENANT_A)).toEqual([
      expect.objectContaining({ detail: expect.objectContaining({ refused: 2 }) }),
    ]);
    expect((await start(TENANT_B, randomUUID())).statusCode).toBe(201);
    expect(await alerts(TENANT_B)).toEqual([]);
  });
});

describe('automation signals (AC-4)', () => {
  it('serves suspects normally and flags the 20th in an hour, updating on the 21st', async () => {
    const kinds = [null, 'v1;w1;i0;t5000', 'v1;w0;i1;t500', 'garbage'];
    // Human-looking conversations are never counted.
    for (let i = 0; i < 25; i++) {
      clock += 3_000; // stay under the per-minute conversation limit
      expect((await start(TENANT_B, randomUUID(), HUMAN)).statusCode).toBe(201);
    }
    for (let i = 0; i < 19; i++) {
      clock += 3_000;
      expect((await start(TENANT_B, randomUUID(), kinds[i % kinds.length]!)).statusCode).toBe(201);
    }
    expect(await alerts(TENANT_B)).toEqual([]);
    clock += 3_000;
    expect((await start(TENANT_B, randomUUID(), null)).statusCode).toBe(201);
    expect(await alerts(TENANT_B)).toEqual([
      { kind: 'automation_suspect', detail: { hour: expect.any(String), conversations: 20 } },
    ]);
    clock += 3_000;
    await start(TENANT_B, randomUUID(), 'v1;w1;i0;t9000');
    expect(await alerts(TENANT_B)).toEqual([
      { kind: 'automation_suspect', detail: { hour: expect.any(String), conversations: 21 } },
    ]);
  });

  it('allows the custom header in the CORS preflight', async () => {
    const pre = await app.inject({
      method: 'OPTIONS',
      url: '/widget/v1/conversations',
      headers: { origin: ORIGIN, 'access-control-request-method': 'POST' },
    });
    expect(pre.headers['access-control-allow-headers']).toContain('x-kaki-signals');
  });
});

describe('fail open (D6)', () => {
  it('a failing limiter lets conversations and messages through', async () => {
    failing = true;
    const visitor = randomUUID();
    const res = await start(TENANT_A, visitor, null);
    expect(res.statusCode).toBe(201);
    expect((await send(TENANT_A, visitor, res.json().conversationId, 1)).statusCode).toBe(201);
  });
});
