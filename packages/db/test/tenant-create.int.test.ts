/** `createTenant` (ADR-026): a real tenant with its Owner, offline, at the first onboarding step. */
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTenant } from '../src/setup.js';
import { startTestDatabase, type TestDatabase } from '../src/testing.js';

let tdb: TestDatabase;
let owner: pg.Client;

beforeAll(async () => {
  tdb = await startTestDatabase();
  owner = new pg.Client({ connectionString: tdb.ownerUrl });
  await owner.connect();
});
afterAll(async () => {
  await owner?.end();
  await tdb?.stop();
});

const BRAIN = {
  name: 'BrainBubblz',
  slug: 'brainbubblz-test',
  ownerEmail: 'Owner@BrainBubblz.test',
  allowedOrigins: ['https://brainbubblz.test'],
};

describe('createTenant (ADR-026)', () => {
  it('creates the tenant, its Owner and the default rows, offline and not onboarded', async () => {
    const r = await createTenant(owner, BRAIN);
    expect(r.created).toBe(true);
    expect(r.widgetKey).toMatch(/^wk_[A-Za-z0-9_-]{24}$/);
    const t = await owner.query(
      'select name, slug, allowed_origins, widget_key from tenants where id = $1',
      [r.tenantId],
    );
    expect(t.rows[0]).toEqual({
      name: 'BrainBubblz',
      slug: 'brainbubblz-test',
      allowed_origins: ['https://brainbubblz.test'],
      widget_key: r.widgetKey,
    });
    const m = await owner.query(
      `select u.email, m.role from memberships m join users u on u.id = m.user_id
       where m.tenant_id = $1`,
      [r.tenantId],
    );
    expect(m.rows).toEqual([{ email: 'owner@brainbubblz.test', role: 'owner' }]);
    const o = await owner.query(
      'select current_step, first_live_at from onboarding_progress where tenant_id = $1',
      [r.tenantId],
    );
    expect(o.rows[0]).toEqual({ current_step: 'profile', first_live_at: null });
    const w = await owner.query(
      `select state from channel_connections where tenant_id = $1 and kind = 'widget'`,
      [r.tenantId],
    );
    for (const row of w.rows) expect(row.state).not.toBe('live');
    expect(
      (await owner.query('select 1 from widget_settings where tenant_id = $1', [r.tenantId]))
        .rowCount,
    ).toBe(1);
    expect(
      (await owner.query('select 1 from business_profiles where tenant_id = $1', [r.tenantId]))
        .rowCount,
    ).toBe(1);
  });

  it('returns the existing tenant for the same slug', async () => {
    const first = await owner.query<{ id: string }>('select id from tenants where slug = $1', [
      BRAIN.slug,
    ]);
    const again = await createTenant(owner, BRAIN);
    expect(again).toMatchObject({ created: false, tenantId: first.rows[0]!.id });
  });

  it('refuses a bad slug, email or origin and writes nothing', async () => {
    await expect(createTenant(owner, { ...BRAIN, slug: 'Bad Slug' })).rejects.toThrow(/slug/);
    await expect(
      createTenant(owner, { ...BRAIN, slug: 'ok-slug', ownerEmail: 'nope' }),
    ).rejects.toThrow(/email/);
    await expect(
      createTenant(owner, { ...BRAIN, slug: 'ok-slug', allowedOrigins: ['http://x.test/path'] }),
    ).rejects.toThrow(/origin/);
    expect((await owner.query(`select 1 from tenants where slug = 'ok-slug'`)).rowCount).toBe(0);
  });
});
