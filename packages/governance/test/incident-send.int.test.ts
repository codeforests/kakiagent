/**
 * Tenant incident notices and the 12-hour alert (GOV-10; FEAT-072 §5.4; AC-6, AC-7) against
 * `incident_notices_due()`, `incident_notice_recipients()`, `incident_notice_result()` and
 * `ops_incident_due_sweep()` in the outbox zone, with an explicit `now` throughout.
 */
import { startTestDatabase, TENANT_A, TENANT_B, type TestDatabase } from '@kaki/db/testing';
import type { Email, Mailer } from '@kaki/platform';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sendIncidentNotices, sweepIncidentDue } from '../src/index.js';

let tdb: TestDatabase;
let owner: pg.Client;
let opId: string;
let refSeq = 500;
const q = async (sql: string, args: unknown[] = []) => (await owner.query(sql, args)).rows;
const NOW = new Date('2026-12-24T14:00:00+08:00');
const MIN = 60_000;
const HOUR = 60 * MIN;
const at = (ms: number) => new Date(+NOW + ms);

function mailer(fail: (to: string) => boolean = () => false) {
  const sent: Email[] = [];
  const m: Mailer = {
    send: async (e) => {
      if (fail(e.to)) throw new Error('smtp 451');
      sent.push(e);
    },
    close: async () => {},
  };
  return { m, sent };
}

async function user(email: string, status = 'active') {
  return (
    await q(`insert into users (email, status) values ($1, $2) returning id`, [email, status])
  )[0]!.id as string;
}
async function member(
  tenantId: string,
  email: string,
  role: string,
  status = 'active',
  userStatus = 'active',
) {
  const id = await user(email, userStatus);
  await q(`insert into memberships (tenant_id, user_id, role, status) values ($1, $2, $3, $4)`, [
    tenantId,
    id,
    role,
    status,
  ]);
}

/** An incident with `tenantId` affected at `confirmedAt`, and optionally a queued notice. */
async function affected(tenantId: string, confirmedAt: Date, queue = true) {
  const ref = `INC-2026-${refSeq++}`;
  const [inc] = await q(
    `insert into incidents (ref, title, status, source, detected_at, summary, created_by)
     values ($1, 'Key leak', 'confirmed', 'staff', $2, 'A key leaked', $3) returning id`,
    [ref, at(-2 * HOUR), opId],
  );
  await q(
    `insert into incident_tenants (incident_id, target_tenant_id, state, added_by, confirmed_at, individuals)
     values ($1, $2, 'affected', $3, $4, 5)`,
    [inc.id, tenantId, opId, confirmedAt],
  );
  let noticeId: string | null = null;
  if (queue)
    noticeId = (
      await q(
        `insert into incident_notices (incident_id, target_tenant_id, kind, subject, body, queued_at, queued_by, next_attempt_at)
         values ($1, $2, 'initial', $3, 'The frozen notice text.', $4, $5, $4) returning id`,
        [inc.id, tenantId, `Security incident notice ${ref}`, at(-MIN), opId],
      )
    )[0]!.id;
  return { incidentId: inc.id as string, ref, noticeId };
}

const noticeRow = async (id: string) =>
  (
    await q(
      `select sent_at, recipients, attempts, next_attempt_at, failed_at from incident_notices where id = $1`,
      [id],
    )
  )[0]!;
const events = async (incidentId: string) =>
  (
    await q(`select kind from incident_events where incident_id = $1 order by at, kind`, [
      incidentId,
    ])
  ).map((r) => r.kind);

beforeAll(async () => {
  tdb = await startTestDatabase();
  owner = new pg.Client({ connectionString: tdb.ownerUrl });
  await owner.connect();
  opId = (
    await q(
      `insert into operators (email, display_name) values ('inc-send@kakiagent.test', 'Inc') returning id`,
    )
  )[0]!.id;
  await member(TENANT_A, 'notice-admin@a.test', 'admin');
  await member(TENANT_A, 'notice-agent@a.test', 'agent');
  await member(TENANT_A, 'notice-removed@a.test', 'admin', 'deactivated');
  await member(TENANT_A, 'notice-disabled@a.test', 'admin', 'active', 'disabled');
  await member(TENANT_B, 'notice-admin@b.test', 'admin');
  // Earlier pending notices from other suites would be claimed too; this suite owns the db.
});

afterAll(async () => {
  await owner?.end();
  await tdb?.stop();
});

describe('sendIncidentNotices (AC-6)', () => {
  it("emails the frozen text to the tenant's active Owner and Admins only, once", async () => {
    const zdb = tdb.zone('outbox');
    const { incidentId, ref, noticeId } = await affected(TENANT_A, at(-HOUR));
    const expected = (
      await q(
        `select u.email from memberships m join users u on u.id = m.user_id
          where m.tenant_id = $1 and m.status = 'active' and m.role in ('owner', 'admin') and u.status = 'active'
          order by u.email`,
        [TENANT_A],
      )
    ).map((r) => r.email as string);
    expect(expected).toContain('notice-admin@a.test');
    const { m, sent } = mailer();
    expect(await sendIncidentNotices(zdb, m, NOW)).toEqual({
      notices: 1,
      sent: 1,
      retried: 0,
      failed: 0,
    });
    expect(sent.map((e) => e.to).sort()).toEqual(expected);
    for (const bad of [
      'notice-agent@a.test',
      'notice-removed@a.test',
      'notice-disabled@a.test',
      'notice-admin@b.test',
    ])
      expect(sent.map((e) => e.to)).not.toContain(bad);
    expect(sent.every((e) => e.text === 'The frozen notice text.' && e.html === '')).toBe(true);
    expect(await noticeRow(noticeId!)).toMatchObject({
      sent_at: NOW,
      recipients: expected.length,
      failed_at: null,
    });
    expect(await events(incidentId)).toEqual(['notice_sent']);
    const chain = await q(
      `select event_type, actor_type, subject_refs, payload from audit_entries
        where tenant_id = $1 and event_type = 'incident.notified'`,
      [TENANT_A],
    );
    expect(chain).toEqual([
      {
        event_type: 'incident.notified',
        actor_type: 'system',
        subject_refs: [`incident:${incidentId}`],
        payload: { ref: ref.toLowerCase(), kind: 'initial' },
      },
    ]);
    // A second sweep sends nothing.
    expect(await sendIncidentNotices(zdb, m, at(MIN))).toEqual({
      notices: 0,
      sent: 0,
      retried: 0,
      failed: 0,
    });
    expect(sent).toHaveLength(expected.length);
  });

  it('retries a failed send with backoff and fails after 24 h with one operator alert', async () => {
    const zdb = tdb.zone('outbox');
    const { incidentId, ref, noticeId } = await affected(TENANT_B, at(-HOUR));
    const { m } = mailer(() => true);
    expect(await sendIncidentNotices(zdb, m, NOW)).toMatchObject({ retried: 1 });
    let row = await noticeRow(noticeId!);
    expect(row).toMatchObject({ attempts: 1, sent_at: null, failed_at: null });
    expect(+row.next_attempt_at).toBe(+at(MIN));
    // Not due yet.
    expect(await sendIncidentNotices(zdb, m, at(30_000))).toMatchObject({ notices: 0 });
    expect(await sendIncidentNotices(zdb, m, at(MIN))).toMatchObject({ retried: 1 });
    row = await noticeRow(noticeId!);
    expect(row.attempts).toBe(2);
    expect(+row.next_attempt_at).toBe(+at(6 * MIN));
    // 24 h after it was queued (queued at NOW − 1 min).
    expect(await sendIncidentNotices(zdb, m, at(24 * HOUR))).toMatchObject({ failed: 1 });
    expect(await noticeRow(noticeId!)).toMatchObject({
      attempts: 3,
      failed_at: at(24 * HOUR),
      sent_at: null,
    });
    expect(await events(incidentId)).toEqual(['notice_failed']);
    const alerts = await q(
      `select kind, target_tenant_id, detail from operator_alerts where kind = 'incident_notice_failed'`,
    );
    expect(alerts).toEqual([
      {
        kind: 'incident_notice_failed',
        target_tenant_id: TENANT_B,
        detail: { incidentId, ref, attempts: 3 },
      },
    ]);
    expect(await sendIncidentNotices(zdb, m, at(25 * HOUR))).toMatchObject({ notices: 0 });
  });

  it('a tenant with no Owner or Admin left is not a sent notice', async () => {
    const zdb = tdb.zone('outbox');
    const [t] = await q(
      `insert into tenants (slug, name, widget_key) values ('inc-empty', 'Empty Co', 'wk_inc_empty') returning id`,
    );
    const { noticeId } = await affected(t.id, at(-HOUR));
    const { m, sent } = mailer();
    expect(await sendIncidentNotices(zdb, m, NOW)).toMatchObject({
      notices: 1,
      sent: 0,
      retried: 1,
    });
    expect(sent).toHaveLength(0);
    expect(await noticeRow(noticeId!)).toMatchObject({
      sent_at: null,
      recipients: null,
      attempts: 1,
    });
  });
});

describe('sweepIncidentDue (AC-7)', () => {
  it('alerts once at 12 h without a sent notice, never before, never after a send', async () => {
    const zdb = tdb.zone('outbox');
    const confirmed = at(-12 * HOUR);
    const pending = await affected(TENANT_A, confirmed, false);
    const key = `incident_due:${pending.incidentId}:${TENANT_A}`;
    const dueAlerts = async () =>
      q(`select detail from operator_alerts where dedupe_key = $1`, [key]);
    await sweepIncidentDue(zdb, at(-MIN));
    expect(await dueAlerts()).toEqual([]);
    expect(await sweepIncidentDue(zdb, NOW)).toBeGreaterThanOrEqual(1);
    expect(await dueAlerts()).toEqual([
      {
        detail: {
          incidentId: pending.incidentId,
          ref: pending.ref,
          confirmedAt: confirmed.toISOString(),
          dueAt: at(12 * HOUR).toISOString(),
        },
      },
    ]);
    await sweepIncidentDue(zdb, at(HOUR));
    expect(await dueAlerts()).toHaveLength(1);

    // Sent in time: no alert.
    const done = await affected(TENANT_A, confirmed);
    await sendIncidentNotices(zdb, mailer().m, NOW);
    await sweepIncidentDue(zdb, NOW);
    expect(
      await q(`select 1 from operator_alerts where dedupe_key = $1`, [
        `incident_due:${done.incidentId}:${TENANT_A}`,
      ]),
    ).toEqual([]);
  });
});
