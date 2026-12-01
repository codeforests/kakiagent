/**
 * The tenant export builder (FEAT-062 §5.3; AC-3, AC-4, AC-5, AC-7, AC-8): on FEAT-061's
 * one-subject fixture plus KB fixtures and seeded secrets, every registry file is in the ZIP
 * with the right rows, the manifest's counts and hashes match, nothing secret or of tenant B is
 * in the bytes, and ready/failed/retry/redelivery behave.
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { startTestDatabase, TENANT_A, TENANT_B, type TestDatabase } from '@kaki/db/testing';
import { strFromU8, unzipSync } from 'fflate';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  audit,
  auditId,
  deleteExportObject,
  EXPORT_README,
  exportFilePaths,
  runTenantExport,
  verifyChain,
  type ExportDeps,
} from '../src/index.js';
import { memoryReader, MemoryExportStore } from './export-fakes.js';
import { seedSubject, SUBJECT, type Seeded } from './dsr-seed.js';
import { withTenant } from '@kaki/db';

let tdb: TestDatabase;
let owner: pg.Client;
let userA: string;
let a: Seeded;
const supportIds = { operator: '', opSession: '' };
let b: Seeded;
const SECRET = {
  credential: 'cafebabe' + randomBytes(8).toString('hex'),
  webhook: 'whsecret' + randomBytes(8).toString('hex'),
  invite: 'invitetok' + randomBytes(8).toString('hex'),
  pii: 'piisecret' + randomBytes(8).toString('hex'),
  upload: 'uploadkey' + randomBytes(8).toString('hex'),
  otherTenant: 'tenantbonly' + randomBytes(8).toString('hex'),
};
const KB_FILE = `kb/${randomUUID()}`;
const KB_FILE_BODY = 'menu file body: chocolate cake $45';
const B_FILE = `kb/${randomUUID()}`;

const q = async (sql: string, args: unknown[] = []) => (await owner.query(sql, args)).rows;

beforeAll(async () => {
  tdb = await startTestDatabase();
  owner = new pg.Client({ connectionString: tdb.ownerUrl });
  await owner.connect();
  userA = (await q(`select id from users where email = 'owner@kaki-bakery.test'`))[0]!.id;
  a = await seedSubject(owner, TENANT_A);
  b = await seedSubject(owner, TENANT_B);
  // KB: a version history and an uploaded file; a withdrawn consent (D4).
  await q(
    `insert into fact_versions (tenant_id, fact_id, version, status, value) values ($1, $2, 1, 'approved', '{"answer":"v1"}')`,
    [TENANT_A, a.fact],
  );
  await q(
    `insert into kb_sources (tenant_id, kind, created_by, name, upload_key, file_key, file_size, file_type)
     values ($1, 'file', 'user', 'price list.pdf', $2, $3, 10, 'pdf')`,
    [TENANT_A, SECRET.upload, KB_FILE],
  );
  await q(
    `insert into kb_sources (tenant_id, kind, created_by, name, upload_key, file_key, file_size, file_type)
     values ($1, 'file', 'user', 'b.pdf', 'k/b', $2, 10, 'pdf')`,
    [TENANT_B, B_FILE],
  );
  await q(
    `insert into consents (tenant_id, contact_id, purpose, decision, channel, recorded_by)
     values ($1, $2, 'marketing', 'withdrawn', 'dashboard', $3)`,
    [TENANT_A, a.contact, userA],
  );
  // FEAT-063: a support grant and session, exported without operator IDs.
  const operatorId = (
    await q(
      `insert into operators (email, display_name) values ('export-op@kakiagent.test', 'Sam Support') returning id`,
    )
  )[0]!.id as string;
  const opSession = (
    await q(
      `insert into operator_sessions (operator_id, token_hash, expires_at) values ($1, $2, now() + interval '1 hour') returning id`,
      [operatorId, randomBytes(32)],
    )
  )[0]!.id as string;
  supportIds.operator = operatorId;
  supportIds.opSession = opSession;
  const grantId = (
    await q(
      `insert into support_grants (tenant_id, areas, hours, granted_by, expires_at, operator_id, operator_name)
       values ($1, '{knowledge}', 1, $2, now() + interval '1 hour', $3, 'Sam Support') returning id`,
      [TENANT_A, userA, operatorId],
    )
  )[0]!.id as string;
  await q(
    `insert into support_sessions (tenant_id, grant_id, operator_id, operator_name, operator_session_id)
     values ($1, $2, $3, 'Sam Support', $4)`,
    [TENANT_A, grantId, operatorId, opSession],
  );
  // Secrets that must never reach the archive.
  await q(
    `update channel_connections set credential_ciphertext = $2, credential_key_ref = 'local:v1' where tenant_id = $1 and kind = 'widget'`,
    [TENANT_A, Buffer.from(SECRET.credential)],
  );
  await q(
    `insert into invitations (tenant_id, email, role, invited_by, token_hash, expires_at)
     values ($1, 'new@kaki-bakery.test', 'agent', $2, $3, now() + interval '1 day')`,
    [TENANT_A, userA, SECRET.invite],
  );
  await q(`insert into audit_pii (tenant_id, contact_id, salt, data) values ($1, $2, $3, $4)`, [
    TENANT_A,
    a.contact,
    randomBytes(32),
    { note: SECRET.pii },
  ]);
  await q(`update contacts set name = $2 where tenant_id = $1 and id = $3`, [
    TENANT_B,
    SECRET.otherTenant,
    b.otherContact,
  ]);
  // A few audit entries through the chain.
  for (let i = 0; i < 3; i++)
    await withTenant(tdb.zone('dashboard'), TENANT_A, (tx) =>
      audit.append(tx, TENANT_A, {
        action: 'test.seeded',
        actorType: 'user',
        actorId: userA,
        subjectType: 'contact',
        subjectId: a.contact,
        payload: { n: i, contactId: auditId(a.contact) },
      }),
    );
});
afterAll(async () => {
  await owner?.end();
  await tdb?.stop();
});

let store: MemoryExportStore;
const deps = (over: Partial<ExportDeps> = {}): ExportDeps => ({
  exportDb: tdb.zone('export'),
  store,
  files: {
    sources: memoryReader({ [KB_FILE]: KB_FILE_BODY, [B_FILE]: SECRET.otherTenant }),
    attachments: memoryReader({ [a.attachmentKey]: 'PDF attachment bytes' }),
  },
  progressEvery: 2,
  ...over,
});

async function newExport(t = TENANT_A, user = userA) {
  await q(`delete from tenant_exports where tenant_id = $1 and status in ('queued', 'running')`, [
    t,
  ]);
  return (
    await q(`insert into tenant_exports (tenant_id, requested_by) values ($1, $2) returning id`, [
      t,
      user,
    ])
  )[0]!.id as string;
}
const row = async (id: string) => (await q(`select * from tenant_exports where id = $1`, [id]))[0]!;
const job = (exportId: string, tenantId = TENANT_A) =>
  ({ kind: 'tenant_export', tenantId, exportId }) as const;

beforeEach(() => {
  store = new MemoryExportStore();
});

const parseCsv = (s: string) => {
  // Simple RFC 4180 reader for assertions.
  const rows: string[][] = [];
  let cell = '';
  let rowCells: string[] = [];
  let quoted = false;
  const text = s.replace(/^\uFEFF/, '');
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') {
      rowCells.push(cell);
      cell = '';
    } else if (ch === '\r' && text[i + 1] === '\n') {
      rowCells.push(cell);
      rows.push(rowCells);
      rowCells = [];
      cell = '';
      i++;
    } else cell += ch;
  }
  const [header, ...body] = rows;
  return body.map((r) => Object.fromEntries(header!.map((h, i) => [h, r[i]])));
};

describe('runTenantExport (FEAT-062 §5.3)', () => {
  it('builds every registry file with the right rows, a matching manifest and the README (AC-3)', async () => {
    const id = await newExport();
    expect(await runTenantExport(deps(), job(id))).toBe('ready');
    const r = await row(id);
    expect(r.status).toBe('ready');
    expect(r.attempt).toBe(1);
    expect(r.expires_at.getTime() - r.ready_at.getTime()).toBe(24 * 3600_000);
    const zipBytes = store.objects.get(r.object_key)!;
    expect(r.object_key).toBe(`exports/${TENANT_A}/${id}/1.zip`);
    expect(Number(r.bytes)).toBe(zipBytes.length);
    const files = unzipSync(new Uint8Array(zipBytes));
    const text = (p: string) => strFromU8(files[p]!);

    for (const p of exportFilePaths()) expect(files[p], p).toBeDefined();
    expect(text('README.md')).toBe(EXPORT_README);

    const manifest = JSON.parse(text('manifest.json'));
    expect(manifest.formatVersion).toBe(1);
    for (const [p, f] of Object.entries(manifest.files) as [
      string,
      { sha256: string; bytes: number },
    ][]) {
      expect(createHash('sha256').update(files[p]!).digest('hex'), p).toBe(f.sha256);
      expect(files[p]!.length, p).toBe(f.bytes);
    }
    expect(manifest.missingFiles).toEqual([]);

    // Contacts, identities, consents (with the withdrawal), leads.
    const contacts = parseCsv(text('contacts/contacts.csv'));
    expect(contacts.map((c) => c.id).sort()).toEqual([a.contact, a.merged, a.otherContact].sort());
    expect(contacts.find((c) => c.id === a.contact)!.email).toBe(SUBJECT.email);
    expect(parseCsv(text('contacts/identities.csv'))).toHaveLength(3);
    const consents = parseCsv(text('contacts/consents.csv'));
    expect(consents.map((c) => c.decision).sort()).toEqual(['agreed', 'withdrawn']);
    expect(parseCsv(text('leads/leads.csv')).map((l) => l.id)).toEqual([a.lead]);

    // Conversations with messages in order, one line each.
    const convs = text('conversations/conversations.jsonl')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l));
    expect(convs.map((c) => c.id).sort()).toEqual(
      [a.widgetConv, a.emailConv, a.telegramConv, a.mentionConv, a.otherConv].sort(),
    );
    const widget = convs.find((c) => c.id === a.widgetConv);
    expect(widget.part).toBe(1);
    expect(widget.messages.map((m: { body: string }) => m.body)).toEqual([
      'Hi, I want a birthday cake',
      'Sure, what size?',
    ]);
    expect(widget.messages[0]).not.toHaveProperty('gap_embedding');

    // KB: the fact with its version; the source without its upload key; the files.
    const facts = text('kb/facts.jsonl')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l));
    expect(facts.find((f) => f.id === a.fact).versions).toHaveLength(1);
    const sources = parseCsv(text('kb/sources.csv'));
    expect(sources[0]).not.toHaveProperty('upload_key');
    const kbSource = sources.find((s) => s.file_key === KB_FILE)!;
    expect(text(`files/kb/${kbSource.id}-price list.pdf`)).toBe(KB_FILE_BODY);
    const att = parseCsv(text('conversations/email-attachments.csv'))[0]!;
    expect(text(`files/attachments/${att.id}-order.pdf`)).toBe('PDF attachment bytes');

    // Settings, team and channels (kind and state only).
    expect(JSON.parse(text('settings/business.json')).id).toBe(TENANT_A);
    expect(JSON.parse(text('settings/business.json'))).not.toHaveProperty('cost_governor_step');
    expect(parseCsv(text('settings/team.csv')).map((m) => m.email)).toEqual([
      'owner@kaki-bakery.test',
    ]);
    // Support access (FEAT-063 D9): rows with the operator's name, never an operator ID.
    const grants = parseCsv(text('settings/support-access.csv'));
    expect(grants).toHaveLength(1);
    expect(grants[0]!.operator_name).toBe('Sam Support');
    expect(grants[0]).not.toHaveProperty('operator_id');
    const sessions = parseCsv(text('settings/support-sessions.csv'));
    expect(sessions).toHaveLength(1);
    expect(sessions[0]).not.toHaveProperty('operator_id');
    expect(sessions[0]).not.toHaveProperty('operator_session_id');
    for (const f of ['settings/support-access.csv', 'settings/support-sessions.csv']) {
      expect(text(f)).not.toContain(supportIds.operator);
      expect(text(f)).not.toContain(supportIds.opSession);
    }
    const channels = JSON.parse(text('settings/channels.json'));
    expect(Object.keys(channels[0]).sort()).toEqual(['created_at', 'health', 'kind', 'state']);

    // Audit log: FEAT-060's columns, the seeded entries, personal data never.
    const auditRows = parseCsv(text('audit/audit-log.csv'));
    // UTF-8 with a BOM (the decoder drops it), CRLF, FEAT-060's header.
    expect([...files['audit/audit-log.csv']!.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    expect(text('audit/audit-log.csv').split('\r\n')[0]).toBe(
      'seq,time_sgt,time_utc,actor_type,actor_id,actor_name,event_type,subjects,payload,personal_data,prev_hash,hash',
    );
    expect(auditRows.filter((e) => e.event_type === 'test.seeded')).toHaveLength(3);

    // Counts.
    expect(r.counts).toMatchObject({
      conversations: 5,
      messages: 6,
      contacts: 3,
      leads: 1,
      consents: 2,
      attachments: 1,
      files: 2,
    });
    expect(manifest.counts).toEqual(r.counts);
  });

  it('holds no secret, no audit_pii data and nothing of tenant B (AC-3, AC-4)', async () => {
    const id = await newExport();
    await runTenantExport(deps(), job(id));
    const files = unzipSync(new Uint8Array(store.objects.get((await row(id)).object_key)!));
    const all = Buffer.concat(Object.values(files).map((f) => Buffer.from(f))).toString('latin1');
    for (const [name, s] of Object.entries(SECRET)) expect(all.includes(s), name).toBe(false);
    expect(all.includes(Buffer.from(SECRET.credential).toString('base64')), 'credential b64').toBe(
      false,
    );
    for (const tid of [TENANT_B, b.contact, b.widgetConv, b.lead, b.fact])
      expect(all.includes(tid), tid).toBe(false);
  });

  it('alerts the requester once and audits request-to-completion; the chain verifies (AC-5, AC-8)', async () => {
    const id = await newExport();
    await runTenantExport(deps(), job(id));
    const alerts = await q(
      `select kind, user_id, subject_type from notifications where tenant_id = $1 and subject_id = $2`,
      [TENANT_A, id],
    );
    expect(alerts.map((x) => [x.kind, x.user_id, x.subject_type])).toContainEqual([
      'export_ready',
      userA,
      'export',
    ]);
    const entries = await q(
      `select event_type, actor_type, payload from audit_entries where tenant_id = $1 and subject_refs @> array[$2]`,
      [TENANT_A, `export:${id}`],
    );
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ event_type: 'export.completed', actor_type: 'system' });
    expect(entries[0]!.payload.conversations).toBe(5);
    expect((await verifyChain(tdb.zone('dashboard'), TENANT_A)).ok).toBe(true);
  });

  it('a redelivered job for a ready export does nothing (AC-7)', async () => {
    const id = await newExport();
    await runTenantExport(deps(), job(id));
    const before = await row(id);
    expect(await runTenantExport(deps(), job(id))).toBe('skipped');
    expect(await row(id)).toEqual(before);
    // Another tenant's ID under this tenant's job is never found either.
    expect(await runTenantExport(deps(), job(id, TENANT_B))).toBe('skipped');
  });

  it('retries after a throw and fails `internal` after 3 attempts with an alert (AC-7)', async () => {
    const id = await newExport();
    store.failAfterWrites = 1;
    for (let i = 1; i <= 3; i++) {
      await expect(runTenantExport(deps(), job(id))).rejects.toThrow(/write failed/);
      const r = await row(id);
      expect([r.status, r.attempt]).toEqual(['running', i]);
    }
    expect(store.aborted).toHaveLength(3);
    expect(store.objects.size).toBe(0);
    expect(await runTenantExport(deps(), job(id))).toBe('failed');
    const r = await row(id);
    expect([r.status, r.failure]).toEqual(['failed', 'internal']);
    const alert = await q(
      `select kind from notifications where tenant_id = $1 and subject_id = $2`,
      [TENANT_A, id],
    );
    expect(alert.map((x) => x.kind)).toContain('export_failed');
    const e = await q(
      `select payload from audit_entries where tenant_id = $1 and event_type = 'export.failed' and subject_refs @> array[$2]`,
      [TENANT_A, `export:${id}`],
    );
    expect(e[0]!.payload).toEqual({ failure: 'internal' });
    // A retry that then succeeds after one failure keeps the second attempt's key.
    const id2 = await newExport();
    store = new MemoryExportStore();
    store.failAfterWrites = 1;
    await expect(runTenantExport(deps(), job(id2))).rejects.toThrow();
    store.failAfterWrites = null;
    expect(await runTenantExport(deps({ store }), job(id2))).toBe('ready');
    expect((await row(id2)).object_key).toBe(`exports/${TENANT_A}/${id2}/2.zip`);
  });

  it('fails `too_large` past the entry limit, without retrying (D10)', async () => {
    const id = await newExport();
    expect(
      await runTenantExport(deps({ limits: { maxEntries: 5, maxBytes: 1024 ** 3 } }), job(id)),
    ).toBe('failed');
    expect(await row(id)).toMatchObject({ status: 'failed', failure: 'too_large' });
    expect(store.objects.size).toBe(0);
  });

  it('writes progress while running and extends visibility (§5.3 steps 3 and 8)', async () => {
    const id = await newExport();
    const steps = new Set<string>();
    const extended: number[] = [];
    const zone = tdb.zone('export');
    const watcher = setInterval(() => {
      void owner
        .query(`select step from tenant_exports where id = $1`, [id])
        .then((r) => r.rows[0]?.step && steps.add(r.rows[0].step));
    }, 1);
    await runTenantExport({ ...deps(), exportDb: zone, extendEveryMs: 0 }, job(id), {
      extendVisibility: async (s) => void extended.push(s),
    });
    clearInterval(watcher);
    expect(extended.length).toBeGreaterThan(0);
    expect(new Set(extended)).toEqual(new Set([900]));
    expect(steps.size).toBeGreaterThan(0);
  });

  it('lists a missing file in the manifest without failing (§5.3 step 4)', async () => {
    const id = await newExport();
    await runTenantExport(
      deps({ files: { sources: memoryReader({}), attachments: memoryReader({}) } }),
      job(id),
    );
    const files = unzipSync(new Uint8Array(store.objects.get((await row(id)).object_key)!));
    const m = JSON.parse(strFromU8(files['manifest.json']!));
    expect(m.missingFiles.map((f: { kind: string }) => f.kind).sort()).toEqual([
      'attachments',
      'kb',
    ]);
    expect(m.counts.files).toBe(0);
  });

  it('deleteExportObject removes every version and accepts a missing key (AC-6)', async () => {
    const id = await newExport();
    await runTenantExport(deps(), job(id));
    const key = (await row(id)).object_key;
    const del = { kind: 'export_delete', tenantId: TENANT_A, exportId: id, key } as const;
    await deleteExportObject(store, del);
    expect(store.objects.has(key)).toBe(false);
    await deleteExportObject(store, del);
    await expect(
      deleteExportObject(store, { ...del, key: `exports/${TENANT_B}/x/1.zip` }),
    ).rejects.toThrow(/outside/);
  });
});
