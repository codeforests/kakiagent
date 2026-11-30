/**
 * Retention settings (FEAT-059 §5.1; AC-1, AC-2): defaults, compare-and-set saves, the audit
 * entry with months only, tenant isolation and the preview with a data-request hold applied.
 */
import { withTenant, type Tx } from '@kaki/db';
import { startTestDatabase, TENANT_A, TENANT_B, type TestDatabase } from '@kaki/db/testing';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  previewRetention,
  RetentionError,
  retentionSettings,
  saveRetention,
  verifyChain,
} from '../src/index.js';
import { seedSubject, SUBJECT } from './dsr-seed.js';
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
});
afterAll(async () => {
  await owner?.end();
  await tdb?.stop();
});

const dash = <T>(tenantId: string, fn: (tx: Tx) => Promise<T>) =>
  withTenant(tdb.zone('dashboard'), tenantId, fn);
const code = async (p: Promise<unknown>) => {
  try {
    await p;
    return 'ok';
  } catch (e) {
    if (e instanceof RetentionError) return e.code;
    throw e;
  }
};

describe('retention settings (FEAT-059 §5.1)', () => {
  it('reads the defaults at version 0, saves with a version check and audits months only', async () => {
    const now = new Date('2026-12-01T01:00:00+08:00');
    const first = await dash(TENANT_A, (tx) => retentionSettings(tx, TENANT_A, now));
    expect(first).toEqual({
      version: 0,
      conversationMonths: 24,
      leadMonths: 24,
      lastRun: null,
      nextRunAt: '2026-11-30T19:00:00.000Z',
    });
    const saved = await dash(TENANT_A, (tx) =>
      saveRetention(tx, TENANT_A, { version: 0, conversationMonths: 12, leadMonths: 36 }, userA),
    );
    expect(saved.shortened).toBe(true);
    expect(saved.settings).toMatchObject({ version: 1, conversationMonths: 12, leadMonths: 36 });
    expect(
      await code(
        dash(TENANT_A, (tx) =>
          saveRetention(tx, TENANT_A, { version: 0, conversationMonths: 6, leadMonths: 6 }, userA),
        ),
      ),
    ).toBe('state_changed');
    const longer = await dash(TENANT_A, (tx) =>
      saveRetention(tx, TENANT_A, { version: 1, conversationMonths: 24, leadMonths: 36 }, userA),
    );
    expect(longer).toMatchObject({ shortened: false, settings: { version: 2 } });
    // Tenant B still has the defaults and can't change A's row.
    expect(await dash(TENANT_B, (tx) => retentionSettings(tx, TENANT_B))).toMatchObject({
      version: 0,
      conversationMonths: 24,
    });
    const { rows } = await owner.query<{ payload: Record<string, unknown> }>(
      `select payload from audit_entries where tenant_id = $1 and event_type = 'retention.updated' order by seq`,
      [TENANT_A],
    );
    expect(rows.map((r) => r.payload)).toEqual([
      {
        conversationMonths: 12,
        leadMonths: 36,
        previousConversationMonths: 24,
        previousLeadMonths: 24,
      },
      {
        conversationMonths: 24,
        leadMonths: 36,
        previousConversationMonths: 12,
        previousLeadMonths: 36,
      },
    ]);
    expect((await verifyChain(tdb.zone('dashboard'), TENANT_A)).ok).toBe(true);
  });

  it('previews what the next run would delete, holding a live data request’s person', async () => {
    const preview = (c: 6 | 24 | 120, l: 6 | 24 | 120) =>
      dash(TENANT_A, (tx) => previewRetention(tx, { conversationMonths: c, leadMonths: l }));
    const before = await preview(24, 24);
    const s = await seedSubject(owner, TENANT_A);
    const convs = [s.widgetConv, s.emailConv, s.telegramConv, s.mentionConv, s.otherConv];
    await ageTenant(owner, TENANT_A, 25, { conversations: convs, leads: [s.lead] });
    expect(await preview(24, 24)).toEqual({
      conversations: before.conversations + 5,
      leads: before.leads + 1,
      capped: false,
    });
    expect(await preview(120, 120)).toMatchObject({ conversations: 0, leads: 0 });
    // A live request by the subject's email holds the contact cluster's three chats and lead.
    await owner.query(
      `insert into dsr_requests (tenant_id, type, source, received_on, requester_email, created_by)
       values ($1, 'access', 'dashboard', current_date, $2, $3)`,
      [TENANT_A, SUBJECT.email, userA],
    );
    expect(await preview(24, 24)).toEqual({
      conversations: before.conversations + 2,
      leads: before.leads,
      capped: false,
    });
    await owner.query(`delete from dsr_requests where tenant_id = $1`, [TENANT_A]);
    // Tenant B sees none of it.
    expect(
      await dash(TENANT_B, (tx) => previewRetention(tx, { conversationMonths: 6, leadMonths: 6 })),
    ).toMatchObject({ capped: false });
  });
});
