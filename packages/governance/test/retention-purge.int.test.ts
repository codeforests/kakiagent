/**
 * The retention purge (FEAT-059 §5.3; AC-3–AC-8): the 03:00 SGT window, the delete order on
 * FEAT-061's one-subject fixture aged past the periods, holds for live data requests, the audit
 * entries and chain, resumable batches, once per day, and the attachment-file job.
 */
import { randomUUID } from 'node:crypto';
import { startTestDatabase, TENANT_A, TENANT_B, type TestDatabase } from '@kaki/db/testing';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  removeRetentionObjects,
  RETENTION_STORES,
  runRetentionPurge,
  sgDay,
  verifyChain,
} from '../src/index.js';
import { rowsLeft, seedSubject, SUBJECT, type Seeded } from './dsr-seed.js';
import { ageTenant } from './retention-seed.js';

let tdb: TestDatabase;
let owner: pg.Client;
let userA: string;

beforeAll(async () => {
  tdb = await startTestDatabase();
  owner = new pg.Client({ connectionString: tdb.ownerUrl });
  await owner.connect();
  userA = (await owner.query(`select id from users where email = 'owner@kaki-bakery.test'`)).rows[0]
    .id;
  // Tenant B keeps 10 years, so its aged copy of the subject must survive every run.
  await owner.query(
    `insert into retention_settings (tenant_id, conversation_months, lead_months, version)
     values ($1, 120, 120, 1)`,
    [TENANT_B],
  );
});
afterAll(async () => {
  await owner?.end();
  await tdb?.stop();
});

const q = async (sql: string, args: unknown[] = []) => (await owner.query(sql, args)).rows;
const today = sgDay(new Date());
/** `hh:00` Singapore time, `days` after today. */
const at = (days: number, hh: number) =>
  new Date(Date.parse(`${today}T${String(hh).padStart(2, '0')}:00:00+08:00`) + days * 86_400_000);
const run = (now: Date, o: { batch?: number; maxBatches?: number } = {}) =>
  runRetentionPurge(tdb.zone('outbox'), { now, ...o });
const forTenant = async (
  now: Date,
  t = TENANT_A,
  o: { batch?: number; maxBatches?: number } = {},
) => (await run(now, o)).find((r) => r.tenantId === t);

/** The subject's rows in the stores the purge deletes (`conversation`, `lead`, `contact`). */
async function purgedStoresLeft(t: string, s: Seeded) {
  const left = await rowsLeft(owner, t, s);
  return Object.fromEntries(
    Object.entries(left).filter(([table]) =>
      ['conversation', 'lead', 'contact'].includes(RETENTION_STORES[table]!.action),
    ),
  );
}
const allZero = (o: Record<string, number>) =>
  Object.fromEntries(Object.keys(o).map((k) => [k, 0]));

async function seedAged(t: string): Promise<Seeded> {
  const s = await seedSubject(owner, t);
  await ageTenant(owner, t, 25, {
    conversations: [s.widgetConv, s.emailConv, s.telegramConv, s.mentionConv],
    leads: [s.lead],
    contacts: [s.contact, s.merged],
  });
  return s;
}
const purgedAudits = (t: string) =>
  q(
    `select payload from audit_entries where tenant_id = $1 and event_type = 'retention.purged' order by seq`,
    [t],
  );

describe('runRetentionPurge (FEAT-059 §5.3)', () => {
  let s: Seeded;
  let sB: Seeded;
  let kept: { contact: string; lead: string; conv: string };

  it('does nothing before 03:00 Singapore time (AC-8)', async () => {
    s = await seedAged(TENANT_A);
    sB = await seedAged(TENANT_B);
    // A lead untouched for 25 months whose contact chatted last week stays (D2).
    kept = { contact: randomUUID(), lead: randomUUID(), conv: randomUUID() };
    const consent = randomUUID();
    await q(`insert into contacts (tenant_id, id, name) values ($1, $2, 'Recent')`, [
      TENANT_A,
      kept.contact,
    ]);
    const wording = randomUUID();
    await q(
      `insert into wording_versions (tenant_id, id, kind, seq, content) values ($1, $2, 'marketing_consent', 99, '{}')`,
      [TENANT_A, wording],
    );
    await q(
      `insert into consents (tenant_id, id, contact_id, purpose, decision, wording_id, channel)
       values ($1, $2, $3, 'enquiry', 'agreed', $4, 'widget')`,
      [TENANT_A, consent, kept.contact, wording],
    );
    await q(
      `insert into leads (tenant_id, id, contact_id, consent_id, need) values ($1, $2, $3, $4, 'Bread')`,
      [TENANT_A, kept.lead, kept.contact, consent],
    );
    await q(
      `insert into conversations (tenant_id, id, channel, visitor_id, contact_id, last_message_at)
       values ($1, $2, 'widget', gen_random_uuid(), $3, now() - interval '7 days')`,
      [TENANT_A, kept.conv, kept.contact],
    );
    await ageTenant(owner, TENANT_A, 25, { leads: [kept.lead], contacts: [kept.contact] });

    expect(await run(at(0, 2))).toEqual([]);
    expect((await purgedStoresLeft(TENANT_A, s)).conversations).toBe(4);
  });

  it('from 03:00 deletes aged chats, files, leads and left-over contacts, audited by counts (AC-3–AC-5, AC-7)', async () => {
    const auditsBefore = Number((await q(`select count(*) as n from audit_entries`))[0]!.n);
    const a = await forTenant(at(0, 4));
    expect(a).toMatchObject({ complete: true, objects: 1 });
    expect(a!.counts).toMatchObject({ conversations: 4, leads: 1, contacts: 2, attachments: 1 });
    expect(await purgedStoresLeft(TENANT_A, s)).toEqual(
      allZero(await purgedStoresLeft(TENANT_A, s)),
    );
    for (const table of [
      'conversation_owners',
      'email_messages',
      'email_threads',
      'message_deliveries',
      'corrections',
    ]) {
      const col = table === 'corrections' ? 'conversation_ref' : 'conversation_id';
      const [r] = await q(
        `select count(*)::int as n from ${table} where tenant_id = $1 and ${col} = any($2)`,
        [TENANT_A, [s.widgetConv, s.emailConv]],
      );
      expect(r!.n, table).toBe(0);
    }
    const [merges] = await q(
      `select count(*)::int as n from contact_merges where tenant_id = $1 and survivor_id = $2`,
      [TENANT_A, s.contact],
    );
    expect(merges!.n).toBe(0);
    // Tracking rows are left to their own purge (D9); the KB stays.
    expect((await rowsLeft(owner, TENANT_A, s)).visitor_events).toBe(1);
    expect((await rowsLeft(owner, TENANT_A, s)).facts).toBe(1);
    // Kept: the other contact's recent chat, the lead with a recent chat, tenant B's copy.
    expect(
      (
        await q(`select id from conversations where tenant_id = $1 and id = any($2)`, [
          TENANT_A,
          [s.otherConv, kept.conv],
        ])
      ).length,
    ).toBe(2);
    expect((await q(`select id from leads where id = $1`, [kept.lead])).length).toBe(1);
    expect((await purgedStoresLeft(TENANT_B, sB)).conversations).toBe(4);
    expect((await purgedStoresLeft(TENANT_B, sB)).leads).toBe(1);
    // The file job and the audit entries, counts only.
    const jobs = await q(
      `select payload from outbox where tenant_id = $1 and payload->>'kind' = 'retention_objects'`,
      [TENANT_A],
    );
    expect(jobs.flatMap((j) => j.payload.keys)).toEqual([s.attachmentKey]);
    const audits = await purgedAudits(TENANT_A);
    const sum = (k: string) => audits.reduce((n, r) => n + Number(r.payload[k]), 0);
    expect({
      conversations: sum('conversations'),
      leads: sum('leads'),
      contacts: sum('contacts'),
    }).toEqual({ conversations: 4, leads: 1, contacts: 2 });
    for (const r of audits)
      expect(Object.keys(r.payload).sort()).toEqual([
        'attachments',
        'contacts',
        'conversations',
        'leads',
        'messages',
      ]);
    expect(
      Number((await q(`select count(*) as n from audit_entries`))[0]!.n),
    ).toBeGreaterThanOrEqual(auditsBefore + audits.length);
    expect((await verifyChain(tdb.zone('dashboard'), TENANT_A)).ok).toBe(true);
    expect((await verifyChain(tdb.zone('dashboard'), TENANT_B)).ok).toBe(true);
    const [row] = await q(
      `select last_run_on::text as on, run_complete, last_counts from retention_settings where tenant_id = $1`,
      [TENANT_A],
    );
    expect(row).toMatchObject({ on: today, run_complete: true });
    expect(row!.last_counts).toMatchObject({ conversations: 4, leads: 1, contacts: 2 });
  });

  it('runs once a day: a second run the same day deletes and appends nothing (AC-8)', async () => {
    const audits = (await purgedAudits(TENANT_A)).length;
    const again = await seedAged(TENANT_A);
    expect(await forTenant(at(0, 5))).toBeUndefined();
    expect((await purgedStoresLeft(TENANT_A, again)).conversations).toBe(4);
    expect((await purgedAudits(TENANT_A)).length).toBe(audits);
    s = again;
  });

  it('holds a live data request’s person until the request closes (AC-6)', async () => {
    const [req] = await q(
      `insert into dsr_requests (tenant_id, type, source, received_on, requester_phone, created_by)
       values ($1, 'access', 'dashboard', current_date, $2, $3) returning id`,
      [TENANT_A, SUBJECT.phone, userA],
    );
    const held = await forTenant(at(1, 4));
    // Only the anonymous chat goes; the subject's three chats, lead and contacts stay.
    expect(held!.counts).toMatchObject({ conversations: 1, leads: 0, contacts: 0 });
    const left = await purgedStoresLeft(TENANT_A, s);
    expect(left).toMatchObject({ conversations: 3, leads: 1, contacts: 2 });
    await q(
      `update dsr_requests set status = 'closed', closed_at = now(), close_reason = 'done' where id = $1`,
      [req!.id],
    );
    const after = await forTenant(at(2, 4));
    expect(after!.counts).toMatchObject({ conversations: 3, leads: 1, contacts: 2 });
    expect(await purgedStoresLeft(TENANT_A, s)).toEqual(allZero(left));
  });

  it('a run capped at maxBatches resumes on the next tick (AC-8)', async () => {
    const r = await seedAged(TENANT_A);
    const first = await forTenant(at(3, 4), TENANT_A, { batch: 1, maxBatches: 1 });
    expect(first).toMatchObject({ complete: false, batches: 1 });
    expect(first!.counts.conversations).toBe(1);
    const [row] = await q(`select run_complete from retention_settings where tenant_id = $1`, [
      TENANT_A,
    ]);
    expect(row!.run_complete).toBe(false);
    const rest = await forTenant(at(3, 5), TENANT_A, { batch: 1, maxBatches: 50 });
    expect(rest!.complete).toBe(true);
    expect(rest!.counts.conversations).toBe(3);
    expect(await purgedStoresLeft(TENANT_A, r)).toEqual(
      allZero(await purgedStoresLeft(TENANT_A, r)),
    );
    const [day] = await q(
      `select last_counts, run_complete from retention_settings where tenant_id = $1`,
      [TENANT_A],
    );
    expect(day).toMatchObject({ run_complete: true, last_counts: { conversations: 4 } });
    expect((await verifyChain(tdb.zone('dashboard'), TENANT_A)).ok).toBe(true);
  });

  // Added by the verify stage: AC-4's last clause had no test. Supersession comes from
  // contact_merge(): the merged contact's open lead is superseded by the survivor's.
  it('a surviving lead superseded by a deleted one becomes unsuperseded, and keeps its contact (AC-4, AC-5)', async () => {
    const [survivor, merged, consent, wording] = [
      randomUUID(),
      randomUUID(),
      randomUUID(),
      randomUUID(),
    ];
    const [oldLead, liveLead] = [randomUUID(), randomUUID()];
    await q(`insert into contacts (tenant_id, id, name) values ($1, $2, 'Survivor')`, [
      TENANT_A,
      survivor,
    ]);
    await q(
      `insert into contacts (tenant_id, id, name, merged_into, merged_at) values ($1, $2, 'Merged', $3, now())`,
      [TENANT_A, merged, survivor],
    );
    await q(
      `insert into wording_versions (tenant_id, id, kind, seq, content) values ($1, $2, 'marketing_consent', 98, '{}')`,
      [TENANT_A, wording],
    );
    await q(
      `insert into consents (tenant_id, id, contact_id, purpose, decision, wording_id, channel)
       values ($1, $2, $3, 'enquiry', 'agreed', $4, 'widget')`,
      [TENANT_A, consent, survivor, wording],
    );
    await q(
      `insert into leads (tenant_id, id, contact_id, consent_id, need) values ($1, $2, $3, $4, 'Old cake')`,
      [TENANT_A, oldLead, survivor, consent],
    );
    await q(
      `insert into leads (tenant_id, id, contact_id, consent_id, need, superseded_by)
       values ($1, $2, $3, $4, 'New cake', $5)`,
      [TENANT_A, liveLead, merged, consent, oldLead],
    );
    await ageTenant(owner, TENANT_A, 25, { leads: [oldLead], contacts: [survivor, merged] });

    const r = await forTenant(at(4, 4));
    expect(r!.counts.leads).toBe(1);
    expect(await q(`select id from leads where id = $1`, [oldLead])).toHaveLength(0);
    const [live] = await q(`select superseded_by from leads where id = $1`, [liveLead]);
    expect(live).toEqual({ superseded_by: null });
    expect(
      await q(`select id from contacts where id = any($1)`, [[survivor, merged]]),
    ).toHaveLength(2);
    expect((await verifyChain(tdb.zone('dashboard'), TENANT_A)).ok).toBe(true);
  });
});

describe('removeRetentionObjects (AC-3)', () => {
  it('deletes the keys and audits the count', async () => {
    const deleted: string[][] = [];
    const store = { deleteKeys: async (k: string[]) => void deleted.push(k) };
    const keys = ['attachments/email/a', 'attachments/email/b'];
    await removeRetentionObjects(tdb.zone('visitor'), store, {
      kind: 'retention_objects',
      tenantId: TENANT_A,
      keys,
    });
    expect(deleted).toEqual([keys]);
    const rows = await q(
      `select payload from audit_entries where tenant_id = $1 and event_type = 'retention.objects_removed'`,
      [TENANT_A],
    );
    expect(rows.map((r) => r.payload)).toEqual([{ count: 2 }]);
    expect((await verifyChain(tdb.zone('dashboard'), TENANT_A)).ok).toBe(true);
  });
});
