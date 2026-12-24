/**
 * Legal notices (GOV-07; FEAT-073 §5.4; AC-4): published through `publishLegalVersion` in the
 * operator zone (fan-out and frozen text), sent by `sendLegalNotices` in the outbox zone, with
 * an explicit `now` throughout.
 */
import type { OpsLegalPublish } from '@kaki/contracts';
import { startTestDatabase, TENANT_A, TENANT_B, type TestDatabase } from '@kaki/db/testing';
import type { Email, Mailer } from '@kaki/platform';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  addDays,
  publishLegalVersion,
  sendLegalNotices,
  sgtDay,
  SUB_PROCESSORS,
  withdrawLegalVersion,
  type SubProcessor,
} from '../src/index.js';

let tdb: TestDatabase;
let owner: pg.Client;
let opId: string;
const q = async (sql: string, args: unknown[] = []) => (await owner.query(sql, args)).rows;
const NOW = new Date('2026-12-24T14:00:00+08:00');
const MIN = 60_000;
const HOUR = 60 * MIN;
const at = (ms: number) => new Date(+NOW + ms);
const IN30 = addDays(sgtDay(NOW), 30);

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

async function member(tenantId: string, email: string, role: string, status = 'active') {
  const [u] = await q(`insert into users (email) values ($1) returning id`, [email]);
  await q(`insert into memberships (tenant_id, user_id, role, status) values ($1, $2, $3, $4)`, [
    tenantId,
    u!.id,
    role,
    status,
  ]);
}

const publish = (input: OpsLegalPublish, now = NOW) =>
  tdb.zone('operator').db.transaction((tx) =>
    publishLegalVersion(tx, input, {
      operatorId: opId,
      now,
      supportEmail: 'support@kakiagent.test',
      appUrl: 'https://app.kakiagent.test',
    }),
  );
const outbox = () => tdb.zone('outbox');
const notices = async (versionId: string) =>
  q(
    `select target_tenant_id, kind, sent_at, recipients, attempts, failed_at, cancelled_at
       from legal_notices where version_id = $1 order by target_tenant_id, kind`,
    [versionId],
  );
const chain = async (tenantId: string) =>
  q(
    `select event_type, payload, subject_refs from audit_entries
      where tenant_id = $1 and event_type = 'legal.notified' order by seq`,
    [tenantId],
  );

beforeAll(async () => {
  tdb = await startTestDatabase();
  owner = new pg.Client({ connectionString: tdb.ownerUrl });
  await owner.connect();
  opId = (
    await q(
      `insert into operators (email, display_name) values ('legal-send@kakiagent.test', 'Legal') returning id`,
    )
  )[0]!.id;
  await member(TENANT_A, 'legal-admin@a.test', 'admin');
  await member(TENANT_A, 'legal-agent@a.test', 'agent');
  await member(TENANT_A, 'legal-removed@a.test', 'admin', 'deactivated');
  await member(TENANT_B, 'legal-admin@b.test', 'admin');
});
afterAll(async () => {
  await owner?.end();
  await tdb?.stop();
});

const emailsOf = async (tenantId: string, roles: string[]) =>
  (
    await q(
      `select u.email from memberships m join users u on u.id = m.user_id
        where m.tenant_id = $1 and m.status = 'active' and m.role = any($2) order by u.email`,
      [tenantId, roles],
    )
  ).map((r) => r.email as string);

describe('sendLegalNotices (AC-4)', () => {
  it('terms: the frozen text to each Owner only, once, with one codes-only chain entry', async () => {
    const { version, notices: queued } = await publish({
      document: 'tos',
      version: 'V2',
      summary: 'Clearer refunds.',
      effectiveOn: IN30,
      material: true,
    });
    expect(queued).toBe(2);
    const { m, sent } = mailer();
    expect(await sendLegalNotices(outbox(), m, NOW)).toEqual({
      notices: 2,
      sent: 2,
      retried: 0,
      failed: 0,
    });
    const owners = [
      ...(await emailsOf(TENANT_A, ['owner'])),
      ...(await emailsOf(TENANT_B, ['owner'])),
    ];
    expect(sent.map((e) => e.to).sort()).toEqual(owners.sort());
    expect(
      sent.every((e) => e.text === version.noticeBody && e.subject === version.noticeSubject),
    ).toBe(true);
    expect(sent[0]!.text).toContain('https://app.kakiagent.test/legal/tos?version=V2');
    for (const bad of ['legal-admin@a.test', 'legal-agent@a.test', 'legal-removed@a.test'])
      expect(sent.map((e) => e.to)).not.toContain(bad);
    expect(await chain(TENANT_A)).toEqual([
      {
        event_type: 'legal.notified',
        subject_refs: [expect.stringMatching(/^legal_document:/)],
        payload: { document: 'tos', version: 'v2', kind: 'notice' },
      },
    ]);
    const rows = await notices(version.id);
    expect(rows.every((r) => r.sent_at && r.recipients === 1 && r.attempts === 1)).toBe(true);
    // Never twice.
    const again = mailer();
    expect(await sendLegalNotices(outbox(), again.m, at(HOUR))).toMatchObject({ notices: 0 });
    expect(again.sent).toEqual([]);
  });

  it('withdrawal: emails the tenants already told, cancels the rest (D5)', async () => {
    // tos V2 above was sent to both; withdraw it.
    const [v] = await q(`select id from legal_documents where document = 'tos' and version = 'V2'`);
    const out = await tdb
      .zone('operator')
      .db.transaction((tx) => withdrawLegalVersion(tx, v!.id, { operatorId: opId, now: at(HOUR) }));
    expect(out.notices).toBe(2);
    const { m, sent } = mailer();
    expect(await sendLegalNotices(outbox(), m, at(2 * HOUR))).toMatchObject({ sent: 2 });
    expect(sent[0]!.subject).toMatch(/^Cancelled: /);
    expect(sent[0]!.text).toContain("We've cancelled version V2 of our Terms of Service");
    expect((await chain(TENANT_B)).map((e) => e.payload.kind)).toEqual(['notice', 'withdrawn']);
  });

  it('sub-processors: Owners and Admins; a deleting tenant gets nothing; unsent notices are cancelled on withdrawal', async () => {
    await q(
      `update tenants set deletion_requested_at = now(), delete_after = now() + interval '30 days' where id = $1`,
      [TENANT_B],
    );
    (SUB_PROCESSORS as SubProcessor[]).push({
      name: 'Example SMS Gateway',
      service: 'Text messages',
      purpose: 'Sends texts',
      location: 'Tokyo, Japan',
      dataAtRest: false,
    });
    try {
      const { version, notices: queued } = await publish({
        document: 'subprocessors',
        version: IN30,
        summary: 'Adds SMS.',
        effectiveOn: IN30,
      });
      expect(queued).toBe(1);
      expect((await notices(version.id)).map((r) => r.target_tenant_id)).toEqual([TENANT_A]);
      const { m, sent } = mailer();
      await sendLegalNotices(outbox(), m, at(3 * HOUR));
      expect(sent.map((e) => e.to).sort()).toEqual(await emailsOf(TENANT_A, ['owner', 'admin']));
      expect(sent[0]!.text).toContain('reply to support@kakiagent.test');

      // Withdrawn after it was sent: the tenant told gets a withdrawal email.
      await tdb
        .zone('operator')
        .db.transaction((tx) =>
          withdrawLegalVersion(tx, version.id, { operatorId: opId, now: at(4 * HOUR) }),
        );
      expect((await notices(version.id)).map((r) => r.kind)).toEqual(['notice', 'withdrawn']);
      const w = mailer();
      expect(await sendLegalNotices(outbox(), w.m, at(4 * HOUR))).toMatchObject({ sent: 1 });
      expect(w.sent.map((e) => e.to).sort()).toEqual(await emailsOf(TENANT_A, ['owner', 'admin']));
      expect(w.sent[0]!.text).toContain("We've cancelled the sub-processor change");
    } finally {
      (SUB_PROCESSORS as SubProcessor[]).pop();
      await q(
        `update tenants set deletion_requested_at = null, delete_after = null where id = $1`,
        [TENANT_B],
      );
    }
  });

  it('retries with backoff when no address accepts, fails after 24 h, and a cancelled notice is never sent', async () => {
    const t0 = at(5 * HOUR);
    const { version } = await publish(
      { document: 'aup', version: 'v2', summary: 'Stricter.', effectiveOn: IN30, material: true },
      t0,
    );
    const down = mailer(() => true);
    expect(await sendLegalNotices(outbox(), down.m, t0)).toMatchObject({ notices: 2, retried: 2 });
    const [r1] = await q(
      `select attempts, next_attempt_at from legal_notices where version_id = $1 limit 1`,
      [version.id],
    );
    expect(r1!.attempts).toBe(1);
    expect(new Date(r1!.next_attempt_at).getTime()).toBe(+t0 + MIN);
    // Not due yet.
    expect(await sendLegalNotices(outbox(), down.m, new Date(+t0 + 30_000))).toMatchObject({
      notices: 0,
    });
    // After 24 h the next failure is final.
    expect(await sendLegalNotices(outbox(), down.m, new Date(+t0 + 25 * HOUR))).toMatchObject({
      failed: 2,
    });
    expect((await notices(version.id)).every((r) => r.failed_at)).toBe(true);
    expect(
      (await chain(TENANT_A)).filter(
        (e) => e.payload.version === 'v2' && e.payload.document === 'aup',
      ),
    ).toEqual([]);

    // A withdrawn version's unsent notices are cancelled and never claimed.
    const t1 = at(30 * HOUR);
    const { version: dpa } = await publish(
      {
        document: 'dpa',
        version: 'v2',
        summary: 'Clause.',
        effectiveOn: addDays(IN30, 2),
        material: true,
      },
      t1,
    );
    await tdb
      .zone('operator')
      .db.transaction((tx) => withdrawLegalVersion(tx, dpa.id, { operatorId: opId, now: t1 }));
    const { m, sent } = mailer();
    expect(await sendLegalNotices(outbox(), m, new Date(+t1 + MIN))).toMatchObject({ notices: 0 });
    expect(sent).toEqual([]);
    expect((await notices(dpa.id)).every((r) => r.cancelled_at)).toBe(true);
  });
});
