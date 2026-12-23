/**
 * `GET /api/v1/home` (SCR-APP-013; DSH-01; FEAT-065 AC-4, AC-5, AC-6): the business view for
 * Owners and Admins, own stats for Agents, KB health and the pending count equal to the
 * Review and Approvals figures.
 */
import { startTestDatabase, type TestDatabase } from '@kaki/db/testing';
import { HomeView } from '@kaki/contracts';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { buildApp } from '../src/app.js';
import { sessionCookie, testApp } from './support.js';

let tdb: TestDatabase;
let app: Awaited<ReturnType<typeof buildApp>>;
let owner: pg.Client;
let tenant: string;
const who: Record<string, string> = {};

beforeAll(async () => {
  tdb = await startTestDatabase();
  app = await testApp(tdb);
  owner = new pg.Client({ connectionString: tdb.ownerUrl });
  await owner.connect();
  tenant = randomUUID();
  const slug = `home-${tenant.slice(0, 8)}`;
  await owner.query(
    `insert into tenants (id, slug, name, widget_key) values ($1, $2, 'Home Co', $3)`,
    [tenant, slug, `wk_${slug}`],
  );
  const members: [string, string, boolean][] = [
    ['owner', 'owner', false],
    ['admin', 'admin', false],
    ['agent', 'agent', false],
    ['approver', 'agent', true],
  ];
  for (const [name, role, rights] of members) {
    const user = await owner.query<{ id: string }>(
      `insert into users (email) values ($1) returning id`,
      [`${name}@${slug}.test`],
    );
    await owner.query(
      `insert into memberships (tenant_id, user_id, role, approval_rights) values ($1, $2, $3, $4)`,
      [tenant, user.rows[0]!.id, role, rights],
    );
    who[name] = await sessionCookie(tdb, `${name}@${slug}.test`);
  }
  const conv = async () =>
    (
      await owner.query<{ id: string }>(
        `insert into conversations (tenant_id, channel, visitor_id, created_at)
         values ($1, 'widget', gen_random_uuid(), now() - interval '1 day') returning id`,
        [tenant],
      )
    ).rows[0]!.id;
  const c1 = await conv();
  const c2 = await conv();
  await owner.query(
    `insert into approvals (tenant_id, conversation_id, kind, request, draft, prices, sla_due_at, expires_at)
     values ($1, $2, 'quote', '{"items":null}', $4, '[]', now() - interval '1 minute', now() + interval '1 day'),
            ($1, $3, 'discount', '{"items":null}', $4, '[]', now() + interval '2 hours', now() + interval '1 day')`,
    [tenant, c1, c2, JSON.stringify({ lines: [], discountPct: null, note: '' })],
  );
  await owner.query(
    `insert into escalations (tenant_id, conversation_id, source, urgent, after_hours)
     values ($1, $2, 'visitor_asked', true, false)`,
    [tenant, c1],
  );
  await owner.query(
    `insert into corrections (tenant_id, source_type, proposed_by, conversation_ref, proposed_change)
     values ($1, 'thumbs_down', 'system', $2, '{"question":"cake"}')`,
    [tenant, c2],
  );
});
afterAll(async () => {
  await app?.close();
  await owner?.end();
  await tdb?.stop();
});

const get = (url: string, cookie?: string) =>
  app.inject({ method: 'GET', url, headers: cookie ? { cookie } : {} });

describe('GET /api/v1/home', () => {
  it('gives the Owner the business view, KB health equal to Review and the Approvals pending count', async () => {
    const res = await get('/api/v1/home', who.owner);
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    const view = HomeView.parse(res.json());
    expect(view.scope).toBe('business');
    expect(view.kpis.conversations).toEqual({ value: 2, previous: 0 });
    expect(view.kpis.escalations).toEqual({ value: 1, previous: 0 });
    expect(view.kpis.aiResolution).not.toBeNull();
    expect(view.kpis.leads).toEqual({ value: 0, previous: 0, afterHours: null });

    const summary = (await get('/api/v1/kb/review/summary', who.owner)).json();
    expect(view.kbHealth).toEqual({
      needsReview: summary.needsReview,
      conflicts: summary.conflicts,
      overdueFacts: summary.overdueFacts,
      openCorrections: summary.openCorrections,
    });
    expect(view.kbHealth!.openCorrections).toBe(1);

    const pendingRes = await get('/api/v1/approvals?view=pending', who.owner);
    expect(pendingRes.statusCode, pendingRes.body).toBe(200);
    const pending = pendingRes.json();
    expect(view.kpis.pendingApprovals).toEqual({ value: pending.pendingCount, overdue: 1 });
    expect(pending.pendingCount).toBe(2);
    expect(view.needsYou.items.map((i) => i.kind)).toEqual(['escalation', 'approval', 'approval']);
    expect(view.needsYou).toMatchObject({ escalations: 1, approvals: 2 });
  });

  it('gives an Admin the business view with KB health', async () => {
    const view = HomeView.parse((await get('/api/v1/home', who.admin)).json());
    expect(view.scope).toBe('business');
    expect(view.kbHealth).not.toBeNull();
    expect(view.kpis.pendingApprovals?.value).toBe(2);
  });

  it('gives an Agent without approval rights their own stats only (AC-6)', async () => {
    const res = await get('/api/v1/home', who.agent);
    expect(res.statusCode).toBe(200);
    const view = HomeView.parse(res.json());
    expect(view.scope).toBe('own');
    expect(view.kpis.aiResolution).toBeNull();
    expect(view.kpis.leads).toBeNull();
    expect(view.kbHealth).toBeNull();
    expect(view.kpis.pendingApprovals).toBeNull();
    expect(view.kpis.conversations).toEqual({ value: 0, previous: 0 });
    expect(view.kpis.escalations).toEqual({ value: 0, previous: 0 });
    // The unassigned escalation waits for them too; no approvals.
    expect(view.needsYou.items.map((i) => i.kind)).toEqual(['escalation']);
    expect(view.needsYou.approvals).toBe(0);
  });

  it('gives an Agent with approval rights the pending approvals (AC-4)', async () => {
    const view = HomeView.parse((await get('/api/v1/home', who.approver)).json());
    expect(view.scope).toBe('own');
    expect(view.kpis.pendingApprovals).toEqual({ value: 2, overdue: 1 });
    expect(view.needsYou.approvals).toBe(2);
    expect(view.kbHealth).toBeNull();
  });

  it('refuses a request without a session', async () => {
    expect((await get('/api/v1/home')).statusCode).toBe(401);
  });

  it("never counts another tenant's rows", async () => {
    const dev = await owner.query<{ email: string }>(
      `select u.email from users u join memberships m on m.user_id = u.id
        where m.tenant_id <> $1 and m.role = 'owner' limit 1`,
      [tenant],
    );
    const other = await sessionCookie(tdb, dev.rows[0]!.email);
    const view = HomeView.parse((await get('/api/v1/home', other)).json());
    expect(view.needsYou.approvals).toBe(0);
    expect(view.needsYou.escalations).toBe(0);
  });
});
