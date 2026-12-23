/**
 * Spend alerts and the operator alert email (GOV-13; FEAT-071 §5.4; AC-6, AC-7) against
 * `ops_spend_sweep()`, `ops_alerts_to_email()` and `ops_alert_recipients()` in the outbox zone.
 */
import { startTestDatabase, TENANT_A, TENANT_B, type TestDatabase } from '@kaki/db/testing';
import type { Email, Mailer } from '@kaki/platform';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { emailOperatorAlerts, sweepSpend } from '../src/index.js';

let tdb: TestDatabase;
let owner: pg.Client;
const q = async (sql: string, args: unknown[] = []) => (await owner.query(sql, args)).rows;
/** Noon on 2026-12-23, Singapore time. */
const NOW = new Date('2026-12-23T12:00:00+08:00');
const DAY = 86_400_000;
let TENANT_C: string;

async function spend(tenantId: string, usd: number, at: Date) {
  await q(
    `insert into usage_events (tenant_id, conversation_id, purpose, model, provider, provider_model_id, cost_usd, created_at)
     values ($1, gen_random_uuid(), 'reply', 'reply.simple', 'fake', 'fake-haiku', $2, $3)`,
    [tenantId, usd, at],
  );
}
const alerts = async (tenantId: string) =>
  q(`select kind, dedupe_key, detail from operator_alerts where target_tenant_id = $1`, [tenantId]);

beforeAll(async () => {
  tdb = await startTestDatabase();
  owner = new pg.Client({ connectionString: tdb.ownerUrl });
  await owner.connect();
  await q(`update tenants set created_at = $2 where id = $1`, [
    TENANT_A,
    new Date(+NOW - 60 * DAY),
  ]);
  await q(`update tenants set created_at = $2 where id = $1`, [TENANT_B, new Date(+NOW - 3 * DAY)]);
  TENANT_C = (
    await q(
      `insert into tenants (slug, name, widget_key, created_at) values ('abuse-c', 'Tenant C', 'wk_abuse_c', $1) returning id`,
      [new Date(+NOW - 2 * DAY)],
    )
  )[0]!.id;
});
afterAll(async () => {
  await owner?.end();
  await tdb?.stop();
});

describe('sweepSpend (AC-6)', () => {
  it('alerts above 3 × the 30-day average with US$1 floor, once per SGT day', async () => {
    for (let d = 1; d <= 30; d++) await spend(TENANT_A, 1, new Date(+NOW - d * DAY));
    // Older than the 30 days: ignored.
    await spend(TENANT_A, 500, new Date(+NOW - 40 * DAY));
    await spend(TENANT_A, 3, new Date('2026-12-23T09:00:00+08:00'));
    const zdb = tdb.zone('outbox');
    expect(await sweepSpend(zdb, NOW)).toBe(0);
    expect(await alerts(TENANT_A)).toEqual([]);
    await spend(TENANT_A, 0.01, new Date('2026-12-23T11:00:00+08:00'));
    // After `now`: not counted yet.
    await spend(TENANT_A, 100, new Date('2026-12-23T13:00:00+08:00'));
    expect(await sweepSpend(zdb, NOW)).toBe(1);
    expect(await alerts(TENANT_A)).toEqual([
      {
        kind: 'spend_spike',
        dedupe_key: `spend:${TENANT_A}:2026-12-23`,
        detail: { day: '2026-12-23', todayUsd: 3.01, averageUsd: 1, ratio: 3.01, baselineDays: 30 },
      },
    ]);
    expect(await sweepSpend(zdb, NOW)).toBe(0);
    expect(await alerts(TENANT_A)).toHaveLength(1);
  });

  it('a tenant under 7 days alerts only at US$5; other tenants never count', async () => {
    const zdb = tdb.zone('outbox');
    await spend(TENANT_B, 4.99, new Date('2026-12-23T10:00:00+08:00'));
    expect(await sweepSpend(zdb, NOW)).toBe(0);
    expect(await alerts(TENANT_B)).toEqual([]);
    await spend(TENANT_B, 0.01, new Date('2026-12-23T10:30:00+08:00'));
    expect(await sweepSpend(zdb, NOW)).toBe(1);
    expect((await alerts(TENANT_B))[0]!.detail).toEqual({
      day: '2026-12-23',
      todayUsd: 5,
      averageUsd: 0,
      ratio: null,
      baselineDays: 3,
    });
  });

  it('respects SGT day boundaries', async () => {
    const zdb = tdb.zone('outbox');
    const justAfterMidnight = new Date('2026-12-23T00:00:10+08:00');
    await spend(TENANT_C, 5, new Date('2026-12-22T23:59:59+08:00'));
    expect(await sweepSpend(zdb, justAfterMidnight)).toBe(0);
    expect(await alerts(TENANT_C)).toEqual([]);
    await spend(TENANT_C, 5, new Date('2026-12-23T00:00:00+08:00'));
    expect(await sweepSpend(zdb, justAfterMidnight)).toBe(1);
    expect((await alerts(TENANT_C))[0]!.detail).toMatchObject({ todayUsd: 5, baselineDays: 2 });
  });

  // Added in verify: the US$1 floor and a baseline shorter than 30 days (tasks.md T2 Done when).
  it('needs at least US$1 today and averages over the days a younger tenant has', async () => {
    const zdb = tdb.zone('outbox');
    const tenantD = (
      await q(
        `insert into tenants (slug, name, widget_key, created_at) values ('abuse-d', 'Tenant D', 'wk_abuse_d', $1) returning id`,
        [new Date(+NOW - 10 * DAY)],
      )
    )[0]!.id as string;
    for (let d = 1; d <= 10; d++) await spend(tenantD, 0.1, new Date(+NOW - d * DAY));
    // 9.9 × the average, but under the US$1 floor.
    await spend(tenantD, 0.99, new Date('2026-12-23T09:00:00+08:00'));
    await sweepSpend(zdb, NOW);
    expect(await alerts(tenantD)).toEqual([]);
    await spend(tenantD, 0.01, new Date('2026-12-23T10:00:00+08:00'));
    await sweepSpend(zdb, NOW);
    expect(await alerts(tenantD)).toEqual([
      {
        kind: 'spend_spike',
        dedupe_key: `spend:${tenantD}:2026-12-23`,
        detail: { day: '2026-12-23', todayUsd: 1, averageUsd: 0.1, ratio: 10, baselineDays: 10 },
      },
    ]);
    await q(`delete from operator_alerts where target_tenant_id = $1`, [tenantD]);
    // Out of the later sweeps.
    await q(
      `update tenants set deletion_requested_at = now(), delete_after = now() + interval '30 days' where id = $1`,
      [tenantD],
    );
  });

  it('skips a tenant being deleted', async () => {
    const zdb = tdb.zone('outbox');
    await q(`delete from operator_alerts where target_tenant_id = $1`, [TENANT_C]);
    await q(
      `update tenants set deletion_requested_at = now(), delete_after = now() + interval '30 days' where id = $1`,
      [TENANT_C],
    );
    expect(await sweepSpend(zdb, NOW)).toBe(0);
    expect(await alerts(TENANT_C)).toEqual([]);
    await q(`update tenants set deletion_requested_at = null, delete_after = null where id = $1`, [
      TENANT_C,
    ]);
  });
});

describe('emailOperatorAlerts (AC-7)', () => {
  it('emails each new alert once to every active operator, with no tenant contact data', async () => {
    await q(
      `insert into operators (email, display_name) values ('ops1@kaki.test', 'Ops One'), ('ops2@kaki.test', 'Ops Two')`,
    );
    await q(
      `insert into operators (email, display_name, status) values ('gone@kaki.test', 'Gone', 'disabled')`,
    );
    const sent: Email[] = [];
    const mailer: Mailer = {
      send: async (e) => {
        sent.push(e);
      },
      close: async () => {},
    };
    const active = (await q(`select email from operators where status = 'active'`)).map(
      (r) => r.email as string,
    );
    expect(active).toEqual(expect.arrayContaining(['ops1@kaki.test', 'ops2@kaki.test']));
    const zdb = tdb.zone('outbox');
    const out = await emailOperatorAlerts(zdb, mailer, 'http://localhost:5174/');
    expect(out).toEqual({ alerts: 2, sent: 2 * active.length, failed: 0 });
    expect(new Set(sent.map((e) => e.to))).toEqual(new Set(active));
    expect(sent.some((e) => e.to === 'gone@kaki.test')).toBe(false);
    const subjects = new Set(sent.map((e) => e.subject));
    expect(subjects.size).toBe(2);
    expect([...subjects].some((s) => /at 3\.01× its average$/.test(s))).toBe(true);
    const ownerEmails = (
      await q(`select u.email from users u join memberships m on m.user_id = u.id`)
    ).map((r) => r.email as string);
    for (const e of sent) {
      expect(e.text).toContain('http://localhost:5174/alerts');
      for (const addr of ownerEmails) {
        expect(e.text).not.toContain(addr);
        expect(e.html).not.toContain(addr);
      }
    }
    expect(await emailOperatorAlerts(zdb, mailer, 'http://localhost:5174')).toEqual({
      alerts: 0,
      sent: 0,
      failed: 0,
    });
    expect(sent).toHaveLength(2 * active.length);
  });

  it('a failed send is counted once and not retried', async () => {
    const zdb = tdb.zone('outbox');
    await q(
      `insert into operator_alerts (kind, target_tenant_id, dedupe_key, detail)
       values ('message_limit', $1, $2, '{"hour":"2026-12-23T10","refused":10,"visitors":3}')`,
      [TENANT_B, `message_limit:${TENANT_B}:2026-12-23T10`],
    );
    const mailer: Mailer = {
      send: async () => {
        throw new Error('smtp down');
      },
      close: async () => {},
    };
    const active = (await q(`select count(*)::int n from operators where status = 'active'`))[0]!
      .n as number;
    expect(await emailOperatorAlerts(zdb, mailer, 'http://c')).toEqual({
      alerts: 1,
      sent: 0,
      failed: active,
    });
    expect(await emailOperatorAlerts(zdb, mailer, 'http://c')).toEqual({
      alerts: 0,
      sent: 0,
      failed: 0,
    });
  });
});
