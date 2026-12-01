/**
 * Closing channels when deletion is scheduled (FEAT-010 T4, §5.2; AC-5): live connections go
 * offline with a system `channel.offline` entry, Telegram's credential, settings and alert
 * links are cleared, the email domain is cleared, and the token and domain come back for the
 * after-commit cleanup. Another tenant is untouched.
 */
import { randomBytes } from 'node:crypto';
import { withTenant } from '@kaki/db';
import { startTestDatabase, TENANT_A, TENANT_B, type TestDatabase } from '@kaki/db/testing';
import { verifyChain } from '@kaki/governance';
import { localSealer } from '@kaki/platform/secrets';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeChannelsForDeletion, connectTelegram } from '../src/index.js';
import { fakeBotApi, fixtureToken } from '../src/telegram/fake.js';

let tdb: TestDatabase;
let owner: pg.Client;
const sealer = localSealer(randomBytes(32));
const fake = fakeBotApi();
const deps = {
  sealer,
  hookUrl: (id: string) => `https://hooks.kaki.test/hooks/telegram/${id}`,
  api: { base: fake.base, fetch: fake.fetch },
};
const close = (t: string) =>
  withTenant(tdb.zone('dashboard'), t, (tx) =>
    closeChannelsForDeletion(tx, { tenantId: t, sealer }),
  );
const states = async (t: string) =>
  (
    await owner.query<{ kind: string; state: string }>(
      `select kind, state from channel_connections where tenant_id = $1 order by kind`,
      [t],
    )
  ).rows;

beforeAll(async () => {
  tdb = await startTestDatabase();
  owner = new pg.Client({ connectionString: tdb.ownerUrl });
  await owner.connect();
});
afterAll(async () => {
  await owner?.end();
  await tdb?.stop();
});

describe('closeChannelsForDeletion (FEAT-010 §5.2)', () => {
  it('a tenant with nothing live or connected: nothing changes, nothing returned', async () => {
    await owner.query(`update channel_connections set state = 'offline' where tenant_id = $1`, [
      TENANT_B,
    ]);
    const before = await states(TENANT_B);
    expect(await close(TENANT_B)).toEqual({
      liveKinds: [],
      telegramToken: null,
      emailDomain: null,
    });
    expect(await states(TENANT_B)).toEqual(before);
  });

  it('takes every live channel offline, clears Telegram and the domain, returns the token and domain', async () => {
    const userId = (
      await owner.query<{ user_id: string }>(
        `select user_id from memberships where tenant_id = $1 and role = 'owner'`,
        [TENANT_A],
      )
    ).rows[0]!.user_id;
    await connectTelegram(tdb.zone('dashboard'), deps, {
      tenantId: TENANT_A,
      userId,
      token: fixtureToken(830001),
    });
    await owner.query(
      `update channel_connections set state = 'live' where tenant_id = $1 and kind in ('widget', 'telegram')`,
      [TENANT_A],
    );
    await owner.query(
      `insert into channel_connections (tenant_id, kind, state, offline_mode, health)
       values ($1, 'email', 'offline', 'hidden', 'ok')`,
      [TENANT_A],
    );
    await owner.query(
      `insert into email_settings (tenant_id, connection_id, forwarding_local, domain, domain_address, domain_state)
       select $1, id, 'kaki-close-a', 'mail.kakibakery.test', 'hello@mail.kakibakery.test', 'verified'
         from channel_connections where tenant_id = $1 and kind = 'email'`,
      [TENANT_A],
    );
    const otherBefore = await states(TENANT_B);

    expect(await close(TENANT_A)).toEqual({
      liveKinds: ['telegram', 'widget'],
      telegramToken: fixtureToken(830001),
      emailDomain: 'mail.kakibakery.test',
    });
    expect((await states(TENANT_A)).every((c) => c.state === 'offline')).toBe(true);
    const tg = await owner.query(
      `select credential_ciphertext, credential_key_ref, health from channel_connections
        where tenant_id = $1 and kind = 'telegram'`,
      [TENANT_A],
    );
    expect(tg.rows[0]).toEqual({
      credential_ciphertext: null,
      credential_key_ref: null,
      health: 'unknown',
    });
    expect(
      (await owner.query(`select 1 from telegram_settings where tenant_id = $1`, [TENANT_A]))
        .rowCount,
    ).toBe(0);
    const mail = await owner.query(
      `select domain, domain_state, forwarding_local from email_settings where tenant_id = $1`,
      [TENANT_A],
    );
    expect(mail.rows[0]).toEqual({
      domain: null,
      domain_state: null,
      forwarding_local: 'kaki-close-a',
    });

    const entries = await owner.query<{ event_type: string; actor_type: string; payload: unknown }>(
      `select event_type, actor_type, payload from audit_entries
        where tenant_id = $1 and payload->>'reason' = 'tenant_deletion' order by seq`,
      [TENANT_A],
    );
    expect(entries.rows.map((e) => [e.event_type, e.actor_type])).toEqual([
      ['channel.offline', 'system'],
      ['channel.offline', 'system'],
      ['channel.disconnected', 'system'],
      ['channel.domain_removed', 'system'],
    ]);
    expect((await verifyChain(tdb.zone('dashboard'), TENANT_A)).ok).toBe(true);
    expect(await states(TENANT_B)).toEqual(otherBefore);

    // A second call finds nothing left to close.
    expect(await close(TENANT_A)).toEqual({
      liveKinds: [],
      telegramToken: null,
      emailDomain: null,
    });
  });
});
