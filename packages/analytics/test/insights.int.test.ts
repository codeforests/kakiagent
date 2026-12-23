/**
 * Insights figures against real Postgres (DSH-02, APR-05, UC-37; FEAT-066 AC-1–AC-9).
 * Every case passes an explicit `now` (STATE.md: dated queries take `now`).
 */
import { randomUUID } from 'node:crypto';
import { withTenant, type Tx } from '@kaki/db';
import { startTestDatabase, TENANT_A, TENANT_B, type TestDatabase } from '@kaki/db/testing';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { insightsMetrics, rangeOf, type InsightsInput } from '../src/index.js';

let tdb: TestDatabase;
let owner: pg.Client;

/** Wednesday 2031-03-12, 12:00 in Singapore. */
const NOW = new Date('2031-03-12T04:00:00.000Z');
/** 2031-03-01 … 2031-03-10 SGT = [2031-02-28T16:00Z, 2031-03-10T16:00Z). */
const RANGE = { from: '2031-03-01', to: '2031-03-10' };
const at = (iso: string) => new Date(iso);
const IN = at('2031-03-05T04:00:00Z');
const OUT = at('2031-03-11T04:00:00Z');
const AGENT = randomUUID();
let OWNER = '';

beforeAll(async () => {
  tdb = await startTestDatabase();
  owner = new pg.Client({ connectionString: tdb.ownerUrl });
  await owner.connect();
  OWNER = (
    await owner.query(`select user_id from memberships where tenant_id = $1 and role = 'owner'`, [
      TENANT_A,
    ])
  ).rows[0]!.user_id as string;
  await owner.query(`insert into users (id, email) values ($1, $2)`, [AGENT, `${AGENT}@test.test`]);
  await owner.query(
    `insert into memberships (tenant_id, user_id, role, status) values ($1, $2, 'agent', 'active')`,
    [TENANT_A, AGENT],
  );
});
afterAll(async () => {
  await owner?.end();
  await tdb?.stop();
});
beforeEach(async () => {
  await owner.query(`truncate conversations, contacts, corrections cascade`);
});

const q = async (text: string, args: unknown[] = []) => (await owner.query(text, args)).rows;

async function conv(t: string, created: Date, channel = 'widget'): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into conversations (tenant_id, id, channel, visitor_id, created_at)
     values ($1, $2, $3, gen_random_uuid(), $4)`,
    [t, id, channel, created],
  );
  return id;
}

async function message(
  t: string,
  conversation: string,
  o: {
    author: 'visitor' | 'agent' | 'staff';
    at: Date;
    user?: string;
    facts?: string[];
    tasks?: string[];
    replyTo?: string;
    gap?: 'unavailable' | 'unsure' | 'escalated';
    gapItem?: string;
    body?: string;
  },
): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into messages (tenant_id, id, conversation_id, author, author_user_id, body, created_at,
                           fact_ids, task_kinds, in_reply_to, gap_reason, gap_embedding, gap_correction_id)
     values ($1, $2, $3, $4, $5, $6, $7, coalesce($8::uuid[], '{}'), coalesce($9::text[], '{}'), $10, $11,
             case when $11::text is null then null else array_fill(0.01::real, array[1024])::vector end, $12)`,
    [
      t,
      id,
      conversation,
      o.author,
      o.user ?? null,
      o.body ?? 'Hello',
      o.at,
      o.facts ?? null,
      o.tasks ?? null,
      o.replyTo ?? null,
      o.gap ?? null,
      o.gapItem ?? null,
    ],
  );
  return id;
}

async function correction(
  t: string,
  source: 'thumbs_down' | 'coverage_gap',
  o: { at?: Date; conversation?: string; open?: boolean } = {},
): Promise<string> {
  const id = randomUUID();
  const open = o.open ?? true;
  await q(
    `insert into corrections (tenant_id, id, source_type, proposed_by, conversation_ref, proposed_change,
                              created_at, status, decided_at)
     values ($1, $2, $3, 'system', $4, '{"question":"cake"}', $5, $6, $7)`,
    [
      t,
      id,
      source,
      o.conversation ?? null,
      o.at ?? IN,
      open ? 'open' : 'dismissed',
      open ? null : IN,
    ],
  );
  return id;
}

async function lead(t: string, conversation: string, created: Date, superseded = false) {
  const k = randomUUID();
  await q(`insert into contacts (tenant_id, id) values ($1, $2)`, [t, k]);
  const wording = randomUUID();
  await q(
    `insert into wording_versions (tenant_id, id, kind, seq, content)
     values ($1, $2, 'marketing_consent', (select coalesce(max(seq), 0) + 1 from wording_versions where tenant_id = $1 and kind = 'marketing_consent'), '{}')`,
    [t, wording],
  );
  const consent = randomUUID();
  await q(
    `insert into consents (tenant_id, id, contact_id, purpose, decision, wording_id, channel)
     values ($1, $2, $3, 'enquiry', 'agreed', $4, 'widget')`,
    [t, consent, k, wording],
  );
  const id = randomUUID();
  await q(
    `insert into leads (tenant_id, id, contact_id, consent_id, conversation_id, need, created_at, status)
     values ($1, $2, $3, $4, $5, 'Cake', $6, $7)`,
    [t, id, k, consent, conversation, created, superseded ? 'lost' : 'new'],
  );
  if (superseded) {
    const other = randomUUID();
    await q(
      `insert into leads (tenant_id, id, contact_id, consent_id, need, created_at, status)
       values ($1, $2, $3, $4, 'Cake', $5, 'new')`,
      [t, other, k, consent, created],
    );
    await q(`update leads set superseded_by = $2 where id = $1`, [id, other]);
  }
}

async function escalation(t: string, conversation: string, created: Date, assignee?: string) {
  await q(
    `insert into escalations (tenant_id, conversation_id, source, urgent, after_hours, created_at, assignee_user_id)
     values ($1, $2, 'visitor_asked', false, false, $3, $4)`,
    [t, conversation, created, assignee ?? null],
  );
}

function metrics(over: Partial<InsightsInput> = {}, range = RANGE, tenant = TENANT_A) {
  const input: InsightsInput = {
    tenantId: tenant,
    userId: OWNER,
    role: 'owner',
    canApprove: true,
    kbManage: true,
    range: rangeOf(range, NOW),
    now: NOW,
    ...over,
  };
  return withTenant(tdb.zone('dashboard'), tenant, (tx: Tx) => insightsMetrics(tx, input));
}

const seconds = (base: Date, s: number) => new Date(base.getTime() + s * 1000);

describe('trend by channel (AC-1, AC-2)', () => {
  it('counts each conversation once in its SGT day and channel; boundaries; other tenants never', async () => {
    await conv(TENANT_A, at('2031-02-28T16:00:00Z')); // 00:00 SGT on from: counts, bucket 0
    await conv(TENANT_A, at('2031-02-28T15:59:59Z')); // before from
    await conv(TENANT_A, at('2031-03-10T15:59:59Z')); // 23:59:59 SGT on to: counts, last bucket
    await conv(TENANT_A, at('2031-03-10T16:00:00Z')); // 00:00 SGT the next day
    await conv(TENANT_A, IN, 'email');
    await conv(TENANT_B, IN);
    const m = await metrics();
    expect(m.trend.buckets).toHaveLength(10);
    const widget = m.trend.channels.find((c) => c.channel === 'widget')!;
    const email = m.trend.channels.find((c) => c.channel === 'email')!;
    const telegram = m.trend.channels.find((c) => c.channel === 'telegram')!;
    expect(widget.counts).toEqual([1, 0, 0, 0, 0, 0, 0, 0, 0, 1]);
    expect(widget.total).toBe(2);
    expect(email.counts[4]).toBe(1);
    expect(telegram).toEqual({ channel: 'telegram', total: 0, counts: Array(10).fill(0) });
    expect(m.trend.total).toBe(3);
    expect((await metrics({}, RANGE, TENANT_B)).trend.total).toBe(1);
  });

  it('buckets by Monday weeks beyond 92 days, every bucket present', async () => {
    await conv(TENANT_A, at('2030-12-10T04:00:00Z')); // Tuesday, first week (Mon 2030-12-09)
    await conv(TENANT_A, at('2031-03-11T04:00:00Z')); // Wednesday, last week (Mon 2031-03-10)
    const m = await metrics({}, { from: '2030-12-10', to: '2031-03-12' });
    expect(m.range.bucket).toBe('week');
    const widget = m.trend.channels.find((c) => c.channel === 'widget')!;
    expect(widget.counts.length).toBe(m.trend.buckets.length);
    expect(widget.counts[0]).toBe(1);
    expect(widget.counts.at(-1)).toBe(1);
    expect(widget.total).toBe(2);
  });
});

describe('top questions (AC-3)', () => {
  it('ranks facts by answer replies in the range; a fact twice in one reply counts once', async () => {
    const [f1, f2] = [randomUUID(), randomUUID()];
    const c = await conv(TENANT_A, IN);
    await message(TENANT_A, c, { author: 'agent', at: IN, facts: [f1, f1], tasks: ['answer'] });
    await message(TENANT_A, c, { author: 'agent', at: IN, facts: [f1, f2], tasks: ['answer'] });
    await message(TENANT_A, c, { author: 'agent', at: IN, facts: [f2], tasks: ['capture_lead'] });
    await message(TENANT_A, c, { author: 'agent', at: OUT, facts: [f2], tasks: ['answer'] });
    const m = await metrics();
    expect(m.topQuestions).toEqual([
      { factId: f1, answers: 2 },
      { factId: f2, answers: 1 },
    ]);
  });
});

describe('unanswered topics (AC-4)', () => {
  it('counts gap asks by reason, ungrouped, and top topics with their open flag; null for Agents', async () => {
    const c = await conv(TENANT_A, IN);
    const open = await correction(TENANT_A, 'coverage_gap');
    const fixed = await correction(TENANT_A, 'coverage_gap', { open: false });
    for (let i = 0; i < 2; i++) {
      await message(TENANT_A, c, { author: 'visitor', at: IN, gap: 'unavailable', gapItem: fixed });
    }
    await message(TENANT_A, c, { author: 'visitor', at: IN, gap: 'unsure', gapItem: open });
    await message(TENANT_A, c, { author: 'visitor', at: IN, gap: 'escalated' });
    await message(TENANT_A, c, { author: 'visitor', at: OUT, gap: 'unsure', gapItem: open });
    const m = await metrics();
    expect(m.unanswered).toEqual({
      asks: 4,
      ungrouped: 1,
      byReason: { unavailable: 2, unsure: 1, escalated: 1 },
      topics: [
        { correctionId: fixed, asks: 2, open: false },
        { correctionId: open, asks: 1, open: true },
      ],
    });
    expect((await metrics({ kbManage: false })).unanswered).toBeNull();
    expect((await metrics({ role: 'agent', userId: AGENT })).unanswered).toBeNull();
  });
});

describe('conversion (AC-5)', () => {
  it('counts conversations in the range with a live lead, by channel', async () => {
    const a = await conv(TENANT_A, IN);
    await lead(TENANT_A, a, IN);
    const b = await conv(TENANT_A, IN, 'telegram');
    await lead(TENANT_A, b, IN, true); // superseded
    await conv(TENANT_A, IN);
    const late = await conv(TENANT_A, at('2031-02-20T04:00:00Z')); // before the range
    await lead(TENANT_A, late, IN);
    const m = await metrics();
    expect(m.conversion!.conversations).toBe(3);
    expect(m.conversion!.withLead).toBe(1);
    expect(m.conversion!.byChannel).toEqual([
      { channel: 'widget', conversations: 2, withLead: 1 },
      { channel: 'email', conversations: 0, withLead: 0 },
      { channel: 'telegram', conversations: 1, withLead: 0 },
    ]);
  });
});

describe('response times (AC-6)', () => {
  it('AI reply time and staff reply time match hand-computed median and p90', async () => {
    const c = await conv(TENANT_A, IN);
    for (const s of [10, 20, 30, 40, 50]) {
      const v = await message(TENANT_A, c, { author: 'visitor', at: IN });
      await message(TENANT_A, c, { author: 'agent', at: seconds(IN, s), replyTo: v });
    }
    const v = await message(TENANT_A, c, { author: 'visitor', at: OUT });
    await message(TENANT_A, c, { author: 'agent', at: seconds(OUT, 5), replyTo: v }); // out of range
    const e1 = await conv(TENANT_A, IN);
    await escalation(TENANT_A, e1, IN);
    await message(TENANT_A, e1, { author: 'staff', at: seconds(IN, -30), user: OWNER }); // before: ignored
    await message(TENANT_A, e1, { author: 'staff', at: seconds(IN, 60), user: OWNER });
    await message(TENANT_A, e1, { author: 'staff', at: seconds(IN, 90), user: OWNER });
    const e2 = await conv(TENANT_A, IN);
    await escalation(TENANT_A, e2, IN);
    await message(TENANT_A, e2, { author: 'staff', at: seconds(IN, 180), user: AGENT });
    const e3 = await conv(TENANT_A, IN);
    await escalation(TENANT_A, e3, IN); // unanswered
    const m = await metrics();
    // percentile_cont: median of 10..50 = 30; p90 = 40 + 0.6 × 10 = 46.
    expect(m.responseTimes.ai).toEqual({ count: 5, medianSeconds: 30, p90Seconds: 46 });
    // Staff: 60 and 180 → median 120, p90 = 60 + 0.9 × 120 = 168.
    expect(m.responseTimes.staff).toEqual({
      count: 2,
      medianSeconds: 120,
      p90Seconds: 168,
      unanswered: 1,
    });
  });

  it('reports nulls with no data', async () => {
    const m = await metrics();
    expect(m.responseTimes.ai).toEqual({ count: 0, medianSeconds: null, p90Seconds: null });
    expect(m.responseTimes.staff.unanswered).toBe(0);
  });
});

describe('visitor feedback (AC-7)', () => {
  it('counts thumbs-down corrections in the range and distinct conversations', async () => {
    const [a, b] = [await conv(TENANT_A, IN), await conv(TENANT_A, IN)];
    await correction(TENANT_A, 'thumbs_down', { conversation: a });
    await correction(TENANT_A, 'thumbs_down', { conversation: a });
    await correction(TENANT_A, 'thumbs_down', { conversation: b });
    await correction(TENANT_A, 'thumbs_down', { conversation: b, at: OUT });
    await correction(TENANT_A, 'coverage_gap', { conversation: b });
    expect((await metrics()).feedback).toEqual({ thumbsDown: 3, conversations: 2 });
  });
});

describe('Agent own stats (AC-9)', () => {
  it('trends conversations they replied in and staff time for escalations assigned to them only', async () => {
    const mine = await conv(TENANT_A, IN);
    await conv(TENANT_A, IN, 'email'); // nobody replied: not theirs
    await message(TENANT_A, mine, { author: 'staff', at: seconds(IN, 120), user: AGENT });
    await message(TENANT_A, mine, { author: 'staff', at: seconds(IN, 240), user: AGENT });
    await escalation(TENANT_A, mine, IN, AGENT);
    const theirs = await conv(TENANT_A, at('2031-03-06T04:00:00Z'));
    await message(TENANT_A, theirs, { author: 'staff', at: seconds(IN, 30), user: OWNER });
    await escalation(TENANT_A, theirs, IN, OWNER);
    const m = await metrics({ role: 'agent', userId: AGENT, canApprove: false, kbManage: false });
    expect(m.scope).toBe('own');
    expect(m.trend.total).toBe(1);
    expect(m.trend.channels.find((c) => c.channel === 'widget')!.counts[4]).toBe(1);
    expect(m.responseTimes.staff).toEqual({
      count: 1,
      medianSeconds: 120,
      p90Seconds: 120,
      unanswered: 0,
    });
    expect(m.topQuestions).toBeNull();
    expect(m.conversion).toBeNull();
    expect(m.feedback).toBeNull();
    expect(m.responseTimes.ai).toBeNull();
  });
});

const terms = (price: number, note = 'Friday') => ({
  lines: [
    {
      factId: null,
      factVersion: null,
      label: 'Cake',
      unit: null,
      quantity: 1,
      unitPriceCents: price,
    },
  ],
  discountPct: 0,
  note,
});

async function approval(
  t: string,
  o: {
    status: string;
    created?: Date;
    decideAfter?: number;
    by?: string;
    final?: object;
    reason?: string;
  },
) {
  const c = await conv(t, IN);
  const created = o.created ?? IN;
  const decided = o.decideAfter === undefined ? null : seconds(created, o.decideAfter);
  await q(
    `insert into approvals (tenant_id, conversation_id, kind, request, draft, final, prices, created_at,
                            sla_due_at, expires_at, status, decided_at, decided_by, reason)
     values ($1, $2, 'quote', '{}', $3, $4, '[]', $5, $6, $6, $7, $8, $9, $10)`,
    [
      t,
      c,
      JSON.stringify(terms(4500)),
      o.final ? JSON.stringify(o.final) : null,
      created,
      seconds(created, 86_400),
      o.status,
      decided,
      o.by ?? (decided ? OWNER : null),
      o.reason ?? null,
    ],
  );
}

describe('approval analytics (AC-8)', () => {
  it('counts the cohort created in the range, decide times, edit changes and latest reasons', async () => {
    await approval(TENANT_A, { status: 'approved', decideAfter: 60 });
    await approval(TENANT_A, {
      status: 'edited_approved',
      decideAfter: 120,
      final: terms(4000, 'Saturday'),
      reason: 'Regular customer',
      created: seconds(IN, 10),
    });
    await approval(TENANT_A, {
      status: 'edited_approved',
      decideAfter: 600,
      final: terms(4200),
      reason: '  ',
      created: seconds(IN, 20),
    });
    await approval(TENANT_A, {
      status: 'rejected',
      decideAfter: 300,
      reason: 'Too far',
      created: seconds(IN, 30),
      by: AGENT,
    });
    await approval(TENANT_A, { status: 'pending' });
    await approval(TENANT_A, { status: 'expired' });
    await approval(TENANT_A, { status: 'undeliverable', decideAfter: 5 });
    await approval(TENANT_A, { status: 'approved', decideAfter: 60, created: OUT }); // outside
    await approval(TENANT_B, { status: 'approved', decideAfter: 60 });
    const a = (await metrics()).approvals!;
    expect(a).toMatchObject({
      created: 7,
      pending: 1,
      approved: 1,
      editedApproved: 2,
      rejected: 1,
      expired: 1,
      undeliverable: 1,
      // Decided: 60, 120, 600, 300 → mean 270, median 210.
      meanDecideSeconds: 270,
      medianDecideSeconds: 210,
      editChanges: [
        { change: 'price', count: 2 },
        { change: 'note', count: 1 },
      ],
    });
    expect(a.latestReasons.map((r) => [r.status, r.reason])).toEqual([
      ['rejected', 'Too far'],
      ['edited_approved', 'Regular customer'],
    ]);
    expect((await metrics({ canApprove: false })).approvals).toBeNull();
  });

  it('gives an Agent with approval rights only their own decisions', async () => {
    await approval(TENANT_A, { status: 'approved', decideAfter: 60 });
    await approval(TENANT_A, { status: 'rejected', decideAfter: 90, reason: 'No', by: AGENT });
    const a = (await metrics({ role: 'agent', userId: AGENT, canApprove: true })).approvals!;
    expect(a.created).toBe(1);
    expect(a.rejected).toBe(1);
    expect(a.medianDecideSeconds).toBe(90);
  });
});
