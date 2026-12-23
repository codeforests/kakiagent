/**
 * Home dashboard metrics against real Postgres (DSH-01; FEAT-065 AC-1–AC-4, AC-6, AC-7).
 * Every case passes an explicit `now` (STATE.md: dated queries take `now`).
 */
import { randomUUID } from 'node:crypto';
import { withTenant, type Tx } from '@kaki/db';
import { startTestDatabase, TENANT_A, TENANT_B, type TestDatabase } from '@kaki/db/testing';
import { audit, auditCode } from '@kaki/governance';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { homeMetrics, type HomeMetricsInput } from '../src/index.js';

let tdb: TestDatabase;
let owner: pg.Client;

const DAY = 86_400_000;
/** A Wednesday, 12:00 in Singapore. */
const NOW = new Date('2031-03-12T04:00:00.000Z');
const ago = (days: number, extraMs = 0) => new Date(NOW.getTime() - days * DAY + extraMs);
const AGENT = randomUUID();
const OTHER_AGENT = randomUUID();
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
  for (const id of [AGENT, OTHER_AGENT]) {
    await owner.query(`insert into users (id, email) values ($1, $2)`, [id, `${id}@test.test`]);
    await owner.query(
      `insert into memberships (tenant_id, user_id, role, status) values ($1, $2, 'agent', 'active')`,
      [TENANT_A, id],
    );
  }
});
afterAll(async () => {
  await owner?.end();
  await tdb?.stop();
});
beforeEach(async () => {
  await owner.query(`truncate conversations, contacts cascade`);
  await owner.query(`update business_profiles set hours = null`);
});

const q = async (text: string, args: unknown[] = []) => (await owner.query(text, args)).rows;

async function contact(t: string, name: string | null = null): Promise<string> {
  const id = randomUUID();
  await q(`insert into contacts (tenant_id, id, name) values ($1, $2, $3)`, [t, id, name]);
  return id;
}

async function conv(
  t: string,
  o: { created?: Date; closed?: Date; contact?: string; channel?: string } = {},
): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into conversations (tenant_id, id, channel, visitor_id, contact_id, created_at, status, closed_at, close_reason)
     values ($1, $2, $3, gen_random_uuid(), $4, $5, $6, $7, $8)`,
    [
      t,
      id,
      o.channel ?? 'widget',
      o.contact ?? null,
      o.created ?? ago(20),
      o.closed ? 'closed' : 'ai',
      o.closed ?? null,
      o.closed ? 'inactive' : null,
    ],
  );
  return id;
}

async function escalation(
  t: string,
  conversation: string,
  o: { created?: Date; resolved?: boolean; assignee?: string; urgent?: boolean } = {},
) {
  await q(
    `insert into escalations (tenant_id, conversation_id, source, urgent, after_hours, created_at,
                              assignee_user_id, resolved_at, resolution)
     values ($1, $2, 'visitor_asked', $3, false, $4, $5, $6, $7)`,
    [
      t,
      conversation,
      o.urgent ?? false,
      o.created ?? ago(1),
      o.assignee ?? null,
      o.resolved ? NOW : null,
      o.resolved ? 'closed' : null,
    ],
  );
}

async function staffMessage(t: string, conversation: string, user: string, at: Date) {
  await q(
    `insert into messages (tenant_id, conversation_id, author, author_user_id, body, created_at)
     values ($1, $2, 'staff', $3, 'Hello', $4)`,
    [t, conversation, user, at],
  );
}

async function approval(
  t: string,
  conversation: string,
  o: { created?: Date; decided?: Date; sla?: Date; kind?: string } = {},
): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into approvals (tenant_id, id, conversation_id, kind, request, draft, prices, created_at,
                            sla_due_at, expires_at, status, decided_at)
     values ($1, $2, $3, $4, '{}', '{}', '[]', $5, $6, $7, $8, $9)`,
    [
      t,
      id,
      conversation,
      o.kind ?? 'quote',
      o.created ?? ago(1),
      o.sla ?? new Date(NOW.getTime() + 3_600_000),
      new Date(NOW.getTime() + DAY),
      o.decided ? 'approved' : 'pending',
      o.decided ?? null,
    ],
  );
  return id;
}

async function lead(t: string, created: Date, superseded = false): Promise<string> {
  const k = await contact(t);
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
    `insert into leads (tenant_id, id, contact_id, consent_id, need, created_at, status)
     values ($1, $2, $3, $4, 'Cake', $5, $6)`,
    [t, id, k, consent, created, superseded ? 'lost' : 'new'],
  );
  if (superseded) {
    const survivor = await lead(t, ago(30));
    await q(`update leads set superseded_by = $2 where id = $1`, [id, survivor]);
  }
  return id;
}

async function takeover(t: string, conversation: string) {
  await withTenant(tdb.zone('dashboard'), t, (tx) =>
    audit.append(tx, t, {
      action: 'conversation.state_changed',
      actorType: 'user',
      actorId: OWNER,
      subjectType: 'conversation',
      subjectId: conversation,
      payload: { from: auditCode('ai'), to: auditCode('human'), reason: null },
    }),
  );
}

function metrics(over: Partial<HomeMetricsInput> = {}, tenant = TENANT_A) {
  const input: HomeMetricsInput = {
    tenantId: tenant,
    userId: OWNER,
    scope: 'business',
    canApprove: true,
    now: NOW,
    ...over,
  };
  return withTenant(tdb.zone('dashboard'), tenant, (tx: Tx) => homeMetrics(tx, input));
}

describe('KPI windows (AC-1)', () => {
  it('counts conversations and escalations per window, boundary rows in the later one, per tenant', async () => {
    // Current window: 2 (one exactly at now − 7d); previous: 1 (exactly at now − 14d); older: ignored.
    const c1 = await conv(TENANT_A, { created: ago(7) });
    await conv(TENANT_A, { created: ago(1) });
    const c3 = await conv(TENANT_A, { created: ago(14) });
    await conv(TENANT_A, { created: ago(14, -1) });
    await conv(TENANT_A, { created: new Date(NOW.getTime() + 1000) }); // after now
    await escalation(TENANT_A, c1, { created: ago(7) });
    await escalation(TENANT_A, c3, { created: ago(10), resolved: true });
    // Tenant B's rows never count.
    const b = await conv(TENANT_B, { created: ago(1) });
    await escalation(TENANT_B, b, { created: ago(1) });

    const m = await metrics();
    expect(m.scope).toBe('business');
    expect(m.generatedAt).toBe(NOW.toISOString());
    expect(m.windowStart).toBe(ago(7).toISOString());
    expect(m.kpis.conversations).toEqual({ value: 2, previous: 1 });
    expect(m.kpis.escalations).toEqual({ value: 1, previous: 1 });

    const mb = await metrics({}, TENANT_B);
    expect(mb.kpis.conversations).toEqual({ value: 1, previous: 0 });
    expect(mb.kpis.escalations).toEqual({ value: 1, previous: 0 });
  });
});

describe('AI resolution (AC-2)', () => {
  it('excludes escalated, staff-answered, taken-over, pending-at-close and thumbs-down conversations', async () => {
    const closed = ago(2);
    const escalated = await conv(TENANT_A, { closed });
    await escalation(TENANT_A, escalated, { created: ago(3), resolved: true });
    const staff = await conv(TENANT_A, { closed });
    await staffMessage(TENANT_A, staff, OWNER, ago(3));
    const taken = await conv(TENANT_A, { closed });
    await takeover(TENANT_A, taken);
    const pendingAtClose = await conv(TENANT_A, { closed });
    await approval(TENANT_A, pendingAtClose, { created: ago(3), decided: ago(1) });
    const thumbs = await conv(TENANT_A, { closed });
    await q(
      `insert into corrections (tenant_id, source_type, proposed_by, conversation_ref, proposed_change)
       values ($1, 'thumbs_down', 'system', $2, '{"question":"cake"}')`,
      [TENANT_A, thumbs],
    );
    await conv(TENANT_A, { closed }); // resolved: nothing happened
    const decidedBefore = await conv(TENANT_A, { closed });
    await approval(TENANT_A, decidedBefore, { created: ago(4), decided: ago(3) }); // resolved
    await conv(TENANT_A, { closed: ago(9) }); // previous window, resolved
    await conv(TENANT_A, { created: ago(1) }); // open: not counted
    await conv(TENANT_B, { closed }); // other tenant

    const m = await metrics();
    expect(m.kpis.aiResolution).toEqual({
      resolved: 2,
      closed: 7,
      previousResolved: 1,
      previousClosed: 1,
    });
  });

  it('reports closed = 0 when nothing closed', async () => {
    await conv(TENANT_A, { created: ago(1) });
    const m = await metrics();
    expect(m.kpis.aiResolution).toEqual({
      resolved: 0,
      closed: 0,
      previousResolved: 0,
      previousClosed: 0,
    });
  });
});

describe('leads (AC-3)', () => {
  it('counts leads once, superseded excluded; after-hours is null without hours', async () => {
    await lead(TENANT_A, ago(1));
    await lead(TENANT_A, ago(2), true);
    await lead(TENANT_A, ago(10));
    const m = await metrics();
    // The superseded lead's survivor was created 30 days ago, outside both windows.
    expect(m.kpis.leads).toEqual({ value: 1, previous: 1, afterHours: null });
  });

  it('counts a lead created while the business was closed in afterHours', async () => {
    const day = [{ open: '09:00', close: '17:00' }];
    const hours = Object.fromEntries(
      ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].map((d) => [d, day]),
    );
    await q(`update business_profiles set hours = $2 where tenant_id = $1`, [
      TENANT_A,
      JSON.stringify(hours),
    ]);
    // Tue 10 Mar 2031: 03:00 SGT (closed) and 12:00 SGT (open).
    await lead(TENANT_A, new Date('2031-03-09T19:00:00.000Z'));
    await lead(TENANT_A, new Date('2031-03-10T04:00:00.000Z'));
    const m = await metrics();
    expect(m.kpis.leads).toEqual({ value: 2, previous: 0, afterHours: 1 });
  });
});

describe('pending approvals (AC-4)', () => {
  it('counts pending and overdue, and is null without approval rights', async () => {
    await approval(TENANT_A, await conv(TENANT_A), { sla: ago(0, -60_000) }); // overdue
    await approval(TENANT_A, await conv(TENANT_A));
    await approval(TENANT_A, await conv(TENANT_A), { decided: ago(1) });
    await approval(TENANT_B, await conv(TENANT_B));
    const m = await metrics();
    expect(m.kpis.pendingApprovals).toEqual({ value: 2, overdue: 1 });
    expect(m.needsYou.approvals).toBe(2);

    const agent = await metrics({ userId: AGENT, scope: 'own', canApprove: false });
    expect(agent.kpis.pendingApprovals).toBeNull();
    expect(agent.needsYou.approvals).toBe(0);
    expect(agent.needsYou.items.some((i) => i.kind === 'approval')).toBe(false);
  });
});

describe('Agent own scope (AC-6)', () => {
  it('counts conversations they replied in and escalations assigned to them only', async () => {
    const mine1 = await conv(TENANT_A, { created: ago(3) });
    await staffMessage(TENANT_A, mine1, AGENT, ago(2));
    await staffMessage(TENANT_A, mine1, AGENT, ago(1)); // same conversation: once
    const mine2 = await conv(TENANT_A, { created: ago(12) });
    await staffMessage(TENANT_A, mine2, AGENT, ago(9));
    const theirs = await conv(TENANT_A, { created: ago(2) });
    await staffMessage(TENANT_A, theirs, OTHER_AGENT, ago(1));
    await escalation(TENANT_A, mine1, { created: ago(2), assignee: AGENT });
    await escalation(TENANT_A, theirs, { created: ago(1), assignee: OTHER_AGENT });
    const nobody = await conv(TENANT_A, { created: ago(1) });
    await escalation(TENANT_A, nobody, { created: ago(1) });

    const m = await metrics({ userId: AGENT, scope: 'own', canApprove: false });
    expect(m.scope).toBe('own');
    expect(m.kpis.conversations).toEqual({ value: 1, previous: 1 });
    expect(m.kpis.escalations).toEqual({ value: 1, previous: 0 });
    expect(m.kpis.aiResolution).toBeNull();
    expect(m.kpis.leads).toBeNull();
    // Needs you: assigned to me or to nobody.
    const ids = m.needsYou.items.map((i) => (i.kind === 'escalation' ? i.conversationId : ''));
    expect(ids.sort()).toEqual([mine1, nobody].sort());
    expect(m.needsYou.escalations).toBe(2);
    const mine = m.needsYou.items.find(
      (i) => i.kind === 'escalation' && i.conversationId === mine1,
    );
    expect(mine).toMatchObject({ mine: true });
  });
});

describe('Needs you (AC-7)', () => {
  it('lists ≤ 5 open escalations (urgent, then oldest) then ≤ 5 pending approvals (earliest SLA)', async () => {
    const convs: string[] = [];
    for (let i = 0; i < 7; i++) {
      const k = await contact(TENANT_A, `Visitor ${i}`);
      const c = await conv(TENANT_A, { contact: k, channel: i === 0 ? 'email' : 'widget' });
      convs.push(c);
      await escalation(TENANT_A, c, { created: ago(1, i * 60_000), urgent: i === 6 });
    }
    const resolved = await conv(TENANT_A);
    await escalation(TENANT_A, resolved, { created: ago(5), resolved: true });
    const approvals: string[] = [];
    for (let i = 0; i < 6; i++) {
      // SLA order is the reverse of insertion; SLAs within 30 minutes are urgent.
      approvals.push(
        await approval(TENANT_A, await conv(TENANT_A), {
          sla: new Date(NOW.getTime() + (6 - i) * 10 * 60_000),
          kind: i % 2 ? 'discount' : 'quote',
        }),
      );
    }
    await approval(TENANT_A, await conv(TENANT_A), { decided: ago(1) });

    const m = await metrics();
    const esc = m.needsYou.items.filter((i) => i.kind === 'escalation');
    const app = m.needsYou.items.filter((i) => i.kind === 'approval');
    expect(m.needsYou.items.length).toBe(10);
    expect(m.needsYou.items.slice(0, 5).every((i) => i.kind === 'escalation')).toBe(true);
    expect(esc.map((i) => i.conversationId)).toEqual([convs[6], ...convs.slice(0, 4)]);
    expect(esc[0]).toMatchObject({ urgent: true, contactName: 'Visitor 6', mine: false });
    expect(esc[1]).toMatchObject({ channel: 'email', contactName: 'Visitor 0', urgent: false });
    expect(m.needsYou.escalations).toBe(7);
    expect(app.map((i) => i.approvalId)).toEqual(approvals.slice(1).reverse());
    expect(app.map((i) => i.urgent)).toEqual([true, true, true, false, false]);
    expect(m.needsYou.approvals).toBe(6);
    expect(
      m.needsYou.items.some((i) => i.kind === 'escalation' && i.conversationId === resolved),
    ).toBe(false);
  });
});
