/**
 * AC-9 (GOV-12 "within 1 hour" at A1): an export of 5,000 conversations with 50,000 messages,
 * 5,000 contacts, 2,000 leads and 20,000 audit entries finishes in under 5 minutes, and logs
 * its rate so A1's 12 months (≤ 60,000 conversations) can be checked to scale to under 60.
 */
import { startTestDatabase, TENANT_A, type TestDatabase } from '@kaki/db/testing';
import { strFromU8, unzipSync } from 'fflate';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withTenant } from '@kaki/db';
import { audit, runTenantExport } from '../src/index.js';
import { memoryReader, MemoryExportStore } from './export-fakes.js';

let tdb: TestDatabase;
let owner: pg.Client;
let userA: string;
const SIZES = {
  conversations: 5_000,
  messages: 50_000,
  contacts: 5_000,
  leads: 2_000,
  audit: 20_000,
};

beforeAll(async () => {
  tdb = await startTestDatabase();
  owner = new pg.Client({ connectionString: tdb.ownerUrl });
  await owner.connect();
  const q = (sql: string, args: unknown[] = []) => owner.query(sql, args);
  userA = (await q(`select id from users where email = 'owner@kaki-bakery.test'`)).rows[0].id;
  await q(
    `insert into contacts (tenant_id, id, name, email)
     select $1, gen_random_uuid(), 'Customer ' || i, 'c' || i || '@example.com' from generate_series(1, $2) i`,
    [TENANT_A, SIZES.contacts],
  );
  await q(
    `insert into conversations (tenant_id, id, channel, visitor_id, contact_id)
     select $1, gen_random_uuid(), 'widget', gen_random_uuid(), c.id
     from (select id, row_number() over () n from contacts where tenant_id = $1) c where c.n <= $2`,
    [TENANT_A, SIZES.conversations],
  );
  await q(
    `insert into messages (tenant_id, conversation_id, author, body)
     select $1, c.id, case when i % 2 = 0 then 'agent' else 'visitor' end,
            'Message ' || i || ': do you have a chocolate cake for 12 people on Saturday?'
     from conversations c, generate_series(1, $2) i where c.tenant_id = $1`,
    [TENANT_A, SIZES.messages / SIZES.conversations],
  );
  const wording = (
    await q(
      `insert into wording_versions (tenant_id, id, kind, seq, content)
       values ($1, gen_random_uuid(), 'marketing_consent', 1, '{}') returning id`,
      [TENANT_A],
    )
  ).rows[0].id;
  await q(
    `with c as (
       select id, contact_id, gen_random_uuid() consent from
         (select id, contact_id, row_number() over () n from conversations where tenant_id = $1) x
       where x.n <= $2
     ), k as (
       insert into consents (tenant_id, id, contact_id, conversation_id, purpose, decision, wording_id, channel)
       select $1, c.consent, c.contact_id, c.id, 'marketing', 'agreed', $3, 'widget' from c
     )
     insert into leads (tenant_id, contact_id, consent_id, conversation_id, need)
     select $1, c.contact_id, c.consent, c.id, 'Cake for 12' from c`,
    [TENANT_A, SIZES.leads, wording],
  );
  // Through the chain, 1,000 appends per transaction.
  for (let done = 0; done < SIZES.audit; done += 1_000)
    await withTenant(tdb.zone('dashboard'), TENANT_A, async (tx) => {
      for (let k = 0; k < 1_000; k++)
        await audit.append(tx, TENANT_A, {
          action: 'test.scale',
          actorType: 'system',
          subjectType: 'export',
          subjectId: userA,
          payload: { n: done + k },
        });
    });
}, 300_000);
afterAll(async () => {
  await owner?.end();
  await tdb?.stop();
});

describe('export at A1 scale (AC-9)', () => {
  it('exports the benchmark tenant in under 5 minutes and logs rows per second', async () => {
    const id = (
      await owner.query(
        `insert into tenant_exports (tenant_id, requested_by) values ($1, $2) returning id`,
        [TENANT_A, userA],
      )
    ).rows[0].id;
    const store = new MemoryExportStore();
    const started = Date.now();
    const outcome = await runTenantExport(
      {
        exportDb: tdb.zone('export'),
        store,
        files: { sources: memoryReader({}), attachments: memoryReader({}) },
      },
      { kind: 'tenant_export', tenantId: TENANT_A, exportId: id },
    );
    const seconds = (Date.now() - started) / 1000;
    expect(outcome).toBe('ready');
    const { counts, object_key: key } = (
      await owner.query(`select counts, object_key from tenant_exports where id = $1`, [id])
    ).rows[0];
    expect(counts).toMatchObject({
      conversations: SIZES.conversations,
      messages: SIZES.messages,
      contacts: SIZES.contacts,
      leads: SIZES.leads,
    });
    expect(counts.auditEntries).toBeGreaterThanOrEqual(SIZES.audit);
    const rows = SIZES.conversations + SIZES.messages + SIZES.contacts + SIZES.leads + SIZES.audit;
    const bytes = store.objects.get(key)!.length;
    // Linear estimate for A1's 12 months: 60,000 conversations, the rest in proportion.
    const a1Minutes = (seconds * 12) / 60;
    console.log(
      `export-scale: ${rows} rows in ${seconds.toFixed(1)} s (${Math.round(rows / seconds)} rows/s), ${(bytes / 1024 ** 2).toFixed(1)} MiB; A1 12-month estimate ${a1Minutes.toFixed(1)} min\n`,
    );
    expect(seconds).toBeLessThan(300);
    expect(a1Minutes).toBeLessThan(60);
    const files = unzipSync(new Uint8Array(store.objects.get(key)!), {
      filter: (f) => f.name === 'manifest.json',
    });
    const m = JSON.parse(strFromU8(files['manifest.json']!));
    expect(m.files['conversations/conversations.jsonl'].rows).toBe(SIZES.conversations);
  }, 300_000);
});
