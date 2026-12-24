/**
 * Legal documents for tenants (FEAT-073 §3; AC-1, AC-5, AC-7): `/auth/options`, the public
 * version text, the terms state and Owner re-acceptance, and Privacy and data's documents,
 * PDFs and hosted notice from the versions in effect. The api's clock is set per step.
 */
import { SEED_TERMS_VERSION } from '@kaki/db/setup';
import { startTestDatabase, TENANT_A, TENANT_B, type TestDatabase } from '@kaki/db/testing';
import { registrySnapshot } from '@kaki/governance';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { buildApp } from '../src/app.js';
import { sessionCookie, testApp } from './support.js';

let tdb: TestDatabase;
let app: Awaited<ReturnType<typeof buildApp>>;
let owner: pg.Client;
let asA: string;
let asB: string;
let asAdmin: string;
let asAgent: string;
let now = new Date('2027-03-01T02:00:00Z');
let seq = 10;

beforeAll(async () => {
  tdb = await startTestDatabase();
  app = await testApp(tdb, { now: () => now });
  owner = new pg.Client({ connectionString: tdb.ownerUrl });
  await owner.connect();
  for (const [email, role] of [
    ['admin@kaki-bakery.test', 'admin'],
    ['agent@kaki-bakery.test', 'agent'],
  ] as const) {
    const u = await owner.query<{ id: string }>(
      `insert into users (email) values ($1) returning id`,
      [email],
    );
    await owner.query(`insert into memberships (tenant_id, user_id, role) values ($1, $2, $3)`, [
      TENANT_A,
      u.rows[0]!.id,
      role,
    ]);
  }
  asA = await sessionCookie(tdb, 'owner@kaki-bakery.test');
  asB = await sessionCookie(tdb, 'owner@second-tenant.test');
  asAdmin = await sessionCookie(tdb, 'admin@kaki-bakery.test');
  asAgent = await sessionCookie(tdb, 'agent@kaki-bakery.test');
});
afterAll(async () => {
  await app?.close();
  await owner?.end();
  await tdb?.stop();
});

const get = (url: string, who?: string) =>
  app.inject({ method: 'GET', url, headers: who ? { cookie: who } : {} });
const accept = (who: string, versions: { document: string; version: string }[]) =>
  app.inject({
    method: 'POST',
    url: '/api/v1/terms/accept',
    headers: { cookie: who },
    payload: { versions },
  });
const stateOf = async (who: string) =>
  Object.fromEntries(
    (await get('/api/v1/terms', who))
      .json()
      .documents.map((d: { document: string; state: string }) => [d.document, d.state]),
  );

/** A published version (the operator route is T4's; here the row is enough). */
async function publish(
  document: string,
  version: string,
  effectiveAt: string,
  opts: { material?: boolean; snapshot?: unknown; body?: string } = {},
) {
  const sp = document === 'subprocessors';
  const r = await owner.query(
    `insert into legal_documents (document, seq, version, title, summary, body, snapshot, material,
                                  needs_notice, published_at, effective_at)
     values ($1, $2, $3, $4, 'Clearer wording.', $5, $6, $7, false, $8, $9) returning id`,
    [
      document,
      seq++,
      version,
      sp ? 'Sub-processors and transfers' : 'Terms of Service',
      opts.body ?? null,
      sp ? JSON.stringify(opts.snapshot) : null,
      !sp && (opts.material ?? true),
      now,
      effectiveAt,
    ],
  );
  return r.rows[0].id as string;
}

describe('versions in effect (AC-1)', () => {
  it('/auth/options and the public text follow the versions in effect', async () => {
    const opts = (await get('/api/v1/auth/options')).json();
    expect(opts.terms).toEqual([
      { document: 'tos', title: 'Terms of Service', version: SEED_TERMS_VERSION },
      { document: 'aup', title: 'Acceptable Use Policy', version: SEED_TERMS_VERSION },
      { document: 'dpa', title: 'Data Processing Agreement', version: SEED_TERMS_VERSION },
    ]);
    const tos = await get('/api/v1/legal/tos');
    expect(tos.json()).toEqual({
      document: 'tos',
      title: 'Terms of Service',
      version: SEED_TERMS_VERSION,
      effectiveOn: SEED_TERMS_VERSION,
      summary: 'First version.',
      body: null,
      upcoming: null,
    });
    expect((await get('/api/v1/legal/subprocessors')).statusCode).toBe(404);
    expect((await get('/api/v1/legal/tos?version=nope')).statusCode).toBe(404);
  });

  it('the dev seed is current: every document ok, only the Owner may accept', async () => {
    expect(await stateOf(asA)).toEqual({ tos: 'ok', aup: 'ok', dpa: 'ok' });
    expect((await get('/api/v1/terms', asA)).json()).toMatchObject({
      canAccept: true,
      subProcessorChange: null,
    });
    expect((await get('/api/v1/terms', asAdmin)).json().canAccept).toBe(false);
    expect((await get('/api/v1/terms')).statusCode).toBe(401);
  });
});

describe('re-acceptance (AC-5)', () => {
  it('a scheduled material version is due; the Owner accepts it early, Admins and Agents cannot', async () => {
    await publish('tos', 'v2', '2027-04-01T00:00:00+08:00', { body: 'New terms.\n\nPart two.' });
    const a = (await get('/api/v1/terms', asA)).json();
    expect(a.documents[0]).toMatchObject({
      document: 'tos',
      state: 'due',
      current: { version: SEED_TERMS_VERSION },
      toAccept: { version: 'v2', effectiveOn: '2027-04-01', summary: 'Clearer wording.' },
    });
    expect(await stateOf(asB)).toEqual({ tos: 'due', aup: 'ok', dpa: 'ok' });
    // The public page offers the upcoming version and serves its text.
    expect((await get('/api/v1/legal/tos')).json().upcoming).toEqual({
      version: 'v2',
      effectiveOn: '2027-04-01',
    });
    expect((await get('/api/v1/legal/tos?version=v2')).json()).toMatchObject({
      version: 'v2',
      body: 'New terms.\n\nPart two.',
      upcoming: null,
    });

    for (const who of [asAdmin, asAgent])
      expect((await accept(who, [{ document: 'tos', version: 'v2' }])).statusCode).toBe(403);
    const stale = await accept(asA, [{ document: 'tos', version: SEED_TERMS_VERSION }]);
    expect(stale.statusCode).toBe(409);
    expect(stale.json().error).toBe('terms_changed');
    const extra = await accept(asA, [
      { document: 'tos', version: 'v2' },
      { document: 'aup', version: SEED_TERMS_VERSION },
    ]);
    expect(extra.statusCode).toBe(409);

    const ok = await accept(asA, [{ document: 'tos', version: 'v2' }]);
    expect(ok.statusCode).toBe(200);
    expect(ok.json().documents[0]).toMatchObject({
      state: 'ok',
      accepted: { version: 'v2' },
      toAccept: null,
    });
    const audit = await owner.query(
      `select payload from audit_entries where tenant_id = $1 and event_type = 'terms.accepted'
        order by seq desc limit 1`,
      [TENANT_A],
    );
    expect(audit.rows[0].payload).toEqual({ tos: 'v2', reason: 'reaccept' });
    // Tenant B's state is its own.
    expect(await stateOf(asB)).toEqual({ tos: 'due', aup: 'ok', dpa: 'ok' });
    // Nothing more to accept now.
    expect((await accept(asA, [{ document: 'tos', version: 'v2' }])).statusCode).toBe(409);
  });

  it('once in effect it is required until accepted; early acceptance stays ok; non-material needs nothing', async () => {
    now = new Date('2027-04-02T02:00:00Z');
    expect(await stateOf(asA)).toEqual({ tos: 'ok', aup: 'ok', dpa: 'ok' });
    expect(await stateOf(asB)).toEqual({ tos: 'required', aup: 'ok', dpa: 'ok' });
    await publish('aup', 'v2', '2027-04-02T00:00:00+08:00', { material: false });
    expect(await stateOf(asB)).toEqual({ tos: 'required', aup: 'ok', dpa: 'ok' });
    expect(
      (await get('/api/v1/auth/options')).json().terms.map((t: { version: string }) => t.version),
    ).toEqual(['v2', 'v2', SEED_TERMS_VERSION]);
    expect((await accept(asB, [{ document: 'tos', version: 'v2' }])).statusCode).toBe(200);
    expect(await stateOf(asB)).toEqual({ tos: 'ok', aup: 'ok', dpa: 'ok' });
  });
});

describe('Privacy and data from the versions in effect (AC-7)', () => {
  const NEW = {
    name: 'Example SMS Gateway',
    service: 'Text messages',
    purpose: 'Sends texts',
    location: 'Tokyo, Japan',
    dataAtRest: false,
  };

  it('shows the upcoming list with its diff, then the new list once it takes effect', async () => {
    const next = registrySnapshot();
    next.subProcessors.push(NEW);
    await publish('subprocessors', '2027-05-01', '2027-05-01T00:00:00+08:00', { snapshot: next });
    await publish('dpa', 'v3', '2027-04-20T00:00:00+08:00', { material: false });
    const before = (await get('/api/v1/settings/privacy', asA)).json();
    expect(before.documents).toMatchObject({
      version: '2026-10-27',
      effectiveOn: '2026-10-27',
      dpaVersion: SEED_TERMS_VERSION,
      upcoming: {
        version: '2027-05-01',
        effectiveOn: '2027-05-01',
        diff: { added: [NEW.name], needsNotice: true },
      },
    });
    expect(before.documents.subProcessors.map((s: { name: string }) => s.name)).not.toContain(
      NEW.name,
    );
    expect(before.terms.subProcessorChange).toEqual({
      version: '2027-05-01',
      effectiveOn: '2027-05-01',
      added: [NEW.name],
      changed: [],
    });
    const pdfBefore = await get('/api/v1/settings/privacy/documents/data-flow.pdf', asA);
    expect(pdfBefore.headers['content-disposition']).toContain('data-flow-2026-10-27.pdf');

    await app.inject({
      method: 'PUT',
      url: '/api/v1/settings/privacy/notice',
      headers: { cookie: asA },
      payload: {
        version: 0,
        mode: 'template',
        fields: {
          contactName: 'Mei Lin',
          contactEmail: 'dpo@kakibakery.test',
          contactPhone: null,
          address: null,
          extra: null,
        },
      },
    });
    expect((await get('/privacy/wk_dev_bakery')).body).not.toContain(NEW.name);

    now = new Date('2027-05-01T01:00:00Z');
    const after = (await get('/api/v1/settings/privacy', asA)).json();
    expect(after.documents).toMatchObject({
      version: '2027-05-01',
      effectiveOn: '2027-05-01',
      dpaVersion: 'v3',
      upcoming: null,
    });
    expect(after.documents.subProcessors.map((s: { name: string }) => s.name)).toContain(NEW.name);
    expect(after.terms.subProcessorChange).toBeNull();
    const pdfAfter = await get('/api/v1/settings/privacy/documents/data-flow.pdf', asA);
    expect(pdfAfter.headers['content-disposition']).toContain('data-flow-2027-05-01.pdf');
    expect(pdfAfter.rawPayload.equals(pdfBefore.rawPayload)).toBe(false);
    expect((await get('/api/v1/settings/privacy/documents/dpa.pdf', asA)).statusCode).toBe(200);
    expect((await get('/privacy/wk_dev_bakery')).body).toContain(NEW.name);
  });

  it('a withdrawn version is never served', async () => {
    const id = await publish('tos', 'v9', '2027-09-01T00:00:00+08:00');
    const op = await owner.query(
      `insert into operators (email, display_name) values ('legal-op@kakiagent.test', 'Op') returning id`,
    );
    await owner.query(
      `update legal_documents set withdrawn_at = $2, withdrawn_by = $3 where id = $1`,
      [id, now, op.rows[0].id],
    );
    expect((await get('/api/v1/legal/tos?version=v9')).statusCode).toBe(404);
    expect((await get('/api/v1/legal/tos')).json().upcoming).toBeNull();
    expect(await stateOf(asA)).toEqual({ tos: 'ok', aup: 'ok', dpa: 'ok' });
  });
});
