/**
 * The per-conversation turn limit (GOV-13; FEAT-071 §5.2, D2; AC-3): over the limit, a
 * Telegram conversation's turn calls no model, stores one `rate_limited` notice (delivered
 * through `message_deliveries`), not again for the next message, and audits a code; a
 * thrown limiter lets the turn run.
 */
import { randomUUID } from 'node:crypto';
import { startTestDatabase, TENANT_A, type TestDatabase } from '@kaki/db/testing';
import {
  createFakeProvider,
  createGateway,
  defaultRegistry,
  type GenerateRequest,
} from '@kaki/llm-gateway';
import { memoryRateLimiter } from '@kaki/platform';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fakeTriage, fakeVisitorResponder, runVisitorTurn, texts } from '../src/index.js';

let tdb: TestDatabase;
let owner: pg.Client;
let conversationId: string;
const q = async (sql: string, args: unknown[] = []) => (await owner.query(sql, args)).rows;

const calls = { generate: 0, embed: 0 };
const gateway = createGateway(defaultRegistry('fake'), [
  createFakeProvider((req: GenerateRequest) => {
    calls.generate++;
    return req.model === 'triage' ? fakeTriage(req) : fakeVisitorResponder(req);
  }),
]);
const llm: typeof gateway = {
  ...gateway,
  embed: (req) => {
    calls.embed++;
    return gateway.embed(req);
  },
};

const rl = memoryRateLimiter();
const PER_MIN = 20;
const limiter = {
  allow: async (_t: string, c: string) => (await rl.hit(`rl:turn:${c}`, PER_MIN, 60_000)).allowed,
};

async function visitorMessage(text: string) {
  return (
    await q(
      `insert into messages (tenant_id, conversation_id, author, body) values ($1, $2, 'visitor', $3) returning id`,
      [TENANT_A, conversationId, text],
    )
  )[0]!.id as string;
}
const turn = (messageId: string, turnLimiter = limiter) =>
  runVisitorTurn(
    {
      zdb: tdb.zone('visitor'),
      llm,
      turnLimiter,
      clock: () => new Date('2026-11-04T03:00:00Z'),
    },
    { tenantId: TENANT_A, conversationId, messageId },
  );
const notices = () =>
  q(
    `select id, notice, notice_kind from messages where conversation_id = $1 and notice_kind = 'rate_limited'`,
    [conversationId],
  );

beforeAll(async () => {
  tdb = await startTestDatabase();
  owner = new pg.Client({ connectionString: tdb.ownerUrl });
  await owner.connect();
  const day = [{ open: '00:00', close: '24:00' }];
  await q(`update business_profiles set hours = $2 where tenant_id = $1`, [
    TENANT_A,
    { mon: day, tue: day, wed: day, thu: day, fri: day, sat: day, sun: day },
  ]);
  const c = await q(
    `insert into channel_connections (tenant_id, kind, state, offline_mode, health)
     values ($1, 'telegram', 'live', 'hidden', 'ok') returning id`,
    [TENANT_A],
  );
  await q(
    `insert into telegram_settings (tenant_id, connection_id, bot_id, bot_username, bot_name, webhook_secret_hash)
     values ($1, $2, 4343, 'kaki_bakery_bot', 'Kaki Bakery', $3)`,
    [TENANT_A, c[0]!.id, Buffer.alloc(32)],
  );
  conversationId = (
    await q(
      `insert into conversations (tenant_id, channel, visitor_id) values ($1, 'telegram', $2) returning id`,
      [TENANT_A, randomUUID()],
    )
  )[0]!.id;
});
afterAll(async () => {
  await owner?.end();
  await tdb?.stop();
});

describe('turn limit (AC-3)', () => {
  it('the 21st message in a minute calls no model and stores one notice, not repeated', async () => {
    // The first 20 turns of the minute (their content doesn't matter here).
    for (let i = 0; i < PER_MIN; i++)
      expect(await limiter.allow(TENANT_A, conversationId)).toBe(true);

    const m21 = await visitorMessage('What time do you open?');
    const before = { ...calls };
    const r21 = await turn(m21);
    expect(calls).toEqual(before);
    expect(r21?.outcome).toBe('rate_limited');
    expect(r21?.plan).toBeNull();
    const stored = await notices();
    expect(stored).toEqual([
      { id: r21!.message.id, notice: texts.rateLimited, notice_kind: 'rate_limited' },
    ]);
    // Delivered like any non-visitor message of a Telegram conversation.
    expect(
      await q(`select status from message_deliveries where message_id = $1`, [r21!.message.id]),
    ).toHaveLength(1);

    const m22 = await visitorMessage('Hello?');
    expect(await turn(m22)).toBeNull();
    expect(calls).toEqual(before);
    expect(await notices()).toHaveLength(1);
    // The visitor's messages stay for staff; each refusal is audited as a code.
    expect(
      await q(`select count(*)::int n from messages where id = any($1)`, [[m21, m22]]),
    ).toEqual([{ n: 2 }]);
    const audited = await q(
      `select subject_refs from audit_entries where event_type = 'guardrail.rate_limited' order by seq`,
    );
    expect(audited).toHaveLength(2);
    expect(audited[0]!.subject_refs.join(' ')).toContain(m21);
    expect(audited[1]!.subject_refs.join(' ')).toContain(m22);
  });

  it('a thrown limiter lets the turn run', async () => {
    const m = await visitorMessage('What time do you open?');
    const before = calls.generate;
    const r = await turn(m, {
      allow: async () => {
        throw new Error('valkey down');
      },
    });
    expect(r?.outcome).not.toBe('rate_limited');
    expect(calls.generate).toBeGreaterThan(before);
  });
});
