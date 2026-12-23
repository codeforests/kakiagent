/**
 * `GET /api/v1/analytics` and `/analytics/export` (SCR-APP-034; DSH-02, APR-05, UC-37;
 * FEAT-066 AC-1, AC-3, AC-4, AC-8–AC-10): labels from kb and inbox, Agent own scope,
 * `invalid_range`, and the aggregate-only, audited CSV.
 */
import { sgtToday } from '@kaki/analytics';
import { AnalyticsView } from '@kaki/contracts';
import { startTestDatabase, type TestDatabase } from '@kaki/db/testing';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { buildApp } from '../src/app.js';
import { sessionCookie, testApp } from './support.js';

let tdb: TestDatabase;
let app: Awaited<ReturnType<typeof buildApp>>;
let owner: pg.Client;
let tenant: string;
let other: string;
const who: Record<string, string> = {};
const ids: Record<string, string> = {};
const DAY = 86_400_000;
const today = sgtToday(new Date());
const daysAgo = (n: number) => sgtToday(new Date(Date.now() - n * DAY));
const range = `from=${daysAgo(6)}&to=${today}`;
const QUESTION = 'MARKERQUESTION do you deliver to Jurong?';
const REASON = 'MARKERREASON price too low';

async function makeTenant(name: string): Promise<string> {
  const id = randomUUID();
  const slug = `ins-${id.slice(0, 8)}`;
  await owner.query(`insert into tenants (id, slug, name, widget_key) values ($1, $2, $3, $4)`, [
    id,
    slug,
    name,
    `wk_${slug}`,
  ]);
  return id;
}

const conv = async (t: string) =>
  (
    await owner.query<{ id: string }>(
      `insert into conversations (tenant_id, channel, visitor_id, created_at)
       values ($1, 'widget', gen_random_uuid(), now() - interval '1 hour') returning id`,
      [t],
    )
  ).rows[0]!.id;

beforeAll(async () => {
  tdb = await startTestDatabase();
  app = await testApp(tdb);
  owner = new pg.Client({ connectionString: tdb.ownerUrl });
  await owner.connect();
  tenant = await makeTenant('Insights Co');
  other = await makeTenant('Other Co');
  const slug = `ins-${tenant.slice(0, 8)}`;
  for (const [name, role] of [
    ['owner', 'owner'],
    ['agent', 'agent'],
  ] as const) {
    const user = await owner.query<{ id: string }>(
      `insert into users (email) values ($1) returning id`,
      [`${name}@${slug}.test`],
    );
    ids[name] = user.rows[0]!.id;
    await owner.query(
      `insert into memberships (tenant_id, user_id, role, approval_rights) values ($1, $2, $3, false)`,
      [tenant, ids[name], role],
    );
    who[name] = await sessionCookie(tdb, `${name}@${slug}.test`);
  }

  const c1 = await conv(tenant);
  const c2 = await conv(tenant);
  await conv(other);
  const fact = await owner.query<{ id: string }>(
    `insert into facts (tenant_id, type, status, value, source)
     values ($1, 'faq', 'approved', jsonb_build_object('question', 'Opening hours?', 'answer', 'Nine.'), 'website')
     returning id`,
    [tenant],
  );
  ids.fact = fact.rows[0]!.id;
  ids.gone = randomUUID(); // a fact deleted since
  await owner.query(
    `insert into messages (tenant_id, conversation_id, author, body, fact_ids, task_kinds, created_at)
     values ($1, $2, 'agent', 'Nine.', $3::uuid[], '{answer}', now() - interval '50 minutes'),
            ($1, $2, 'agent', 'Nine.', $4::uuid[], '{answer}', now() - interval '40 minutes')`,
    [tenant, c1, [ids.fact], [ids.fact, ids.gone]],
  );
  const gap = await owner.query<{ id: string }>(
    `insert into corrections (tenant_id, source_type, proposed_by, proposed_change)
     values ($1, 'coverage_gap', 'system', '{}') returning id`,
    [tenant],
  );
  ids.gap = gap.rows[0]!.id;
  await owner.query(
    `insert into messages (tenant_id, conversation_id, author, body, gap_reason, gap_embedding, gap_correction_id, created_at)
     values ($1, $2, 'visitor', $3, 'unavailable', array_fill(0.01::real, array[1024])::vector, $4, now() - interval '30 minutes')`,
    [tenant, c2, QUESTION, ids.gap],
  );
  await owner.query(
    `insert into approvals (tenant_id, conversation_id, kind, request, draft, prices, sla_due_at, expires_at,
                            status, decided_at, decided_by, reason, created_at)
     values ($1, $2, 'quote', '{}', '{}', '[]', now() + interval '1 hour', now() + interval '1 day',
             'rejected', now() - interval '5 minutes', $3, $4, now() - interval '20 minutes')`,
    [tenant, c2, ids.owner, REASON],
  );
});
afterAll(async () => {
  await app?.close();
  await owner?.end();
  await tdb?.stop();
});

const get = (url: string, cookie?: string) =>
  app.inject({ method: 'GET', url, headers: cookie ? { cookie } : {} });

describe('GET /api/v1/analytics', () => {
  it('gives the Owner the business view with fact labels and the newest gap question', async () => {
    const res = await get(`/api/v1/analytics?${range}`, who.owner);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    const view = AnalyticsView.parse(res.json());
    expect(view.scope).toBe('business');
    expect(view.range).toEqual({ from: daysAgo(6), to: today, days: 7, bucket: 'day' });
    expect(view.trend.total).toBe(2); // the other tenant's conversation never counts
    expect(view.topQuestions).toEqual([
      { factId: ids.fact, label: 'Opening hours?', answers: 2 },
      { factId: ids.gone, label: 'Removed fact', answers: 1 },
    ]);
    expect(view.unanswered!.topics).toEqual([
      { correctionId: ids.gap, question: QUESTION, asks: 1, open: true },
    ]);
    expect(view.approvals).toMatchObject({ created: 1, rejected: 1 });
    expect(view.approvals!.latestReasons[0]!.reason).toBe(REASON);
  });

  it('gives an Agent their own stats only', async () => {
    const view = AnalyticsView.parse((await get(`/api/v1/analytics?${range}`, who.agent)).json());
    expect(view.scope).toBe('own');
    expect(view.trend.total).toBe(0);
    expect(view.topQuestions).toBeNull();
    expect(view.unanswered).toBeNull();
    expect(view.conversion).toBeNull();
    expect(view.feedback).toBeNull();
    expect(view.approvals).toBeNull();
    expect(view.responseTimes.ai).toBeNull();
  });

  it('answers 400 invalid_range for bad ranges and 401 without a session', async () => {
    const tomorrow = sgtToday(new Date(Date.now() + DAY));
    for (const q of [
      `from=${today}&to=${daysAgo(1)}`,
      `from=${today}&to=${tomorrow}`,
      `from=${daysAgo(366)}&to=${today}`,
      `from=2031-02-30&to=${today}`,
      `from=${today}`,
    ]) {
      const res = await get(`/api/v1/analytics?${q}`, who.owner);
      expect(res.statusCode, q).toBe(400);
      expect(res.json().error).toBe('invalid_range');
    }
    expect(
      (await get(`/api/v1/analytics?from=${daysAgo(365)}&to=${today}`, who.owner)).statusCode,
    ).toBe(200);
    expect((await get(`/api/v1/analytics?${range}`)).statusCode).toBe(401);
  });
});

describe('GET /api/v1/analytics/export', () => {
  it('returns the same figures as CSV, with no question or reason text, and audits the export', async () => {
    const view = AnalyticsView.parse((await get(`/api/v1/analytics?${range}`, who.owner)).json());
    const res = await get(`/api/v1/analytics/export?${range}`, who.owner);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.headers['content-type']).toBe('text/csv; charset=utf-8');
    expect(res.headers['content-disposition']).toBe(
      `attachment; filename="insights-${daysAgo(6)}-to-${today}.csv"`,
    );
    const csv = res.body;
    expect(csv.startsWith('\uFEFFsection,metric,dimension,period_start,value\r\n')).toBe(true);
    expect(csv).toContain(`\r\ntrend,total,all,,${view.trend.total}\r\n`);
    expect(csv).toContain(`\r\ntop_questions,answers,Opening hours?,,2\r\n`);
    expect(csv).toContain(`\r\napprovals,rejected,all,,1\r\n`);
    expect(csv).not.toContain('MARKERQUESTION');
    expect(csv).not.toContain('MARKERREASON');

    const audit = await owner.query<{ payload: Record<string, unknown> }>(
      `select payload from audit_entries where tenant_id = $1 and event_type = 'analytics.exported'`,
      [tenant],
    );
    expect(audit.rows.map((r) => r.payload)).toEqual([
      { from: daysAgo(6), to: today, scope: 'business' },
    ]);
  });

  it('refuses a bad range without an audit entry', async () => {
    const res = await get(`/api/v1/analytics/export?from=${today}&to=${daysAgo(2)}`, who.agent);
    expect(res.statusCode).toBe(400);
    const n = await owner.query(
      `select 1 from audit_entries where tenant_id = $1 and event_type = 'analytics.exported' and actor_ref = $2`,
      [tenant, ids.agent],
    );
    expect(n.rowCount).toBe(0);
  });
});
