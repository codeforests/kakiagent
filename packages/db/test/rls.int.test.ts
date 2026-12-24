/**
 * Cross-tenant RLS suite (GOV-03, ADR-005; plan §2 done-when 2). Every tenant-scoped
 * table must have forced RLS, a policy, and an entry in TENANT_SCOPED_TABLES; tenant
 * B's context can never read or write tenant A's rows, even with hand-written SQL.
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TENANT_SCOPED_TABLES } from '../src/schema.js';
import { BAKERY_HOURS } from '../src/setup.js';
import { startTestDatabase, TENANT_A, TENANT_B, type TestDatabase } from '../src/testing.js';

let tdb: TestDatabase;
let owner: pg.Client;

async function asRole<T>(
  role:
    | 'app_dashboard'
    | 'app_agent_visitor'
    | 'app_outbox'
    | 'app_identity'
    | 'app_ingest'
    | 'app_export'
    | 'app_operator',
  tenantId: string | null,
  fn: (c: pg.Client) => Promise<T>,
) {
  const c = new pg.Client({ connectionString: tdb.urlFor(role) });
  await c.connect();
  try {
    await c.query('begin');
    if (tenantId) await c.query(`select set_config('app.tenant_id', $1, true)`, [tenantId]);
    const out = await fn(c);
    await c.query('rollback');
    return out;
  } finally {
    await c.end();
  }
}

beforeAll(async () => {
  tdb = await startTestDatabase();
  owner = new pg.Client({ connectionString: tdb.ownerUrl });
  await owner.connect();
  // Seed one conversation and message per tenant, as the owner (bypasses RLS as superuser).
  for (const t of [TENANT_A, TENANT_B]) {
    const conv = await owner.query(
      `insert into conversations (tenant_id, channel, visitor_id) values ($1, 'widget', gen_random_uuid()) returning id`,
      [t],
    );
    await owner.query(
      `insert into messages (tenant_id, conversation_id, author, body) values ($1, $2, 'visitor', $3)`,
      [t, conv.rows[0].id, `secret of ${t}`],
    );
  }
});

afterAll(async () => {
  await owner?.end();
  await tdb?.stop();
});

describe('schema guard', () => {
  it('every table with tenant_id is forced-RLS, has a policy and is in the suite', async () => {
    const { rows } = await owner.query<{
      table: string;
      forced: boolean;
      enabled: boolean;
      policies: number;
    }>(`
      select c.relname as table, c.relforcerowsecurity as forced, c.relrowsecurity as enabled,
             (select count(*)::int from pg_policies p where p.schemaname = 'public' and p.tablename = c.relname) as policies
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relkind = 'r'
        and (exists (select 1 from information_schema.columns col
                     where col.table_schema = 'public' and col.table_name = c.relname and col.column_name = 'tenant_id')
             or c.relname = 'tenants')`);
    expect(rows.map((r) => r.table).sort()).toEqual([...TENANT_SCOPED_TABLES].sort());
    for (const r of rows) {
      expect(r, r.table).toMatchObject({ enabled: true, forced: true });
      expect(r.policies, r.table).toBeGreaterThan(0);
    }
  });

  it('application roles neither own tables nor bypass RLS', async () => {
    const { rows } = await owner.query(
      `select rolname, rolsuper, rolbypassrls from pg_roles where rolname in ('app_dashboard','app_agent_visitor','app_outbox','app_identity','app_ingest','app_export','app_operator')`,
    );
    expect(rows).toHaveLength(7);
    for (const r of rows) expect(r).toMatchObject({ rolsuper: false, rolbypassrls: false });
    const owned = await owner.query(
      `select tablename from pg_tables where schemaname = 'public' and tableowner in ('app_dashboard','app_agent_visitor','app_outbox','app_identity','app_ingest','app_export','app_operator')`,
    );
    expect(owned.rows).toEqual([]);
  });
});

describe.each(['app_dashboard', 'app_agent_visitor'] as const)(
  'cross-tenant isolation as %s',
  (role) => {
    it("tenant B's context cannot read tenant A's messages, even with a hand-written query", async () => {
      const rows = await asRole(
        role,
        TENANT_B,
        async (c) =>
          (await c.query(`select tenant_id, body from messages where tenant_id = $1`, [TENANT_A]))
            .rows,
      );
      expect(rows).toEqual([]);
      const own = await asRole(
        role,
        TENANT_B,
        async (c) => (await c.query(`select tenant_id from messages`)).rows,
      );
      expect(own.length).toBeGreaterThan(0);
      expect(own.every((r) => r.tenant_id === TENANT_B)).toBe(true);
    });

    it("cannot read tenant A's conversations", async () => {
      const rows = await asRole(
        role,
        TENANT_B,
        async (c) =>
          (await c.query(`select id from conversations where tenant_id = $1`, [TENANT_A])).rows,
      );
      expect(rows).toEqual([]);
    });

    it('sees nothing when no tenant context is set (fail closed)', async () => {
      const rows = await asRole(
        role,
        null,
        async (c) => (await c.query(`select id from messages`)).rows,
      );
      expect(rows).toEqual([]);
    });
  },
);

describe('cross-tenant writes', () => {
  it("visitor role in tenant B cannot insert into tenant A's conversation", async () => {
    const convA = (
      await owner.query(`select id from conversations where tenant_id = $1 limit 1`, [TENANT_A])
    ).rows[0].id;
    await expect(
      asRole('app_agent_visitor', TENANT_B, (c) =>
        c.query(
          `insert into messages (tenant_id, conversation_id, author, body) values ($1, $2, 'visitor', 'x')`,
          [TENANT_A, convA],
        ),
      ),
    ).rejects.toThrow(/row-level security/);
  });

  it('visitor role cannot read the tenants table directly', async () => {
    await expect(
      asRole('app_agent_visitor', TENANT_A, (c) => c.query(`select * from tenants`)),
    ).rejects.toThrow(/permission denied/);
  });

  it('the widget-key resolver returns only the matching tenant', async () => {
    const rows = await asRole(
      'app_agent_visitor',
      null,
      async (c) => (await c.query(`select * from resolve_widget_key('wk_dev_bakery')`)).rows,
    );
    expect(rows).toEqual([
      { tenant_id: TENANT_A, allowed_origins: ['http://localhost:5175'], status: 'active' },
    ]);
    const none = await asRole(
      'app_agent_visitor',
      null,
      async (c) => (await c.query(`select * from resolve_widget_key('nope')`)).rows,
    );
    expect(none).toEqual([]);
  });
});

// ---- FEAT-022: facts, chunks and the visitor views (ADR-009, ADR-010; AC-6) ----------

const VEC = `[${Array.from({ length: 1024 }, (_, i) => (i === 0 ? 1 : 0)).join(',')}]`;

/** One fact per lifecycle case for each tenant, with a chunk each. Returns name → id. */
async function seedFacts(tenantId: string) {
  const cases: [string, string, string | null, string | null][] = [
    // name, status, gst_treatment, valid_until
    ['approved', 'approved', 'inclusive', null],
    ['needs_review', 'needs_review', 'inclusive', null],
    ['rejected', 'rejected', 'inclusive', null],
    ['conflicted', 'conflicted', 'inclusive', null],
    ['disabled', 'disabled', 'inclusive', null],
    ['expired', 'approved', 'inclusive', '2020-01-01T00:00:00Z'],
    ['gst_unknown', 'approved', 'unknown', null],
  ];
  const ids: Record<string, string> = {};
  for (const [name, status, gst, validUntil] of cases) {
    const { rows } = await owner.query(
      `insert into facts (tenant_id, type, status, value, gst_treatment, valid_until)
       values ($1, 'product', $2, $3, $4, $5) returning id`,
      [
        tenantId,
        status,
        { name: `${name} of ${tenantId}`, priceCents: 5500, currency: 'SGD' },
        gst,
        validUntil,
      ],
    );
    ids[name] = rows[0].id;
    await owner.query(
      `insert into fact_versions (tenant_id, fact_id, version, status, value, gst_treatment)
       select tenant_id, id, version, status, value, gst_treatment from facts where tenant_id = $1 and id = $2`,
      [tenantId, rows[0].id],
    );
    await owner.query(
      `insert into kb_chunks (tenant_id, fact_id, fact_version, content, embedding) values ($1, $2, 1, $3, $4)`,
      [tenantId, rows[0].id, name, VEC],
    );
  }
  return ids;
}

describe('facts and the visitor views', () => {
  let factsA: Record<string, string>;
  let factsB: Record<string, string>;
  beforeAll(async () => {
    factsA = await seedFacts(TENANT_A);
    factsB = await seedFacts(TENANT_B);
  });

  it.each(['facts', 'fact_versions', 'kb_chunks', 'business_profiles'])(
    'the visitor role cannot read the base table %s',
    async (table) => {
      await expect(
        asRole('app_agent_visitor', TENANT_A, (c) => c.query(`select * from ${table}`)),
      ).rejects.toThrow(/permission denied/);
    },
  );

  it('visitor_facts holds only approved, enabled, unexpired, quotable facts of the tenant', async () => {
    const rows = await asRole(
      'app_agent_visitor',
      TENANT_A,
      async (c) => (await c.query(`select tenant_id, id from visitor_facts`)).rows,
    );
    expect(rows).toEqual([{ tenant_id: TENANT_A, id: factsA.approved }]);
  });

  it('GST-unknown prices are hidden only at a GST-registered tenant (KB-15)', async () => {
    // Tenant B (second tenant) is not GST-registered, so its GST-unknown price is usable.
    const rows = await asRole(
      'app_agent_visitor',
      TENANT_B,
      async (c) => (await c.query(`select id from visitor_facts order by id`)).rows,
    );
    expect(rows.map((r) => r.id).sort()).toEqual([factsB.approved, factsB.gst_unknown].sort());
  });

  it("tenant B's context never sees tenant A's facts or chunks, even when asked by ID", async () => {
    const facts = await asRole(
      'app_agent_visitor',
      TENANT_B,
      async (c) =>
        (
          await c.query(`select id from visitor_facts where tenant_id = $1 or id = $2`, [
            TENANT_A,
            factsA.approved,
          ])
        ).rows,
    );
    expect(facts).toEqual([]);
    const chunks = await asRole(
      'app_agent_visitor',
      TENANT_B,
      async (c) =>
        (await c.query(`select fact_id from visitor_chunks where tenant_id = $1`, [TENANT_A])).rows,
    );
    expect(chunks).toEqual([]);
  });

  it('visitor_chunks returns chunks of visible facts only, and only at their current version', async () => {
    const rows = await asRole(
      'app_agent_visitor',
      TENANT_A,
      async (c) =>
        (
          await c.query(`select fact_id from visitor_chunks order by embedding <=> $1 limit 10`, [
            VEC,
          ])
        ).rows,
    );
    expect(rows).toEqual([{ fact_id: factsA.approved }]);
    // A newer fact version makes the old chunk unsearchable until it is re-embedded.
    await owner.query(`update facts set version = 2 where tenant_id = $1 and id = $2`, [
      TENANT_A,
      factsA.approved,
    ]);
    const stale = await asRole(
      'app_agent_visitor',
      TENANT_A,
      async (c) => (await c.query(`select fact_id from visitor_chunks`)).rows,
    );
    expect(stale).toEqual([]);
    await owner.query(`update facts set version = 1 where tenant_id = $1 and id = $2`, [
      TENANT_A,
      factsA.approved,
    ]);
  });

  it('the views return nothing without a tenant context (fail closed)', async () => {
    const rows = await asRole(
      'app_agent_visitor',
      null,
      async (c) =>
        (await c.query(`select id from visitor_facts union all select id from visitor_chunks`))
          .rows,
    );
    expect(rows).toEqual([]);
  });

  it('the dashboard role reads and writes only its own tenant facts', async () => {
    const rows = await asRole(
      'app_dashboard',
      TENANT_B,
      async (c) => (await c.query(`select id from facts where tenant_id = $1`, [TENANT_A])).rows,
    );
    expect(rows).toEqual([]);
    await expect(
      asRole('app_dashboard', TENANT_B, (c) =>
        c.query(
          `insert into facts (tenant_id, type, status, value) values ($1, 'faq', 'approved', '{}')`,
          [TENANT_A],
        ),
      ),
    ).rejects.toThrow(/row-level security/);
    const updated = await asRole('app_dashboard', TENANT_B, async (c) => {
      const r = await c.query(`update facts set status = 'disabled' where tenant_id = $1`, [
        TENANT_A,
      ]);
      return r.rowCount;
    });
    expect(updated).toBe(0);
  });

  it('fact versions are append-only for the dashboard role', async () => {
    await expect(
      asRole('app_dashboard', TENANT_A, (c) =>
        c.query(`update fact_versions set status = 'approved'`),
      ),
    ).rejects.toThrow(/permission denied/);
  });

  it('visitor_tenant_state returns the current tenant only, and nothing without context', async () => {
    const a = await asRole(
      'app_agent_visitor',
      TENANT_A,
      async (c) => (await c.query(`select * from visitor_tenant_state()`)).rows,
    );
    expect(a).toEqual([
      {
        ai_paused: false,
        business_name: 'Kaki Bakery',
        gst_registered: true,
        route_complexity_threshold: 0.6,
        route_min_confidence: 0.5,
        cost_governor_step: 0,
        hours: BAKERY_HOURS,
        open_on_public_holidays: false,
        // FEAT-024: no saved assistant settings, so the defaults.
        bot_name: null,
        tone: 'friendly',
        emoji: false,
        greeting_en: null,
        greeting_zh: null,
        disclosure_note_en: null,
        disclosure_note_zh: null,
        after_hours_en: null,
        after_hours_zh: null,
        fallback_en: null,
        fallback_zh: null,
        holidays: {},
        // FEAT-070: the send gate closes for a suspended tenant (D8).
        suspended: false,
        // FEAT-010: and for one scheduled for deletion (AUTH-07).
        deleting: false,
      },
    ]);
    const none = await asRole(
      'app_agent_visitor',
      null,
      async (c) => (await c.query(`select * from visitor_tenant_state()`)).rows,
    );
    expect(none).toEqual([]);
  });
});

// ---- FEAT-023: opening hours and message notices (FEAT-023 §4; AC-10) ---------------

describe('opening hours and message notices (FEAT-023)', () => {
  const HOURS = { mon: [{ open: '08:00', close: '19:00' }], sun: [] };

  it("visitor_tenant_state returns the current tenant's hours only", async () => {
    await owner.query(
      `update business_profiles set hours = $2, open_on_public_holidays = true where tenant_id = $1`,
      [TENANT_B, HOURS],
    );
    try {
      const b = await asRole(
        'app_agent_visitor',
        TENANT_B,
        async (c) =>
          (await c.query(`select hours, open_on_public_holidays from visitor_tenant_state()`)).rows,
      );
      expect(b).toEqual([{ hours: HOURS, open_on_public_holidays: true }]);
      const a = await asRole(
        'app_agent_visitor',
        TENANT_A,
        async (c) =>
          (await c.query(`select hours, open_on_public_holidays from visitor_tenant_state()`)).rows,
      );
      expect(a[0].hours).not.toEqual(HOURS);
    } finally {
      await owner.query(
        `update business_profiles set hours = null, open_on_public_holidays = false where tenant_id = $1`,
        [TENANT_B],
      );
    }
  });

  it('the visitor role still cannot read business_profiles directly', async () => {
    await expect(
      asRole('app_agent_visitor', TENANT_A, (c) => c.query(`select hours from business_profiles`)),
    ).rejects.toThrow(/permission denied/);
  });

  it('rejects hours that are not an object', async () => {
    await expect(
      owner.query(`update business_profiles set hours = '[]' where tenant_id = $1`, [TENANT_A]),
    ).rejects.toThrow(/business_profiles_hours_ck/);
  });

  it('a notice needs a known kind, and a kind needs a notice', async () => {
    const insert = (notice: string | null, kind: string | null) =>
      asRole('app_agent_visitor', TENANT_A, async (c) => {
        const conv = (await c.query(`select id from conversations limit 1`)).rows[0].id;
        return c.query(
          `insert into messages (tenant_id, conversation_id, author, body, notice, notice_kind)
           values ($1, $2, 'agent', 'hi', $3, $4)`,
          [TENANT_A, conv, notice, kind],
        );
      });
    await expect(insert('We are closed', null)).rejects.toThrow(/messages_notice_ck/);
    await expect(insert(null, 'after_hours')).rejects.toThrow(/messages_notice_ck/);
    await expect(insert('We are closed', 'not_a_kind')).rejects.toThrow(/messages_notice_ck/);
    await expect(insert('We are closed', 'after_hours')).resolves.toBeTruthy();
  });

  it("tenant B cannot see tenant A's notices", async () => {
    const convA = (
      await owner.query(`select id from conversations where tenant_id = $1 limit 1`, [TENANT_A])
    ).rows[0].id;
    await owner.query(
      `insert into messages (tenant_id, conversation_id, author, body, notice, notice_kind)
       values ($1, $2, 'agent', 'hi', 'closed notice of A', 'after_hours')`,
      [TENANT_A, convA],
    );
    for (const role of ['app_agent_visitor', 'app_dashboard'] as const) {
      const seen = await asRole(
        role,
        TENANT_B,
        async (c) => (await c.query(`select notice from messages where notice is not null`)).rows,
      );
      expect(seen).toEqual([]);
    }
  });
});

// ---- FEAT-025: flagged conversations and the chat-ended notice (FEAT-025 §4; AC-10) ----

describe('flagged conversations and chat-ended notices (FEAT-025)', () => {
  const convOf = async (tenant: string) =>
    (await owner.query(`select id from conversations where tenant_id = $1 limit 1`, [tenant]))
      .rows[0].id as string;

  it('the visitor role flags and counts abuse on its own tenant only', async () => {
    const convA = await convOf(TENANT_A);
    const updated = await asRole('app_agent_visitor', TENANT_A, async (c) => {
      const r = await c.query(
        `update conversations
         set flagged_at = now(), flag_reasons = array['abuse'],
             abuse_turns = array[gen_random_uuid()], status = 'closed',
             closed_at = now(), close_reason = 'abuse'
         where id = $1 returning flag_reasons, cardinality(abuse_turns) as n`,
        [convA],
      );
      return r.rows;
    });
    expect(updated).toEqual([{ flag_reasons: ['abuse'], n: 1 }]);
    const fromB = await asRole('app_agent_visitor', TENANT_B, async (c) => {
      const r = await c.query(
        `update conversations set flagged_at = now(), flag_reasons = array['crisis'] where id = $1`,
        [convA],
      );
      return r.rowCount;
    });
    expect(fromB).toBe(0);
  });

  it('the visitor role still cannot change visitor_id or channel', async () => {
    const convA = await convOf(TENANT_A);
    await expect(
      asRole('app_agent_visitor', TENANT_A, (c) =>
        c.query(`update conversations set visitor_id = gen_random_uuid() where id = $1`, [convA]),
      ),
    ).rejects.toThrow(/permission denied/);
    await expect(
      asRole('app_agent_visitor', TENANT_A, (c) =>
        c.query(`update conversations set channel = 'widget' where id = $1`, [convA]),
      ),
    ).rejects.toThrow(/permission denied/);
  });

  it('a flag needs a known reason and a time, and a time needs a reason', async () => {
    const convA = await convOf(TENANT_A);
    const set = (at: string | null, reasons: string[]) =>
      owner.query(
        `update conversations set flagged_at = $2::timestamptz, flag_reasons = $3::text[] where id = $1`,
        [convA, at, reasons],
      );
    const at = new Date().toISOString();
    try {
      await expect(set(at, ['spam'])).rejects.toThrow(/conversations_flag_ck/);
      await expect(set(null, ['abuse'])).rejects.toThrow(/conversations_flag_ck/);
      await expect(set(at, [])).rejects.toThrow(/conversations_flag_ck/);
      await expect(set(at, ['crisis', 'abuse'])).resolves.toBeTruthy();
    } finally {
      await set(null, []);
    }
  });

  it('the notice check accepts chat_ended and still rejects unknown kinds', async () => {
    const insert = (kind: string) =>
      asRole('app_agent_visitor', TENANT_A, async (c) => {
        const conv = (await c.query(`select id from conversations limit 1`)).rows[0].id;
        return c.query(
          `insert into messages (tenant_id, conversation_id, author, body, notice, notice_kind)
           values ($1, $2, 'agent', 'bye', 'This chat has ended.', $3)`,
          [TENANT_A, conv, kind],
        );
      });
    await expect(insert('chat_ended')).resolves.toBeTruthy();
    await expect(insert('banned')).rejects.toThrow(/messages_notice_ck/);
  });

  it("tenant B cannot see tenant A's flags", async () => {
    const convA = await convOf(TENANT_A);
    await owner.query(
      `update conversations set flagged_at = now(), flag_reasons = array['crisis'] where id = $1`,
      [convA],
    );
    try {
      for (const role of ['app_agent_visitor', 'app_dashboard'] as const) {
        const seen = await asRole(
          role,
          TENANT_B,
          async (c) =>
            (await c.query(`select id from conversations where flagged_at is not null`)).rows,
        );
        expect(seen).toEqual([]);
      }
    } finally {
      await owner.query(
        `update conversations set flagged_at = null, flag_reasons = '{}' where id = $1`,
        [convA],
      );
    }
  });
});

// ---- FEAT-024: assistant settings (FEAT-024 §4; AC-2, AC-10) ---------------------------

describe('assistant settings (FEAT-024)', () => {
  const PERSONA = `select bot_name, tone, emoji, greeting_en, disclosure_note_zh, fallback_en
                   from visitor_tenant_state()`;

  it('visitor_tenant_state returns defaults without a row', async () => {
    const rows = await asRole(
      'app_agent_visitor',
      TENANT_A,
      async (c) => (await c.query(PERSONA)).rows,
    );
    expect(rows).toEqual([
      {
        bot_name: null,
        tone: 'friendly',
        emoji: false,
        greeting_en: null,
        disclosure_note_zh: null,
        fallback_en: null,
      },
    ]);
  });

  it("the dashboard writes its own tenant's row; the function returns that tenant's only", async () => {
    await asRole('app_dashboard', TENANT_B, async (c) => {
      await c.query(
        `insert into assistant_settings (tenant_id, bot_name, tone, emoji, fallback_en)
         values ($1, 'Mei', 'professional', true, 'We will reply soon.')`,
        [TENANT_B],
      );
      await c.query(`update assistant_settings set disclosure_note_zh = '我们会阅读每条消息。'`);
      expect((await c.query(`select bot_name from assistant_settings`)).rows).toEqual([
        { bot_name: 'Mei' },
      ]);
    });
    await owner.query(
      `insert into assistant_settings (tenant_id, bot_name, emoji) values ($1, 'Kaki', true)`,
      [TENANT_B],
    );
    try {
      const b = await asRole(
        'app_agent_visitor',
        TENANT_B,
        async (c) => (await c.query(PERSONA)).rows,
      );
      expect(b[0]).toMatchObject({ bot_name: 'Kaki', emoji: true, tone: 'friendly' });
      const a = await asRole(
        'app_agent_visitor',
        TENANT_A,
        async (c) => (await c.query(PERSONA)).rows,
      );
      expect(a[0].bot_name).toBeNull();
    } finally {
      await owner.query(`delete from assistant_settings where tenant_id = $1`, [TENANT_B]);
    }
  });

  it("tenant B can't read or write tenant A's row", async () => {
    await owner.query(
      `insert into assistant_settings (tenant_id, bot_name) values ($1, 'Ah Boy')`,
      [TENANT_A],
    );
    try {
      await asRole('app_dashboard', TENANT_B, async (c) => {
        expect((await c.query(`select * from assistant_settings`)).rows).toEqual([]);
        const upd = await c.query(`update assistant_settings set bot_name = 'Hacked'`);
        expect(upd.rowCount).toBe(0);
        await expect(
          c.query(`insert into assistant_settings (tenant_id) values ($1)`, [TENANT_A]),
        ).rejects.toThrow(/row-level security/);
      });
    } finally {
      await owner.query(`delete from assistant_settings where tenant_id = $1`, [TENANT_A]);
    }
  });

  it('the visitor role cannot read assistant_settings directly', async () => {
    await expect(
      asRole('app_agent_visitor', TENANT_A, (c) => c.query(`select * from assistant_settings`)),
    ).rejects.toThrow(/permission denied/);
  });

  it('the checks reject digits in the name, blank texts, long texts and unknown tones', async () => {
    const ins = (cols: string, vals: unknown[]) =>
      owner.query(
        `insert into assistant_settings (tenant_id, ${cols}) values ($1, ${vals.map((_, i) => `$${i + 2}`).join(', ')})`,
        [TENANT_A, ...vals],
      );
    await expect(ins('bot_name', ['Kaki 2'])).rejects.toThrow(/assistant_settings_bot_name_ck/);
    await expect(ins('bot_name', [' Kaki'])).rejects.toThrow(/assistant_settings_bot_name_ck/);
    await expect(ins('bot_name', ['x'.repeat(31)])).rejects.toThrow(
      /assistant_settings_bot_name_ck/,
    );
    await expect(ins('greeting_en', ['  '])).rejects.toThrow(/assistant_settings_texts_ck/);
    await expect(ins('fallback_zh', ['好'.repeat(301)])).rejects.toThrow(
      /assistant_settings_texts_ck/,
    );
    await expect(ins('tone', ['sassy'])).rejects.toThrow(/assistant_settings_tone_ck/);
  });
});

// ---- FEAT-011: deletion, the new fact types and validity (FEAT-011 §4; AC-3, AC-5, AC-7) --

/** Inserts a fact with its version and chunk as the owner; returns its id. */
async function seedFact(
  tenantId: string,
  f: {
    type: string;
    value: object;
    gst?: string | null;
    validFrom?: string | null;
    validUntil?: string | null;
  },
) {
  const { rows } = await owner.query(
    `insert into facts (tenant_id, type, status, value, gst_treatment, valid_from, valid_until)
     values ($1, $2, 'approved', $3, $4, $5, $6) returning id`,
    [tenantId, f.type, f.value, f.gst ?? null, f.validFrom ?? null, f.validUntil ?? null],
  );
  const id = rows[0].id as string;
  await owner.query(
    `insert into fact_versions (tenant_id, fact_id, version, status, value, gst_treatment, valid_from, valid_until)
     select tenant_id, id, version, status, value, gst_treatment, valid_from, valid_until from facts where tenant_id = $1 and id = $2`,
    [tenantId, id],
  );
  await owner.query(
    `insert into kb_chunks (tenant_id, fact_id, fact_version, content, embedding) values ($1, $2, 1, 'x', $3)`,
    [tenantId, id, VEC],
  );
  return id;
}

const visibleIds = async (tenantId: string) =>
  asRole('app_agent_visitor', tenantId, async (c) =>
    (await c.query(`select id from visitor_facts`)).rows.map((r) => r.id as string),
  );

describe('fact deletion, policy and promotion facts, validity (FEAT-011)', () => {
  const promo = { title: 'Bundle', details: 'Two boxes', priceCents: 2000, currency: 'SGD' };
  const hour = 3600_000;
  const at = (ms: number) => new Date(Date.now() + ms).toISOString();

  it('the dashboard role deletes its own fact, chunk and versions, and nothing of another tenant', async () => {
    const id = await seedFact(TENANT_A, {
      type: 'policy',
      value: { kind: 'refund', title: 'Refunds', details: 'Within a week' },
    });
    const crossTenant = await asRole('app_dashboard', TENANT_B, async (c) => {
      const counts = [];
      for (const t of ['kb_chunks', 'fact_versions', 'facts']) {
        const col = t === 'facts' ? 'id' : 'fact_id';
        counts.push((await c.query(`delete from ${t} where ${col} = $1`, [id])).rowCount);
      }
      return counts;
    });
    expect(crossTenant).toEqual([0, 0, 0]);
    const own = await asRole('app_dashboard', TENANT_A, async (c) => {
      const counts = [];
      for (const t of ['kb_chunks', 'fact_versions', 'facts']) {
        const col = t === 'facts' ? 'id' : 'fact_id';
        counts.push((await c.query(`delete from ${t} where ${col} = $1`, [id])).rowCount);
      }
      return counts;
    });
    expect(own).toEqual([1, 1, 1]);
  });

  it.each(['facts', 'fact_versions', 'kb_chunks'])(
    'the visitor role cannot delete from %s',
    async (table) => {
      await expect(
        asRole('app_agent_visitor', TENANT_A, (c) => c.query(`delete from ${table}`)),
      ).rejects.toThrow(/permission denied/);
    },
  );

  it('visitor_facts applies promotion validity and exposes the validity columns', async () => {
    const running = await seedFact(TENANT_A, {
      type: 'promotion',
      value: promo,
      gst: 'inclusive',
      validFrom: at(-hour),
      validUntil: at(hour),
    });
    const notStarted = await seedFact(TENANT_A, {
      type: 'promotion',
      value: promo,
      gst: 'inclusive',
      validFrom: at(hour),
      validUntil: at(2 * hour),
    });
    const ended = await seedFact(TENANT_A, {
      type: 'promotion',
      value: promo,
      gst: 'inclusive',
      validUntil: at(-hour),
    });
    const ids = await visibleIds(TENANT_A);
    expect(ids).toContain(running);
    expect(ids).not.toContain(notStarted);
    expect(ids).not.toContain(ended);
    const [row] = await asRole(
      'app_agent_visitor',
      TENANT_A,
      async (c) =>
        (
          await c.query(`select valid_from, valid_until from visitor_facts where id = $1`, [
            running,
          ])
        ).rows,
    );
    expect(row.valid_until).toBeInstanceOf(Date);
  });

  it('a GST-unknown promotion price is hidden at a registered tenant only; policies and FAQs have no GST', async () => {
    const a = await seedFact(TENANT_A, {
      type: 'promotion',
      value: promo,
      gst: 'unknown',
      validUntil: at(hour),
    });
    const b = await seedFact(TENANT_B, {
      type: 'promotion',
      value: promo,
      gst: 'unknown',
      validUntil: at(hour),
    });
    const policy = await seedFact(TENANT_A, {
      type: 'policy',
      value: { kind: 'delivery', title: 'Delivery', details: 'Islandwide' },
    });
    expect(await visibleIds(TENANT_A)).not.toContain(a);
    expect(await visibleIds(TENANT_A)).toContain(policy);
    expect(await visibleIds(TENANT_B)).toContain(b);
  });

  it.each([
    [
      'a policy with a GST treatment',
      'policy',
      { kind: 'other', title: 't', details: 'd' },
      'inclusive',
      null,
      null,
    ],
    ['a promotion without an end', 'promotion', promo, 'inclusive', null, null],
    ['a priced promotion without GST', 'promotion', promo, null, null, '2030-01-01T00:00:00Z'],
    [
      'an unpriced promotion with GST',
      'promotion',
      { title: 't', details: 'd' },
      'inclusive',
      null,
      '2030-01-01T00:00:00Z',
    ],
    [
      'a start after the end',
      'promotion',
      promo,
      'inclusive',
      '2030-02-01T00:00:00Z',
      '2030-01-01T00:00:00Z',
    ],
    ['an unknown type', 'service', { name: 'x' }, null, null, null],
  ])('the schema rejects %s', async (_name, type, value, gst, validFrom, validUntil) => {
    await expect(
      owner.query(
        `insert into facts (tenant_id, type, status, value, gst_treatment, valid_from, valid_until)
         values ($1, $2, 'approved', $3, $4, $5, $6)`,
        [TENANT_A, type, value, gst, validFrom, validUntil],
      ),
    ).rejects.toThrow(/check constraint/);
  });
});

// ---- FEAT-002: the audit chain tables and functions (ADR-014; AC-3, AC-9) -------------

const hex = (c: string) => c.repeat(64);

/** Appends one linked entry through the head lock, as `audit.append` does (any valid hash). */
async function appendRaw(c: pg.Client, tenantId: string, hash: string) {
  const head = (await c.query(`select seq, hash, ts from audit_head_lock()`)).rows[0];
  await c.query(
    `insert into audit_entries (tenant_id, seq, ts, actor_type, event_type, subject_refs, prev_hash, hash)
     values ($1, $2, $3, 'system', 'test.entry', '{test:1}', $4, $5)`,
    [tenantId, Number(head.seq) + 1, head.ts, head.hash, hash],
  );
}

/** Commits entries for a tenant as the dashboard role. */
async function commitEntries(tenantId: string, hashes: string[]) {
  const c = new pg.Client({ connectionString: tdb.urlFor('app_dashboard') });
  await c.connect();
  try {
    await c.query('begin');
    await c.query(`select set_config('app.tenant_id', $1, true)`, [tenantId]);
    for (const h of hashes) await appendRaw(c, tenantId, h);
    await c.query(
      `insert into audit_pii (tenant_id, id, salt, data) values ($1, gen_random_uuid(), '\\x00', '{}')`,
      [tenantId],
    );
    await c.query('commit');
  } finally {
    await c.end();
  }
}

describe('audit chain', () => {
  beforeAll(async () => {
    await commitEntries(TENANT_A, [hex('a'), hex('b')]);
    await commitEntries(TENANT_B, [hex('c')]);
  });

  it('appends extend the head by one and link to it', async () => {
    const { rows } = await owner.query(
      `select tenant_id, seq::int, prev_hash, hash from audit_entries order by tenant_id, seq`,
    );
    const a = rows.filter((r) => r.tenant_id === TENANT_A);
    expect(a.map((r) => [r.seq, r.prev_hash, r.hash])).toEqual([
      [1, hex('0'), hex('a')],
      [2, hex('a'), hex('b')],
    ]);
    const heads = (await owner.query(`select tenant_id, seq::int, hash from audit_heads`)).rows;
    expect(heads).toEqual(
      expect.arrayContaining([
        { tenant_id: TENANT_A, seq: 2, hash: hex('b') },
        { tenant_id: TENANT_B, seq: 1, hash: hex('c') },
      ]),
    );
  });

  it.each([
    ['a wrong seq', 5, hex('b')],
    ['a wrong prev_hash', 3, hex('f')],
  ])('rejects a hand-written insert with %s', async (_name, seq, prev) => {
    await expect(
      asRole('app_dashboard', TENANT_A, (c) =>
        c.query(
          `insert into audit_entries (tenant_id, seq, ts, actor_type, event_type, subject_refs, prev_hash, hash)
           values ($1, $2, now(), 'system', 'forged', '{x:1}', $3, $4)`,
          [TENANT_A, seq, prev, hex('e')],
        ),
      ),
    ).rejects.toThrow(/does not extend the chain/);
  });

  it('rejects an insert with no chain head, even as the owner', async () => {
    const t = '00000000-0000-4000-8000-0000000000ff';
    await expect(
      owner.query(
        `insert into audit_entries (tenant_id, seq, ts, actor_type, event_type, subject_refs, prev_hash, hash)
         values ($1, 1, now(), 'system', 'forged', '{x:1}', $2, $3)`,
        [t, hex('0'), hex('e')],
      ),
    ).rejects.toThrow(/no chain head/);
  });

  it.each([
    ['update', `update audit_entries set event_type = 'x'`],
    ['delete', `delete from audit_entries`],
    ['truncate', `truncate audit_entries`],
  ])('the owner cannot %s entries', async (_op, q) => {
    await expect(owner.query(q)).rejects.toThrow(/append-only|permission denied/);
  });

  it.each(['app_dashboard', 'app_agent_visitor'] as const)(
    '%s cannot update, delete or truncate entries',
    async (role) => {
      for (const q of [
        `update audit_entries set event_type = 'x'`,
        `delete from audit_entries`,
        `truncate audit_entries`,
      ])
        await expect(asRole(role, TENANT_A, (c) => c.query(q))).rejects.toThrow(
          /permission denied/,
        );
    },
  );

  it("tenant B's context cannot read tenant A's entries or PII rows; no context reads nothing", async () => {
    const rows = await asRole(
      'app_dashboard',
      TENANT_B,
      async (c) =>
        (await c.query(`select tenant_id from audit_entries where tenant_id = $1`, [TENANT_A]))
          .rows,
    );
    expect(rows).toEqual([]);
    const pii = await asRole(
      'app_dashboard',
      TENANT_B,
      async (c) =>
        (await c.query(`select tenant_id from audit_pii where tenant_id = $1`, [TENANT_A])).rows,
    );
    expect(pii).toEqual([]);
    const own = await asRole(
      'app_dashboard',
      TENANT_B,
      async (c) => (await c.query(`select tenant_id from audit_entries`)).rows,
    );
    expect(own).toEqual([{ tenant_id: TENANT_B }]);
    const none = await asRole(
      'app_dashboard',
      null,
      async (c) => (await c.query(`select seq from audit_entries`)).rows,
    );
    expect(none).toEqual([]);
  });

  it("tenant B's context cannot append to tenant A's chain", async () => {
    await expect(
      asRole('app_dashboard', TENANT_B, (c) =>
        c.query(
          `insert into audit_entries (tenant_id, seq, ts, actor_type, event_type, subject_refs, prev_hash, hash)
           values ($1, 3, now(), 'system', 'forged', '{x:1}', $2, $3)`,
          [TENANT_A, hex('b'), hex('e')],
        ),
      ),
    ).rejects.toThrow(/no chain head|row-level security/);
  });

  it('the head lock fails closed without a tenant context', async () => {
    await expect(
      asRole('app_agent_visitor', null, (c) => c.query(`select * from audit_head_lock()`)),
    ).rejects.toThrow(/no tenant context/);
  });

  it('the visitor role appends but cannot read entries or PII rows', async () => {
    await asRole('app_agent_visitor', TENANT_A, (c) => appendRaw(c, TENANT_A, hex('d')));
    for (const q of [`select * from audit_entries`, `select * from audit_pii`])
      await expect(asRole('app_agent_visitor', TENANT_A, (c) => c.query(q))).rejects.toThrow(
        /permission denied/,
      );
  });

  it.each(['app_dashboard', 'app_agent_visitor', 'app_outbox'] as const)(
    '%s has no direct access to audit_heads',
    async (role) => {
      await expect(
        asRole(role, TENANT_A, (c) => c.query(`select * from audit_heads`)),
      ).rejects.toThrow(/permission denied/);
      // FEAT-002 acceptance: "read or write" covers insert and delete too (AC-3).
      for (const q of [
        `update audit_heads set seq = 0`,
        `insert into audit_heads (tenant_id, seq, hash) values ('${TENANT_A}', 0, repeat('0', 64))`,
        `delete from audit_heads`,
      ])
        await expect(asRole(role, TENANT_A, (c) => c.query(q))).rejects.toThrow(
          /permission denied/,
        );
    },
  );

  it('the outbox role sees moved heads across tenants and records anchors, nothing else', async () => {
    const heads = await asRole(
      'app_outbox',
      null,
      async (c) => (await c.query(`select tenant_id, seq::int from audit_heads_to_anchor()`)).rows,
    );
    expect(heads).toEqual(
      expect.arrayContaining([
        { tenant_id: TENANT_A, seq: 2 },
        { tenant_id: TENANT_B, seq: 1 },
      ]),
    );
    const c = new pg.Client({ connectionString: tdb.urlFor('app_outbox') });
    await c.connect();
    await c.query(`select audit_mark_anchored($1, 2)`, [TENANT_A]);
    const after = (await c.query(`select tenant_id from audit_heads_to_anchor()`)).rows;
    await c.end();
    expect(after).toEqual([{ tenant_id: TENANT_B }]);
    for (const q of [`select * from audit_entries`, `select * from audit_pii`])
      await expect(asRole('app_outbox', null, (cc) => cc.query(q))).rejects.toThrow(
        /permission denied/,
      );
    await expect(
      asRole('app_dashboard', TENANT_A, (cc) => cc.query(`select * from audit_heads_to_anchor()`)),
    ).rejects.toThrow(/permission denied/);
  });
});

// ---- FEAT-005: identity tables and the identity zone (ADR-005, ADR-020; AC-14) --------

describe('identity zone', () => {
  it('the person tables are RLS-forced with a policy for the identity zone only', async () => {
    const { rows } = await owner.query<{ table: string; forced: boolean; roles: string[] }>(`
      select c.relname as table, c.relforcerowsecurity as forced,
             (select array_agg(distinct r::text) from pg_policies p, unnest(p.roles) r
               where p.schemaname = 'public' and p.tablename = c.relname) as roles
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relname in ('users', 'sessions', 'magic_links')
      order by 1`);
    expect(rows).toEqual([
      { table: 'magic_links', forced: true, roles: ['app_identity'] },
      // FEAT-010: the purge nulls a deleted workspace on members' sessions (D15).
      { table: 'sessions', forced: true, roles: ['app_identity', 'kaki_tenant_purge'] },
      // FEAT-062: export_team() reads this tenant's members' names and emails through the
      // NOLOGIN owner of that function; no other login role reads users directly.
      // FEAT-070: ops_tenant() shows the Owners' names and emails to operators (D6).
      // FEAT-072: incident_notice_recipients() reads the Owner and Admin emails for a notice at
      // send time (outbox zone); only the count is stored. FEAT-073: legal_notice_recipients()
      // does the same for legal notices.
      {
        table: 'users',
        forced: true,
        roles: [
          'app_identity',
          'kaki_export_team',
          'kaki_incidents',
          'kaki_legal',
          'kaki_ops_read',
        ],
      },
    ]);
  });

  it.each(['app_dashboard', 'app_agent_visitor', 'app_outbox'] as const)(
    '%s cannot read users, sessions or magic links',
    async (role) => {
      for (const table of ['users', 'sessions', 'magic_links']) {
        await expect(
          asRole(role, TENANT_A, (c) => c.query(`select * from ${table}`)),
          `${role} on ${table}`,
        ).rejects.toThrow(/permission denied/);
      }
    },
  );

  it.each([
    'conversations',
    'messages',
    'facts',
    'kb_chunks',
    'audit_entries',
    'audit_pii',
    'outbox',
  ])('the identity zone cannot read %s', async (table) => {
    await expect(
      asRole('app_identity', TENANT_A, (c) => c.query(`select * from ${table}`)),
    ).rejects.toThrow(/permission denied/);
  });

  it("reads a user's memberships across tenants, but writes only in the current tenant", async () => {
    const bakeryOwner = (
      await owner.query(`select id from users where email = 'owner@kaki-bakery.test'`)
    ).rows[0].id;
    const rows = await asRole(
      'app_identity',
      null,
      async (c) =>
        (await c.query(`select tenant_id, role from memberships where user_id = $1`, [bakeryOwner]))
          .rows,
    );
    expect(rows).toEqual([{ tenant_id: TENANT_A, role: 'owner' }]);
    await expect(
      asRole('app_identity', TENANT_B, (c) =>
        c.query(`insert into memberships (tenant_id, user_id, role) values ($1, $2, 'admin')`, [
          TENANT_A,
          bakeryOwner,
        ]),
      ),
    ).rejects.toThrow(/row-level security/);
  });

  it('the identity zone sees only the current tenant row and cannot create another tenant', async () => {
    const rows = await asRole(
      'app_identity',
      TENANT_B,
      async (c) => (await c.query(`select id from tenants`)).rows,
    );
    expect(rows).toEqual([{ id: TENANT_B }]);
    await expect(
      asRole('app_identity', TENANT_B, (c) =>
        c.query(
          `insert into tenants (id, slug, name, widget_key) values (gen_random_uuid(), 'x', 'X', 'wk_x')`,
        ),
      ),
    ).rejects.toThrow(/row-level security/);
  });

  it('memberships and terms acceptances are isolated for the dashboard zone', async () => {
    const m = await asRole(
      'app_dashboard',
      TENANT_B,
      async (c) => (await c.query(`select tenant_id from memberships`)).rows,
    );
    expect(m).toEqual([{ tenant_id: TENANT_B }]);
    const t = await asRole(
      'app_dashboard',
      TENANT_B,
      async (c) =>
        (await c.query(`select tenant_id from terms_acceptances where tenant_id = $1`, [TENANT_A]))
          .rows,
    );
    expect(t).toEqual([]);
  });

  it('terms acceptances are insert-only', async () => {
    for (const role of ['app_dashboard', 'app_identity'] as const) {
      await expect(
        asRole(role, TENANT_A, (c) => c.query(`update terms_acceptances set version = 'x'`)),
      ).rejects.toThrow(/permission denied/);
      await expect(
        asRole(role, TENANT_A, (c) => c.query(`delete from terms_acceptances`)),
      ).rejects.toThrow(/permission denied/);
    }
  });
});

// ---- FEAT-004: the usage ledger and the cost governor (ADR-021, ADR-007; AC-4, AC-6) ---

describe('usage ledger', () => {
  const insertEvent = (c: pg.Client, tenantId: string) =>
    c.query(
      `insert into usage_events (tenant_id, purpose, model, provider, provider_model_id, cost_usd)
       values ($1, 'reply', 'reply.simple', 'fake', 'fake-haiku', 0.001)`,
      [tenantId],
    );

  beforeAll(async () => {
    for (const t of [TENANT_A, TENANT_B]) await insertEvent(owner, t);
  });

  it('the visitor and dashboard zones insert in their own tenant only, and read nothing', async () => {
    for (const role of ['app_agent_visitor', 'app_dashboard'] as const) {
      await asRole(role, TENANT_B, (c) => insertEvent(c, TENANT_B));
      await expect(asRole(role, TENANT_B, (c) => insertEvent(c, TENANT_A))).rejects.toThrow(
        /row-level security/,
      );
      await expect(
        asRole(role, TENANT_B, (c) => c.query(`select * from usage_events`)),
      ).rejects.toThrow(/permission denied/);
    }
  });

  it('no zone can update or delete a ledger row', async () => {
    for (const role of ['app_agent_visitor', 'app_dashboard', 'app_outbox'] as const) {
      await expect(
        asRole(role, TENANT_A, (c) => c.query(`update usage_events set cost_usd = 0`)),
      ).rejects.toThrow(/permission denied/);
      await expect(
        asRole(role, TENANT_A, (c) => c.query(`delete from usage_events`)),
      ).rejects.toThrow(/permission denied/);
    }
  });

  it('only the outbox zone may run the governor, and it reads nothing else', async () => {
    const rows = await asRole(
      'app_outbox',
      null,
      async (c) => (await c.query(`select * from cost_governor_evaluate(0, 0, 1)`)).rows,
    );
    expect(rows).toEqual([]);
    await expect(
      asRole('app_outbox', null, (c) => c.query(`select * from usage_events`)),
    ).rejects.toThrow(/permission denied/);
    for (const role of ['app_agent_visitor', 'app_dashboard', 'app_identity'] as const)
      await expect(
        asRole(role, TENANT_A, (c) => c.query(`select * from cost_governor_evaluate(0, 0, 1)`)),
      ).rejects.toThrow(/permission denied/);
  });
});

// ---- FEAT-009: business profile and holiday exceptions (FEAT-009 §4; AC-2, AC-9) ------

describe('business profile and holidays (FEAT-009)', () => {
  /** A Singapore day `offset` days from today, `YYYY-MM-DD`. */
  const sgDay = (offset: number) =>
    new Date(Date.now() + 8 * 3600_000 + offset * 86_400_000).toISOString().slice(0, 10);
  const HOLIDAYS = `select holidays from visitor_tenant_state()`;

  it("the dashboard edits its own tenant's profile, name and holidays only", async () => {
    const { rows: before } = await owner.query(`select name from tenants where id = $1`, [
      TENANT_B,
    ]);
    try {
      await asRole('app_dashboard', TENANT_B, async (c) => {
        await c.query(
          `update business_profiles set uen = '201912345K', industry = 'fnb', contact_phone = '+6591234567',
                  languages = '{en,zh}', version = version + 1`,
        );
        await c.query(`update tenants set name = 'Renamed'`);
        await c.query(
          `insert into holidays (tenant_id, day, kind, label) values ($1, $2, 'closed', 'Staff day')`,
          [TENANT_B, sgDay(1)],
        );
        expect((await c.query(`select day::text, kind from holidays`)).rows).toEqual([
          { day: sgDay(1), kind: 'closed' },
        ]);
      });
      // Each refused statement in its own transaction (a failed one aborts the rest).
      for (const stmt of [
        `update tenants set widget_key = 'x'`,
        `update business_profiles set tenant_id = tenant_id`,
      ])
        await expect(asRole('app_dashboard', TENANT_B, (c) => c.query(stmt))).rejects.toThrow(
          /permission denied/,
        );
      await owner.query(`insert into holidays (tenant_id, day, kind) values ($1, $2, 'closed')`, [
        TENANT_B,
        sgDay(1),
      ]);
      const b = await asRole(
        'app_agent_visitor',
        TENANT_B,
        async (c) => (await c.query(HOLIDAYS)).rows,
      );
      expect(b).toEqual([{ holidays: { [sgDay(1)]: 'closed' } }]);
      const a = await asRole(
        'app_agent_visitor',
        TENANT_A,
        async (c) => (await c.query(HOLIDAYS)).rows,
      );
      expect(a).toEqual([{ holidays: {} }]);
    } finally {
      await owner.query(`delete from holidays where tenant_id = $1`, [TENANT_B]);
      await owner.query(`update tenants set name = $2 where id = $1`, [TENANT_B, before[0].name]);
      await owner.query(
        `update business_profiles set uen = null, industry = null, contact_phone = null, languages = '{en}' where tenant_id = $1`,
        [TENANT_B],
      );
    }
  });

  it("tenant B can't read or write tenant A's holidays", async () => {
    await owner.query(`insert into holidays (tenant_id, day, kind) values ($1, $2, 'closed')`, [
      TENANT_A,
      sgDay(2),
    ]);
    try {
      await asRole('app_dashboard', TENANT_B, async (c) => {
        expect((await c.query(`select * from holidays`)).rows).toEqual([]);
        expect((await c.query(`delete from holidays`)).rowCount).toBe(0);
        expect(
          (await c.query(`update tenants set name = 'Hacked' where id = $1`, [TENANT_A])).rowCount,
        ).toBe(0);
        await expect(
          c.query(`insert into holidays (tenant_id, day, kind) values ($1, $2, 'open')`, [
            TENANT_A,
            sgDay(3),
          ]),
        ).rejects.toThrow(/row-level security/);
      });
    } finally {
      await owner.query(`delete from holidays where tenant_id = $1`, [TENANT_A]);
    }
  });

  it('visitor_tenant_state returns exceptions within 15 days only; the visitor role cannot read holidays', async () => {
    await owner.query(
      `insert into holidays (tenant_id, day, kind) values ($1, $2, 'closed'), ($1, $3, 'open'), ($1, $4, 'closed')`,
      [TENANT_A, sgDay(-20), sgDay(-15), sgDay(16)],
    );
    try {
      const rows = await asRole(
        'app_agent_visitor',
        TENANT_A,
        async (c) => (await c.query(HOLIDAYS)).rows,
      );
      expect(rows).toEqual([{ holidays: { [sgDay(-15)]: 'open' } }]);
      await expect(
        asRole('app_agent_visitor', TENANT_A, (c) => c.query(`select * from holidays`)),
      ).rejects.toThrow(/permission denied/);
    } finally {
      await owner.query(`delete from holidays where tenant_id = $1`, [TENANT_A]);
    }
  });

  it('the checks reject bad UENs, phones, emails, industries, languages, kinds and labels', async () => {
    const upd = (set: string, v: unknown) =>
      owner.query(`update business_profiles set ${set} = $2 where tenant_id = $1`, [TENANT_A, v]);
    for (const uen of ['2019123K', '201912345', 'X08LL1234A', 's99ab1234z', '2019-12345K'])
      await expect(upd('uen', uen)).rejects.toThrow(/business_profiles_uen_ck/);
    for (const phone of ['91234567', '+6571234567', '+659123456'])
      await expect(upd('contact_phone', phone)).rejects.toThrow(/business_profiles_phone_ck/);
    await expect(upd('contact_email', 'no-at-sign')).rejects.toThrow(/business_profiles_email_ck/);
    await expect(upd('industry', 'mining')).rejects.toThrow(/business_profiles_industry_ck/);
    await expect(upd('languages', '{}')).rejects.toThrow(/business_profiles_languages_ck/);
    await expect(upd('languages', '{en,fr}')).rejects.toThrow(/business_profiles_languages_ck/);
    for (const [uen, phone] of [
      ['53312345A', '+6561234567'],
      ['201912345K', '+6591234567'],
      ['T08LL1234A', '+6581234567'],
    ]) {
      await upd('uen', uen);
      await upd('contact_phone', phone);
    }
    await owner.query(
      `update business_profiles set uen = null, contact_phone = null where tenant_id = $1`,
      [TENANT_A],
    );
    const ins = (kind: string, label: string | null) =>
      owner.query(`insert into holidays (tenant_id, day, kind, label) values ($1, $2, $3, $4)`, [
        TENANT_A,
        sgDay(5),
        kind,
        label,
      ]);
    await expect(ins('half', null)).rejects.toThrow(/holidays_kind_ck/);
    await expect(ins('closed', '  ')).rejects.toThrow(/holidays_label_ck/);
    await expect(ins('closed', 'x'.repeat(61))).rejects.toThrow(/holidays_label_ck/);
  });
});

describe('knowledge sources, pages and staged facts (FEAT-012)', () => {
  /** A source with one page and one staged fact for `tenant`, as the owner. */
  async function seedSource(tenant: string, domain: string) {
    const src = await owner.query<{ id: string }>(
      `insert into kb_sources (tenant_id, kind, name, url, domain, page_limit, attested_by, attested_at, created_by)
       values ($1, 'website', $3, $2, $3, 100, 'u', now(), 'u') returning id`,
      [tenant, `https://${domain}/`, domain],
    );
    const page = await owner.query<{ id: string }>(
      `insert into kb_source_pages (tenant_id, source_id, attempt, seq, url, status, content)
       values ($1, $2, 1, 0, $3, 'included', 'Fudge cake S$55') returning id`,
      [tenant, src.rows[0]!.id, `https://${domain}/`],
    );
    await owner.query(
      `insert into kb_staged_facts (tenant_id, source_id, attempt, page_id, type, value, gst_treatment,
         quote, quote_start, quote_end, confidence, dedupe_key)
       values ($1, $2, 1, $3, 'product', '{"name":"Fudge cake","priceCents":5500,"currency":"SGD"}',
         'unknown', 'Fudge cake S$55', 0, 15, 0.9, 'product:fudge cake')`,
      [tenant, src.rows[0]!.id, page.rows[0]!.id],
    );
    return src.rows[0]!.id;
  }
  async function cleanup() {
    for (const t of ['kb_staged_facts', 'kb_source_pages'])
      await owner.query(`delete from ${t} where tenant_id in ($1, $2)`, [TENANT_A, TENANT_B]);
    await owner.query(`delete from facts where source_id is not null`);
    await owner.query(`delete from kb_sources where tenant_id in ($1, $2)`, [TENANT_A, TENANT_B]);
  }

  it.each(['app_dashboard', 'app_ingest'] as const)(
    "as %s, tenant B can't read or change tenant A's sources, pages or staged facts",
    async (role) => {
      const a = await seedSource(TENANT_A, 'a.example');
      await seedSource(TENANT_B, 'b.example');
      try {
        await asRole(role, TENANT_B, async (c) => {
          for (const t of ['kb_sources', 'kb_source_pages', 'kb_staged_facts']) {
            const rows = (await c.query(`select tenant_id from ${t}`)).rows;
            expect(rows.length, t).toBe(1);
            expect(
              rows.every((r) => r.tenant_id === TENANT_B),
              t,
            ).toBe(true);
          }
          expect(
            (await c.query(`update kb_sources set status = 'ready' where id = $1`, [a])).rowCount,
          ).toBe(0);
          expect(
            (await c.query(`delete from kb_staged_facts where source_id = $1`, [a])).rowCount,
          ).toBe(0);
          // Each role's own insert: the dashboard adds sources, the worker adds pages.
          const insert =
            role === 'app_dashboard'
              ? c.query(
                  `insert into kb_sources (tenant_id, kind, name, url, domain, page_limit, attested_by, attested_at, created_by)
                   values ($1, 'website', 'c.example', 'https://c.example/', 'c.example', 100, 'u', now(), 'u')`,
                  [TENANT_A],
                )
              : c.query(
                  `insert into kb_source_pages (tenant_id, source_id, attempt, seq, url, status)
                   values ($1, $2, 1, 1, 'https://a.example/x', 'included')`,
                  [TENANT_A, a],
                );
          await expect(insert).rejects.toThrow(/row-level security/);
        });
      } finally {
        await cleanup();
      }
    },
  );

  it('the ingest role writes extracted facts but cannot delete them or read conversations, identity or other tenants', async () => {
    const src = await seedSource(TENANT_B, 'b.example');
    try {
      await asRole('app_ingest', TENANT_B, async (c) => {
        const f = await c.query<{ id: string }>(
          `insert into facts (tenant_id, type, status, value, gst_treatment, source, source_id, confidence, provenance)
           values ($1, 'product', 'needs_review', '{"name":"Fudge cake","priceCents":5500,"currency":"SGD"}',
             'unknown', 'website', $2, 0.9, '{"url":"https://b.example/","quote":"Fudge cake S$55","start":0,"end":15}')
           returning id`,
          [TENANT_B, src],
        );
        expect(f.rows).toHaveLength(1);
        // Provenance is required on an extracted fact.
        await c.query('savepoint s');
        await expect(
          c.query(
            `insert into facts (tenant_id, type, status, value, gst_treatment, source_id)
             values ($1, 'faq', 'needs_review', '{"question":"q","answer":"a"}', null, $2)`,
            [TENANT_B, src],
          ),
        ).rejects.toThrow(/facts_provenance_ck/);
        await c.query('rollback to savepoint s');
      });
      for (const stmt of [
        `delete from facts`,
        // FEAT-014 D8: it may move a fact's status and version (conflicts), nothing else.
        `update facts set value = '{}'`,
        `update facts set gst_treatment = 'inclusive'`,
        `update facts set provenance = null`,
        `update kb_chunks set content = 'x'`,
        `select * from conversations`,
        `select * from messages`,
        `select * from users`,
        `select * from sessions`,
        `select * from memberships`,
        `delete from kb_sources`,
        `insert into kb_sources (tenant_id, kind, name, url, domain, page_limit, attested_by, attested_at, created_by)
           values ('${TENANT_B}', 'website', 'x.example', 'https://x.example/', 'x.example', 100, 'u', now(), 'u')`,
      ])
        await expect(
          asRole('app_ingest', TENANT_B, (c) => c.query(stmt)),
          stmt,
        ).rejects.toThrow(/permission denied/);
    } finally {
      await cleanup();
    }
  });

  it('the ingest role moves facts to conflicted in its own tenant only (FEAT-014 D8)', async () => {
    const insert = (tenant: string) =>
      owner.query<{ id: string }>(
        `insert into facts (tenant_id, type, status, value, gst_treatment)
         values ($1, 'product', 'approved', '{"name":"Pandan chiffon cake","priceCents":2600,"currency":"SGD","unit":"20 cm"}',
           'inclusive') returning id`,
        [tenant],
      );
    const a = (await insert(TENANT_A)).rows[0]!.id;
    const b = (await insert(TENANT_B)).rows[0]!.id;
    await owner.query(
      `insert into kb_chunks (tenant_id, fact_id, fact_version, content, embedding)
       select tenant_id, id, 1, 'c', array_fill(0.1, array[1024])::vector from facts where id in ($1, $2)`,
      [a, b],
    );
    try {
      await asRole('app_ingest', TENANT_B, async (c) => {
        const moved = await c.query(
          `update facts set status = 'conflicted', version = version + 1, updated_by = 'ingest-worker',
             updated_at = now() where id in ($1, $2) returning id`,
          [a, b],
        );
        expect(moved.rows.map((r) => r.id)).toEqual([b]);
        expect(
          (await c.query(`update kb_chunks set fact_version = 2 where fact_id in ($1, $2)`, [a, b]))
            .rowCount,
        ).toBe(1);
      });
    } finally {
      await owner.query(`delete from kb_chunks where fact_id in ($1, $2)`, [a, b]);
      await owner.query(`delete from facts where id in ($1, $2)`, [a, b]);
    }
  });

  it('the visitor role cannot read sources, pages or staged facts; staged and needs_review facts never reach visitor_facts', async () => {
    const src = await seedSource(TENANT_A, 'a.example');
    try {
      await owner.query(
        `insert into facts (tenant_id, type, status, value, gst_treatment, source, source_id, confidence, provenance)
         values ($1, 'product', 'needs_review', '{"name":"Extracted cake","priceCents":4200,"currency":"SGD"}',
           'inclusive', 'website', $2, 0.9, '{"url":"https://a.example/","quote":"q","start":0,"end":1}')`,
        [TENANT_A, src],
      );
      for (const t of ['kb_sources', 'kb_source_pages', 'kb_staged_facts'])
        await expect(
          asRole('app_agent_visitor', TENANT_A, (c) => c.query(`select * from ${t}`)),
        ).rejects.toThrow(/permission denied/);
      const visible = await asRole('app_agent_visitor', TENANT_A, async (c) =>
        (await c.query(`select value->>'name' as name from visitor_facts`)).rows.map((r) => r.name),
      );
      expect(visible).not.toContain('Extracted cake');
    } finally {
      await cleanup();
    }
  });

  it("file sources (FEAT-015): tenant B can't see or change tenant A's, and the kind's checks hold", async () => {
    const file = (tenant: string, key: string) =>
      owner.query<{ id: string }>(
        `insert into kb_sources (tenant_id, kind, name, upload_key, file_size, created_by)
         values ($1, 'file', 'menu.pdf', $2, 1024, 'u') returning id`,
        [tenant, key],
      );
    const a = (await file(TENANT_A, `uploads/${TENANT_A}/1`)).rows[0]!.id;
    await file(TENANT_B, `uploads/${TENANT_B}/1`);
    try {
      for (const role of ['app_dashboard', 'app_ingest'] as const)
        await asRole(role, TENANT_B, async (c) => {
          const rows = (await c.query(`select tenant_id from kb_sources where kind = 'file'`)).rows;
          expect(rows.map((r) => r.tenant_id)).toEqual([TENANT_B]);
          expect(
            (await c.query(`update kb_sources set file_key = 'x' where id = $1`, [a])).rowCount,
          ).toBe(0);
        });
      // A file needs its upload key and size; a website still needs its URL and attestation.
      await expect(
        owner.query(
          `insert into kb_sources (tenant_id, kind, name, created_by) values ($1, 'file', 'x.pdf', 'u')`,
          [TENANT_A],
        ),
      ).rejects.toThrow(/kb_sources_file_ck/);
      await expect(
        owner.query(
          `insert into kb_sources (tenant_id, kind, name, created_by) values ($1, 'website', 'x.sg', 'u')`,
          [TENANT_A],
        ),
      ).rejects.toThrow(/kb_sources_website_ck/);
      await expect(file(TENANT_A, `uploads/${TENANT_A}/1`)).rejects.toThrow(/kb_sources_upload_uq/);
    } finally {
      await cleanup();
    }
  });

  it("spreadsheet sources (FEAT-016): tenant B can't see tenant A's or their rows, and the kind's checks hold", async () => {
    const sheet = (tenant: string, key: string) =>
      owner.query<{ id: string }>(
        `insert into kb_sources (tenant_id, kind, name, upload_key, file_size, file_type, stage, created_by)
         values ($1, 'spreadsheet', 'prices.xlsx', $2, 2048, 'xlsx', 'map', 'u') returning id`,
        [tenant, key],
      );
    const a = (await sheet(TENANT_A, `uploads/${TENANT_A}/s1`)).rows[0]!.id;
    await sheet(TENANT_B, `uploads/${TENANT_B}/s1`);
    await owner.query(
      `insert into kb_source_pages (tenant_id, source_id, attempt, seq, url, status, content, cells)
       values ($1, $2, 1, 0, 'row/2', 'included', 'Cake | 12', '{Cake,12}')`,
      [TENANT_A, a],
    );
    try {
      for (const role of ['app_dashboard', 'app_ingest'] as const)
        await asRole(role, TENANT_B, async (c) => {
          const rows = (
            await c.query(`select tenant_id from kb_sources where kind = 'spreadsheet'`)
          ).rows;
          expect(rows.map((r) => r.tenant_id)).toEqual([TENANT_B]);
          expect(
            (await c.query(`select * from kb_source_pages where source_id = $1`, [a])).rows,
          ).toEqual([]);
          expect(
            (await c.query(`update kb_sources set mapping = '{}' where id = $1`, [a])).rowCount,
          ).toBe(0);
        });
      // A spreadsheet needs its upload; its type is a sheet's, and only it holds a mapping.
      await expect(
        owner.query(
          `insert into kb_sources (tenant_id, kind, name, created_by) values ($1, 'spreadsheet', 'x.csv', 'u')`,
          [TENANT_A],
        ),
      ).rejects.toThrow(/kb_sources_file_ck/);
      await expect(
        owner.query(`update kb_sources set file_type = 'pdf' where id = $1`, [a]),
      ).rejects.toThrow(/kb_sources_sheet_type_ck/);
      await expect(
        owner.query(
          `insert into kb_sources (tenant_id, kind, name, upload_key, file_size, file_type, created_by)
           values ($1, 'file', 'x.xlsx', 'k', 1, 'xlsx', 'u')`,
          [TENANT_A],
        ),
      ).rejects.toThrow(/kb_sources_sheet_type_ck/);
      await expect(
        owner.query(
          `insert into kb_sources (tenant_id, kind, name, upload_key, file_size, mapping, created_by)
           values ($1, 'file', 'x.pdf', 'k2', 1, '{}', 'u')`,
          [TENANT_A],
        ),
      ).rejects.toThrow(/kb_sources_mapping_ck/);
    } finally {
      await owner.query(`delete from kb_source_pages where source_id = $1`, [a]);
      await cleanup();
    }
  });

  it("chat sources (FEAT-017): tenant B can't see tenant A's or their parts, and the kind's checks hold", async () => {
    const chat = (tenant: string, key: string) =>
      owner.query<{ id: string }>(
        `insert into kb_sources (tenant_id, kind, name, upload_key, file_size, file_type, chat, stage, created_by)
         values ($1, 'chat', 'Chat export', $2, 2048, 'txt', '{"businessNames":["Kaki"]}', 'extract', 'u') returning id`,
        [tenant, key],
      );
    const a = (await chat(TENANT_A, `uploads/${TENANT_A}/c1`)).rows[0]!.id;
    await chat(TENANT_B, `uploads/${TENANT_B}/c1`);
    await owner.query(
      `insert into kb_source_pages (tenant_id, source_id, attempt, seq, url, status, content)
       values ($1, $2, 1, 0, 'chat/1', 'included', 'Customer: Open on Sunday?')`,
      [TENANT_A, a],
    );
    try {
      for (const role of ['app_dashboard', 'app_ingest'] as const)
        await asRole(role, TENANT_B, async (c) => {
          const rows = (await c.query(`select tenant_id from kb_sources where kind = 'chat'`)).rows;
          expect(rows.map((r) => r.tenant_id)).toEqual([TENANT_B]);
          expect(
            (await c.query(`select * from kb_source_pages where source_id = $1`, [a])).rows,
          ).toEqual([]);
          expect(
            (await c.query(`update kb_sources set chat = '{}' where id = $1`, [a])).rowCount,
          ).toBe(0);
        });
      // A chat export needs its upload; its type is a chat's, and only it holds a chat summary.
      await expect(
        owner.query(
          `insert into kb_sources (tenant_id, kind, name, created_by) values ($1, 'chat', 'Chat export', 'u')`,
          [TENANT_A],
        ),
      ).rejects.toThrow(/kb_sources_file_ck/);
      await expect(
        owner.query(`update kb_sources set file_type = 'pdf' where id = $1`, [a]),
      ).rejects.toThrow(/kb_sources_chat_type_ck/);
      await expect(
        owner.query(
          `insert into kb_sources (tenant_id, kind, name, upload_key, file_size, chat, created_by)
           values ($1, 'file', 'x.pdf', 'k3', 1, '{}', 'u')`,
          [TENANT_A],
        ),
      ).rejects.toThrow(/kb_sources_chat_ck/);
    } finally {
      await owner.query(`delete from kb_source_pages where source_id = $1`, [a]);
      await cleanup();
    }
  });

  it("the dashboard adds allowed origins to its own tenant only, and can't change other tenant columns", async () => {
    const { rows: before } = await owner.query(
      `select allowed_origins from tenants where id = $1`,
      [TENANT_B],
    );
    try {
      await asRole('app_dashboard', TENANT_B, async (c) => {
        await c.query(
          `update tenants set allowed_origins = allowed_origins || '{https://b.example}'::text[]`,
        );
        expect(
          (await c.query(`update tenants set allowed_origins = '{}' where id = $1`, [TENANT_A]))
            .rowCount,
        ).toBe(0);
      });
      await expect(
        asRole('app_ingest', TENANT_B, (c) => c.query(`update tenants set allowed_origins = '{}'`)),
      ).rejects.toThrow(/permission denied/);
    } finally {
      await owner.query(`update tenants set allowed_origins = $2 where id = $1`, [
        TENANT_B,
        before[0].allowed_origins,
      ]);
    }
  });
});

describe('coaching and corrections (FEAT-027)', () => {
  const ids: Record<string, { session: string; correction: string }> = {};
  beforeAll(async () => {
    for (const t of [TENANT_A, TENANT_B]) {
      const s = await owner.query(
        `insert into coaching_sessions (tenant_id, created_by, origin) values ($1, gen_random_uuid(), 'coach') returning id`,
        [t],
      );
      await owner.query(
        `insert into coaching_messages (tenant_id, session_id, seq, author, kind, body) values ($1, $2, 1, 'owner', 'question', $3)`,
        [t, s.rows[0].id, `coached by ${t}`],
      );
      const c = await owner.query(
        `insert into corrections (tenant_id, source_type, proposed_by, coaching_session_id, proposed_change)
         values ($1, 'coaching', 'coaching', $2, '{"kind":"add_faq"}') returning id`,
        [t, s.rows[0].id],
      );
      ids[t] = { session: s.rows[0].id, correction: c.rows[0].id };
    }
  });

  it.each(['coaching_sessions', 'coaching_messages', 'corrections'])(
    'the visitor role has no grant on %s (ADR-009)',
    async (table) => {
      await expect(
        asRole('app_agent_visitor', TENANT_A, (c) => c.query(`select * from ${table}`)),
      ).rejects.toThrow(/permission denied/);
    },
  );

  it("tenant B's dashboard can't read or change tenant A's sessions, messages or corrections", async () => {
    await asRole('app_dashboard', TENANT_B, async (c) => {
      for (const table of ['coaching_sessions', 'coaching_messages', 'corrections']) {
        const rows = (await c.query(`select tenant_id from ${table}`)).rows;
        expect(rows.map((r) => r.tenant_id)).toEqual([TENANT_B]);
      }
      expect(
        (
          await c.query(
            `update corrections set status = 'dismissed', decided_at = now() where id = $1`,
            [ids[TENANT_A]!.correction],
          )
        ).rowCount,
      ).toBe(0);
      expect(
        (
          await c.query(`update coaching_sessions set title = 'x' where id = $1`, [
            ids[TENANT_A]!.session,
          ])
        ).rowCount,
      ).toBe(0);
      await expect(
        c.query(
          `insert into coaching_sessions (tenant_id, created_by, origin) values ($1, gen_random_uuid(), 'coach')`,
          [TENANT_A],
        ),
      ).rejects.toThrow(/row-level security/);
    });
  });

  it('the dashboard may change only the decision columns of a correction, and never delete', async () => {
    await asRole('app_dashboard', TENANT_A, async (c) => {
      await expect(
        c.query(`update corrections set proposed_change = '{}' where id = $1`, [
          ids[TENANT_A]!.correction,
        ]),
      ).rejects.toThrow(/permission denied/);
    });
    await asRole('app_dashboard', TENANT_A, async (c) => {
      await expect(c.query(`delete from coaching_messages`)).rejects.toThrow(/permission denied/);
    });
  });

  it('a decided correction has a decision time, and a coaching one has its session', async () => {
    await expect(
      owner.query(`update corrections set status = 'accepted' where id = $1`, [
        ids[TENANT_A]!.correction,
      ]),
    ).rejects.toThrow(/corrections_decided_ck/);
    await expect(
      owner.query(
        `insert into corrections (tenant_id, source_type, proposed_by, proposed_change) values ($1, 'coaching', 'coaching', '{}')`,
        [TENANT_A],
      ),
    ).rejects.toThrow(/corrections_coaching_ck/);
  });

  it("a replay session belongs to its conversation, and tenant B can't see tenant A's (FEAT-028)", async () => {
    const replays: Record<string, string> = {};
    for (const t of [TENANT_A, TENANT_B]) {
      const conv = await owner.query(
        `insert into conversations (tenant_id, channel, visitor_id) values ($1, 'widget', gen_random_uuid()) returning id`,
        [t],
      );
      const s = await owner.query(
        `insert into coaching_sessions (tenant_id, created_by, origin, replay_conversation_id)
         values ($1, gen_random_uuid(), 'replay', $2) returning id`,
        [t, conv.rows[0].id],
      );
      await owner.query(
        `insert into coaching_messages (tenant_id, session_id, seq, author, kind, body, replay_of, replay_conversation_id)
         values ($1, $2, 1, 'agent', 'replay', 'replayed', gen_random_uuid(), $3)`,
        [t, s.rows[0].id, conv.rows[0].id],
      );
      replays[t] = conv.rows[0].id;
    }
    await asRole('app_dashboard', TENANT_B, async (c) => {
      const rows = (
        await c.query(`select tenant_id from coaching_sessions where origin = 'replay'`)
      ).rows;
      expect(rows.map((r) => r.tenant_id)).toEqual([TENANT_B]);
      await expect(
        c.query(
          `insert into coaching_sessions (tenant_id, created_by, origin, replay_conversation_id)
           values ($1, gen_random_uuid(), 'replay', $2)`,
          [TENANT_B, replays[TENANT_A]],
        ),
      ).rejects.toThrow(/foreign key/);
    });
    await expect(
      asRole('app_agent_visitor', TENANT_A, (c) =>
        c.query(`select * from coaching_sessions where origin = 'replay'`),
      ),
    ).rejects.toThrow(/permission denied/);
    await expect(
      owner.query(
        `insert into coaching_sessions (tenant_id, created_by, origin) values ($1, gen_random_uuid(), 'replay')`,
        [TENANT_A],
      ),
    ).rejects.toThrow(/coaching_sessions_replay_ck/);

    await owner.query(`delete from conversations where tenant_id = $1 and id = $2`, [
      TENANT_A,
      replays[TENANT_A],
    ]);
    const left = await owner.query(
      `select (select count(*) from coaching_sessions where replay_conversation_id = $1)::int as sessions,
              (select count(*) from coaching_messages m where m.tenant_id = $2 and m.kind = 'replay')::int as answers`,
      [replays[TENANT_A], TENANT_A],
    );
    expect(left.rows[0]).toEqual({ sessions: 0, answers: 0 });
  });

  it('a usage row belongs to a conversation or a coaching session, never both', async () => {
    await expect(
      owner.query(
        `insert into usage_events (tenant_id, conversation_id, coaching_session_id, purpose, model, provider, provider_model_id, cost_usd)
         values ($1, gen_random_uuid(), $2, 'reply', 'm', 'p', 'x', 0)`,
        [TENANT_A, ids[TENANT_A]!.session],
      ),
    ).rejects.toThrow(/usage_events_owner_ck/);
  });
});

// ---- FEAT-018: stale items, correction replays and the stale scan (FEAT-018 §4; AC-1, AC-8) ---

describe('corrections queue (FEAT-018)', () => {
  const ids: Record<string, { fact: string; stale: string; session: string; conv: string }> = {};
  beforeAll(async () => {
    for (const t of [TENANT_A, TENANT_B]) {
      const f = await owner.query(
        `insert into facts (tenant_id, type, status, value) values ($1, 'faq', 'approved', '{"question":"q","answer":"a"}') returning id`,
        [t],
      );
      const stale = await owner.query(
        `insert into corrections (tenant_id, source_type, proposed_by, fact_refs, proposed_change)
         values ($1, 'stale', 'system', array[$2::uuid], '{"kind":"reconfirm"}') returning id`,
        [t, f.rows[0].id],
      );
      const accepted = await owner.query(
        `insert into corrections (tenant_id, source_type, proposed_by, fact_refs, proposed_change, status, decided_at)
         values ($1, 'stale', 'system', array[$2::uuid], '{"kind":"reconfirm"}', 'accepted', now()) returning id`,
        [t, f.rows[0].id],
      );
      const conv = await owner.query(
        `insert into conversations (tenant_id, channel, visitor_id) values ($1, 'widget', gen_random_uuid()) returning id`,
        [t],
      );
      const s = await owner.query(
        `insert into coaching_sessions (tenant_id, created_by, origin, correction_id) values ($1, gen_random_uuid(), 'correction', $2) returning id`,
        [t, accepted.rows[0].id],
      );
      await owner.query(
        `insert into coaching_messages (tenant_id, session_id, seq, author, kind, body, replay_of, replay_conversation_id)
         values ($1, $2, 1, 'agent', 'replay', 'replayed', gen_random_uuid(), $3)`,
        [t, s.rows[0].id, conv.rows[0].id],
      );
      ids[t] = {
        fact: f.rows[0].id,
        stale: stale.rows[0].id,
        session: s.rows[0].id,
        conv: conv.rows[0].id,
      };
    }
  });

  it("tenant B can't read or decide tenant A's stale items or correction replays", async () => {
    await asRole('app_dashboard', TENANT_B, async (c) => {
      const items = await c.query(
        `select id from corrections where source_type = 'stale' and status = 'open'`,
      );
      expect(items.rows.map((r) => r.id)).toEqual([ids[TENANT_B]!.stale]);
      const upd = await c.query(
        `update corrections set status = 'dismissed', decided_at = now() where id = $1`,
        [ids[TENANT_A]!.stale],
      );
      expect(upd.rowCount).toBe(0);
      const sessions = await c.query(
        `select tenant_id from coaching_sessions where origin = 'correction'`,
      );
      expect(sessions.rows.map((r) => r.tenant_id)).toEqual([TENANT_B]);
      const answers = await c.query(
        `select tenant_id from coaching_messages where replay_conversation_id is not null and session_id = $1`,
        [ids[TENANT_A]!.session],
      );
      expect(answers.rows).toEqual([]);
    });
  });

  it('one open stale item per fact, one replay per correction, and the checks hold', async () => {
    await expect(
      owner.query(
        `insert into corrections (tenant_id, source_type, proposed_by, fact_refs, proposed_change)
         values ($1, 'stale', 'system', array[$2::uuid], '{"kind":"reconfirm"}')`,
        [TENANT_A, ids[TENANT_A]!.fact],
      ),
    ).rejects.toThrow(/corrections_open_stale_uq/);
    await expect(
      owner.query(
        `update corrections set status = 'edited_and_accepted', decided_at = now() where id = $1`,
        [ids[TENANT_A]!.stale],
      ),
    ).rejects.toThrow(/corrections_accepted_change_ck/);
    await expect(
      owner.query(
        `insert into coaching_sessions (tenant_id, created_by, origin) values ($1, gen_random_uuid(), 'correction')`,
        [TENANT_A],
      ),
    ).rejects.toThrow(/coaching_sessions_correction_ck/);
    await expect(
      owner.query(
        `insert into coaching_messages (tenant_id, session_id, seq, author, kind, body, replay_of)
         values ($1, $2, 2, 'agent', 'replay', 'x', gen_random_uuid())`,
        [TENANT_A, ids[TENANT_A]!.session],
      ),
    ).rejects.toThrow(/coaching_messages_replay_conversation_ck/);
    await expect(
      owner.query(
        `update tenants set fact_review_months = '{"product":0,"faq":6,"policy":6,"promotion":6}' where id = $1`,
        [TENANT_A],
      ),
    ).rejects.toThrow(/tenants_fact_review_months_ck/);
  });

  it("the dashboard saves its own tenant's review intervals only", async () => {
    await asRole('app_dashboard', TENANT_B, async (c) => {
      const upd = await c.query(
        `update tenants set fact_review_months = '{"product":3,"faq":6,"policy":12,"promotion":1}' where id = $1`,
        [TENANT_A],
      );
      expect(upd.rowCount).toBe(0);
      const own = await c.query(
        `update tenants set fact_review_months = '{"product":3,"faq":6,"policy":12,"promotion":1}' where id = $1`,
        [TENANT_B],
      );
      expect(own.rowCount).toBe(1);
    });
  });

  it("the dashboard pauses and resumes its own tenant's AI only (FEAT-057 D5)", async () => {
    try {
      await asRole('app_dashboard', TENANT_B, async (c) => {
        const other = await c.query(
          `update tenants set ai_paused = true, ai_paused_at = now() where id = $1`,
          [TENANT_A],
        );
        expect(other.rowCount).toBe(0);
        const own = await c.query(
          `update tenants set ai_paused = true, ai_paused_at = now(), ai_paused_by = null`,
        );
        expect(own.rowCount).toBe(1);
        // The session sees only its own row, and the rollback below leaves it untouched.
        expect((await c.query(`select id, ai_paused from tenants`)).rows).toEqual([
          { id: TENANT_B, ai_paused: true },
        ]);
      });
      expect((await owner.query(`select bool_or(ai_paused) as any from tenants`)).rows[0].any).toBe(
        false,
      );
      for (const stmt of [
        `update tenants set route_complexity_threshold = 0`,
        `update tenants set cost_governor_step = 1`,
        `update tenants set widget_key = 'x'`,
      ])
        await expect(asRole('app_dashboard', TENANT_B, (c) => c.query(stmt))).rejects.toThrow(
          /permission denied/,
        );
      await expect(
        owner.query(`update tenants set ai_paused = true, ai_paused_at = null where id = $1`, [
          TENANT_A,
        ]),
      ).rejects.toThrow(/tenants_ai_paused_at_ck/);
      await expect(
        owner.query(`update tenants set ai_paused = false, ai_paused_at = now() where id = $1`, [
          TENANT_B,
        ]),
      ).rejects.toThrow(/tenants_ai_paused_at_ck/);
    } finally {
      await owner.query(
        `update tenants set ai_paused = false, ai_paused_at = null, ai_paused_by = null`,
      );
    }
  });

  it('deleting a conversation removes its replayed answers from a correction replay', async () => {
    await owner.query(`delete from conversations where tenant_id = $1 and id = $2`, [
      TENANT_A,
      ids[TENANT_A]!.conv,
    ]);
    const left = await owner.query(
      `select (select count(*) from coaching_sessions where tenant_id = $1 and id = $2)::int as sessions,
              (select count(*) from coaching_messages where tenant_id = $1 and session_id = $2)::int as answers`,
      [TENANT_A, ids[TENANT_A]!.session],
    );
    expect(left.rows[0]).toEqual({ sessions: 1, answers: 0 });
  });

  it('only the outbox zone may run the stale scan, and it reads nothing else', async () => {
    await asRole('app_outbox', null, (c) => c.query(`select * from kb_stale_scan()`));
    await expect(asRole('app_outbox', null, (c) => c.query(`select * from facts`))).rejects.toThrow(
      /permission denied/,
    );
    for (const role of [
      'app_agent_visitor',
      'app_dashboard',
      'app_identity',
      'app_ingest',
    ] as const)
      await expect(
        asRole(role, TENANT_A, (c) => c.query(`select * from kb_stale_scan()`)),
      ).rejects.toThrow(/permission denied/);
    const login = await owner.query(
      `select rolcanlogin from pg_roles where rolname = 'kaki_stale_scan'`,
    );
    expect(login.rows).toEqual([{ rolcanlogin: false }]);
  });
});

// ---- FEAT-019: coverage gaps and skipped topics (FEAT-019 §4; AC-1, AC-8) --------------

describe('coverage gaps (FEAT-019)', () => {
  const vec = `[${[1, ...new Array<number>(1023).fill(0)].join(',')}]`;
  const ids: Record<string, { message: string; item: string }> = {};

  beforeAll(async () => {
    for (const t of [TENANT_A, TENANT_B]) {
      const conv = await owner.query(
        `insert into conversations (tenant_id, channel, visitor_id) values ($1, 'widget', gen_random_uuid()) returning id`,
        [t],
      );
      const item = await owner.query(
        `insert into corrections (tenant_id, source_type, proposed_by, conversation_ref, proposed_change)
         values ($1, 'coverage_gap', 'system', $2, '{"kind":"answer_gap"}') returning id`,
        [t, conv.rows[0].id],
      );
      const m = await owner.query(
        `insert into messages (tenant_id, conversation_id, author, body, gap_reason, gap_embedding, gap_correction_id)
         values ($1, $2, 'visitor', $3, 'unsure', $4, $5) returning id`,
        [t, conv.rows[0].id, `gap of ${t}`, vec, item.rows[0].id],
      );
      ids[t] = { message: m.rows[0].id, item: item.rows[0].id };
    }
  });

  it("tenant B can't read tenant A's gap messages or coverage_gap items", async () => {
    await asRole('app_dashboard', TENANT_B, async (c) => {
      const gaps = await c.query(`select id from messages where gap_reason is not null`);
      expect(gaps.rows.map((r) => r.id)).toEqual([ids[TENANT_B]!.message]);
      const items = await c.query(`select id from corrections where source_type = 'coverage_gap'`);
      expect(items.rows.map((r) => r.id)).toEqual([ids[TENANT_B]!.item]);
    });
  });

  it('the visitor role marks only the two gap columns of its own tenant', async () => {
    await asRole('app_agent_visitor', TENANT_B, async (c) => {
      const other = await c.query(
        `update messages set gap_reason = 'unsure', gap_embedding = $2 where id = $1`,
        [ids[TENANT_A]!.message, vec],
      );
      expect(other.rowCount).toBe(0);
      const own = await c.query(
        `update messages set gap_reason = 'escalated', gap_embedding = $2 where id = $1`,
        [ids[TENANT_B]!.message, vec],
      );
      expect(own.rowCount).toBe(1);
    });
    for (const set of [`gap_correction_id = null`, `body = 'x'`])
      await expect(
        asRole('app_agent_visitor', TENANT_B, (c) =>
          c.query(`update messages set ${set} where id = $1`, [ids[TENANT_B]!.message]),
        ),
      ).rejects.toThrow(/permission denied/);
  });

  it("the dashboard skips topics on its own tenant's profile only", async () => {
    await asRole('app_dashboard', TENANT_B, async (c) => {
      const other = await c.query(
        `update business_profiles set coverage_skipped_topics = '{dine_in}' where tenant_id = $1`,
        [TENANT_A],
      );
      expect(other.rowCount).toBe(0);
      const own = await c.query(
        `update business_profiles set coverage_skipped_topics = '{dine_in}' where tenant_id = $1`,
        [TENANT_B],
      );
      expect(own.rowCount).toBe(1);
    });
    await expect(
      owner.query(
        `update business_profiles set coverage_skipped_topics = array_fill('x'::text, array[101]) where tenant_id = $1`,
        [TENANT_A],
      ),
    ).rejects.toThrow(/business_profiles_coverage_skipped_ck/);
  });

  it('only the outbox zone may run the gap grouping, and it reads nothing else', async () => {
    await asRole('app_outbox', null, (c) => c.query(`select * from kb_gap_cluster()`));
    await expect(
      asRole('app_outbox', null, (c) => c.query(`select * from messages`)),
    ).rejects.toThrow(/permission denied/);
    for (const role of [
      'app_agent_visitor',
      'app_dashboard',
      'app_identity',
      'app_ingest',
    ] as const)
      await expect(
        asRole(role, TENANT_A, (c) => c.query(`select * from kb_gap_cluster()`)),
      ).rejects.toThrow(/permission denied/);
    const login = await owner.query(
      `select rolcanlogin from pg_roles where rolname = 'kaki_gap_cluster'`,
    );
    expect(login.rows).toEqual([{ rolcanlogin: false }]);
  });
});

describe('widget_settings (FEAT-032 §4)', () => {
  it('every seeded tenant has its row, and tenant B never sees or changes tenant A', async () => {
    const { rows } = await owner.query(`select tenant_id from widget_settings order by tenant_id`);
    expect(rows.map((r) => r.tenant_id)).toEqual(expect.arrayContaining([TENANT_A, TENANT_B]));
    for (const role of ['app_dashboard', 'app_agent_visitor'] as const) {
      await asRole(role, TENANT_B, async (c) => {
        const seen = await c.query(`select tenant_id from widget_settings`);
        expect(seen.rows).toEqual([{ tenant_id: TENANT_B }]);
      });
    }
    await asRole('app_dashboard', TENANT_B, async (c) => {
      const upd = await c.query(
        `update widget_settings set position = 'left' where tenant_id = $1`,
        [TENANT_A],
      );
      expect(upd.rowCount).toBe(0);
    });
    await asRole('app_agent_visitor', TENANT_B, async (c) => {
      const upd = await c.query(
        `update widget_settings set rejected_origin = 'https://x.example', rejected_at = now() where tenant_id = $1`,
        [TENANT_A],
      );
      expect(upd.rowCount).toBe(0);
    });
    await expect(
      asRole('app_identity', TENANT_B, (c) =>
        c.query(`insert into widget_settings (tenant_id) values ($1)`, [TENANT_A]),
      ),
    ).rejects.toThrow(/row-level security/);
  });

  it('the visitor zone reads only the look and the install check, and writes only the install check', async () => {
    await asRole('app_agent_visitor', TENANT_A, async (c) => {
      const { rows } = await c.query(
        `select position, theme_overrides, detected_theme, logo, logo_type, logo_version, last_seen_at from widget_settings`,
      );
      expect(rows).toHaveLength(1);
      const upd = await c.query(
        `update widget_settings set install_seen_at = now(), install_seen_origin = 'https://a.example', last_seen_at = now()`,
      );
      expect(upd.rowCount).toBe(1);
    });
    for (const stmt of [
      `select detect_status from widget_settings`,
      `select updated_at from widget_settings`,
      `update widget_settings set position = 'left'`,
      `update widget_settings set theme_overrides = '{}'`,
      `update widget_settings set detected_theme = '{}'`,
    ]) {
      await expect(asRole('app_agent_visitor', TENANT_A, (c) => c.query(stmt))).rejects.toThrow(
        /permission denied/,
      );
    }
  });

  it('the ingest zone writes only the detection result; the dashboard never writes the install check', async () => {
    await asRole('app_ingest', TENANT_A, async (c) => {
      const upd = await c.query(
        `update widget_settings set detected_theme = '{"accent":"#c2410c"}', detect_status = 'done', updated_at = now()
         where detect_requested_at is null`,
      );
      expect(upd.rowCount).toBe(1);
    });
    for (const stmt of [
      `select theme_overrides from widget_settings`,
      `select logo from widget_settings`,
      `update widget_settings set position = 'left'`,
      `update widget_settings set install_seen_at = now()`,
    ]) {
      await expect(asRole('app_ingest', TENANT_A, (c) => c.query(stmt))).rejects.toThrow(
        /permission denied/,
      );
    }
    for (const stmt of [
      `update widget_settings set install_seen_at = now()`,
      `update widget_settings set rejected_origin = 'https://x.example'`,
      `delete from widget_settings`,
      `insert into widget_settings (tenant_id) values (gen_random_uuid())`,
    ]) {
      await expect(asRole('app_dashboard', TENANT_A, (c) => c.query(stmt))).rejects.toThrow(
        /permission denied/,
      );
    }
    await asRole('app_dashboard', TENANT_A, async (c) => {
      const upd = await c.query(
        `update widget_settings set position = 'left', theme_overrides = '{"radius":8}', updated_at = now()`,
      );
      expect(upd.rowCount).toBe(1);
    });
  });

  it('checks reject a logo over 100 KB, an unknown logo type and a half-set logo', async () => {
    const big = Buffer.alloc(102401, 1);
    await expect(
      owner.query(
        `update widget_settings set logo = $2, logo_type = 'image/png' where tenant_id = $1`,
        [TENANT_A, big],
      ),
    ).rejects.toThrow(/widget_settings_logo_ck/);
    await expect(
      owner.query(
        `update widget_settings set logo = $2, logo_type = 'image/svg+xml' where tenant_id = $1`,
        [TENANT_A, Buffer.from('x')],
      ),
    ).rejects.toThrow(/widget_settings_logo_ck/);
    await expect(
      owner.query(`update widget_settings set logo = $2 where tenant_id = $1`, [
        TENANT_A,
        Buffer.from('x'),
      ]),
    ).rejects.toThrow(/widget_settings_logo_ck/);
    await expect(
      owner.query(`update widget_settings set position = 'top' where tenant_id = $1`, [TENANT_A]),
    ).rejects.toThrow(/widget_settings_position_ck/);
    await expect(
      owner.query(
        `update tenants set allowed_origins = array(select 'https://h' || g || '.example' from generate_series(1, 51) g) where id = $1`,
        [TENANT_A],
      ),
    ).rejects.toThrow(/tenants_allowed_origins_ck/);
  });
});

describe('privacy wordings and settings (FEAT-058)', () => {
  const NOTICE = JSON.stringify({ mode: 'link', url: 'https://kakibakery.test/privacy' });

  async function seedWording(tenantId: string) {
    const r = await owner.query(
      `insert into wording_versions (tenant_id, kind, seq, content) values ($1, 'privacy_notice', 1, $2) returning id`,
      [tenantId, NOTICE],
    );
    return r.rows[0].id as string;
  }

  async function cleanUp() {
    await owner.query(`delete from privacy_settings`);
    await owner.query(`delete from wording_versions`);
  }

  it("tenant B can't read, write or point at tenant A's wordings and settings", async () => {
    const wordingA = await seedWording(TENANT_A);
    await owner.query(
      `insert into privacy_settings (tenant_id, notice_wording_id) values ($1, $2)`,
      [TENANT_A, wordingA],
    );
    try {
      await asRole('app_dashboard', TENANT_B, async (c) => {
        expect((await c.query(`select * from wording_versions`)).rows).toEqual([]);
        expect((await c.query(`select * from privacy_settings`)).rows).toEqual([]);
        const upd = await c.query(`update privacy_settings set version = 9`);
        expect(upd.rowCount).toBe(0);
        await c.query('savepoint s');
        await expect(
          c.query(
            `insert into wording_versions (tenant_id, kind, seq, content) values ($1, 'privacy_notice', 2, '{}')`,
            [TENANT_A],
          ),
        ).rejects.toThrow(/row-level security/);
        await c.query('rollback to savepoint s');
        // The composite FK keeps a pointer inside the tenant.
        await expect(
          c.query(`insert into privacy_settings (tenant_id, notice_wording_id) values ($1, $2)`, [
            TENANT_B,
            wordingA,
          ]),
        ).rejects.toThrow(/privacy_settings_notice_fk/);
      });
    } finally {
      await cleanUp();
    }
  });

  it('the dashboard inserts wordings but can never change or delete them', async () => {
    try {
      await asRole('app_dashboard', TENANT_A, async (c) => {
        const r = await c.query(
          `insert into wording_versions (tenant_id, kind, seq, content) values ($1, 'purpose_statement', 1, '{"purpose":{}}') returning id`,
          [TENANT_A],
        );
        await c.query(
          `insert into privacy_settings (tenant_id, purpose_wording_id) values ($1, $2)`,
          [TENANT_A, r.rows[0].id],
        );
        await c.query(`update privacy_settings set version = 2, updated_at = now()`);
        await c.query('savepoint s');
        await expect(c.query(`update wording_versions set seq = 2`)).rejects.toThrow(
          /permission denied/,
        );
        await c.query('rollback to savepoint s');
        await expect(c.query(`delete from wording_versions`)).rejects.toThrow(/permission denied/);
      });
    } finally {
      await cleanUp();
    }
  });

  it('the checks reject unknown kinds, seq 0 and duplicate seqs', async () => {
    try {
      await expect(
        owner.query(
          `insert into wording_versions (tenant_id, kind, seq, content) values ($1, 'terms', 1, '{}')`,
          [TENANT_A],
        ),
      ).rejects.toThrow(/wording_versions_kind_ck/);
      await expect(
        owner.query(
          `insert into wording_versions (tenant_id, kind, seq, content) values ($1, 'privacy_notice', 0, '{}')`,
          [TENANT_A],
        ),
      ).rejects.toThrow(/wording_versions_seq_ck/);
      await seedWording(TENANT_A);
      await expect(seedWording(TENANT_A)).rejects.toThrow(/wording_versions_kind_seq_uq/);
    } finally {
      await cleanUp();
    }
  });

  it("visitor_privacy returns the current tenant's wordings only, and nothing without context", async () => {
    const wordingA = await seedWording(TENANT_A);
    await owner.query(
      `insert into privacy_settings (tenant_id, notice_wording_id) values ($1, $2)`,
      [TENANT_A, wordingA],
    );
    try {
      const q = `select notice, notice_wording_id, purpose, business_name from visitor_privacy()`;
      const a = await asRole('app_agent_visitor', TENANT_A, async (c) => (await c.query(q)).rows);
      expect(a).toHaveLength(1);
      expect(a[0]).toMatchObject({
        notice: JSON.parse(NOTICE),
        notice_wording_id: wordingA,
        purpose: null,
      });
      const b = await asRole('app_agent_visitor', TENANT_B, async (c) => (await c.query(q)).rows);
      expect(b).toHaveLength(1);
      expect(b[0]).toMatchObject({ notice: null, notice_wording_id: null });
      const none = await asRole('app_agent_visitor', null, async (c) => (await c.query(q)).rows);
      expect(none).toEqual([]);
      await expect(
        asRole('app_agent_visitor', TENANT_A, (c) => c.query(`select * from wording_versions`)),
      ).rejects.toThrow(/permission denied/);
    } finally {
      await cleanUp();
    }
  });
});

describe('channel connections (FEAT-034 §4)', () => {
  const NEW_TENANT = '33333333-3333-4333-8333-333333333333';

  it("tenant B can't read or update tenant A's connections", async () => {
    const own = await asRole(
      'app_dashboard',
      TENANT_B,
      async (c) => (await c.query(`select tenant_id, kind from channel_connections`)).rows,
    );
    expect(own).toEqual([{ tenant_id: TENANT_B, kind: 'widget' }]);
    const updated = await asRole('app_dashboard', TENANT_B, async (c) => {
      const r = await c.query(
        `update channel_connections set state = 'offline' where tenant_id = $1`,
        [TENANT_A],
      );
      return r.rowCount;
    });
    expect(updated).toBe(0);
    const none = await asRole(
      'app_dashboard',
      null,
      async (c) => (await c.query(`select id from channel_connections`)).rows,
    );
    expect(none).toEqual([]);
  });

  it('the dashboard zone cannot read the sealed credential; the visitor zone reads nothing', async () => {
    await expect(
      asRole('app_dashboard', TENANT_A, (c) =>
        c.query(`select credential_ciphertext from channel_connections`),
      ),
    ).rejects.toThrow(/permission denied/);
    await expect(
      asRole('app_dashboard', TENANT_A, (c) => c.query(`select * from channel_connections`)),
    ).rejects.toThrow(/permission denied/);
    await expect(
      asRole('app_agent_visitor', TENANT_A, (c) => c.query(`select id from channel_connections`)),
    ).rejects.toThrow(/permission denied/);
    // FEAT-036 lets the dashboard set up an adapter channel; it can still never add a widget.
    // FEAT-037 lets it write a sealed credential (never read one), and both halves together.
    await expect(
      asRole('app_dashboard', TENANT_A, (c) =>
        c.query(`insert into channel_connections (tenant_id, kind) values ($1, 'widget')`, [
          TENANT_A,
        ]),
      ),
    ).rejects.toThrow(/row-level security/);
    await expect(
      asRole('app_dashboard', TENANT_A, (c) =>
        c.query(
          `insert into channel_connections (tenant_id, kind, credential_key_ref) values ($1, 'telegram', 'k')`,
          [TENANT_A],
        ),
      ),
    ).rejects.toThrow(/channel_connections_credential_ck/);
  });

  it('the seeded tenants are live; a new tenant starts with one offline, hidden widget', async () => {
    const seeded = await owner.query(
      `select tenant_id, state from channel_connections where tenant_id = any($1) order by tenant_id`,
      [[TENANT_A, TENANT_B]],
    );
    expect(seeded.rows).toEqual([
      { tenant_id: TENANT_A, state: 'live' },
      { tenant_id: TENANT_B, state: 'live' },
    ]);
    await owner.query(
      `insert into tenants (id, slug, name, widget_key) values ($1, 'new-co', 'New Co', 'wk_new_co')`,
      [NEW_TENANT],
    );
    try {
      const { rows } = await owner.query(
        `select kind, state, offline_mode, health, state_changed_at from channel_connections where tenant_id = $1`,
        [NEW_TENANT],
      );
      expect(rows).toEqual([
        {
          kind: 'widget',
          state: 'offline',
          offline_mode: 'hidden',
          health: 'ok',
          state_changed_at: null,
        },
      ]);
    } finally {
      await owner.query(`delete from tenants where id = $1`, [NEW_TENANT]);
    }
  });

  it('the checks reject hidden for a kind other than widget, email and telegram (FEAT-036 D3, FEAT-037 D4) and a 301-character message', async () => {
    await expect(
      owner.query(
        `insert into channel_connections (tenant_id, kind, offline_mode) values ($1, 'messenger', 'hidden')`,
        [TENANT_A],
      ),
    ).rejects.toThrow(/channel_connections_offline_mode_ck/);
    await expect(
      owner.query(`update channel_connections set offline_message_en = $2 where tenant_id = $1`, [
        TENANT_A,
        'x'.repeat(301),
      ]),
    ).rejects.toThrow(/channel_connections_offline_message_ck/);
  });

  it("visitor_channel returns the current tenant's widget with its contacts, and nothing without context", async () => {
    const q = `select state, offline_mode, contact_email, contact_phone from visitor_channel('widget')`;
    const a = await asRole('app_agent_visitor', TENANT_A, async (c) => (await c.query(q)).rows);
    expect(a).toHaveLength(1);
    expect(a[0]).toMatchObject({
      state: 'live',
      offline_mode: 'hidden',
      contact_email: 'hello@kaki-bakery.test',
    });
    const b = await asRole('app_agent_visitor', TENANT_B, async (c) => (await c.query(q)).rows);
    expect(b).toEqual([
      { state: 'live', offline_mode: 'hidden', contact_email: null, contact_phone: null },
    ]);
    const none = await asRole('app_agent_visitor', null, async (c) => (await c.query(q)).rows);
    expect(none).toEqual([]);
  });

  it('channel_health_due runs for the outbox zone only, across tenants, IDs only', async () => {
    const rows = await asRole(
      'app_outbox',
      null,
      async (c) => (await c.query(`select * from channel_health_due(array['widget'])`)).rows,
    );
    expect(rows.map((r) => r.tenant_id).sort()).toEqual(
      expect.arrayContaining([TENANT_A, TENANT_B]),
    );
    expect(Object.keys(rows[0]).sort()).toEqual(['id', 'kind', 'tenant_id']);
    const owners = await owner.query(
      `select r.rolname, r.rolcanlogin from pg_proc p join pg_roles r on r.oid = p.proowner
       where p.proname in ('channel_health_due', 'tenants_widget_connection')`,
    );
    expect(owners.rows).toEqual([
      { rolname: 'kaki_channels', rolcanlogin: false },
      { rolname: 'kaki_channels', rolcanlogin: false },
    ]);
    for (const role of ['app_dashboard', 'app_agent_visitor'] as const)
      await expect(
        asRole(role, TENANT_A, (c) => c.query(`select * from channel_health_due(array['widget'])`)),
      ).rejects.toThrow(/permission denied/);
  });
});

// ---- FEAT-006: two-step verification (AUTH-03, FEAT-006 §4; AC-8) ----------------------

describe('two-step verification (FEAT-006)', () => {
  let ownerA: string;
  let ownerB: string;

  beforeAll(async () => {
    const ids = await owner.query<{ email: string; id: string }>(
      `select email, id from users where email in ('owner@kaki-bakery.test', 'owner@second-tenant.test')`,
    );
    ownerA = ids.rows.find((r) => r.email === 'owner@kaki-bakery.test')!.id;
    ownerB = ids.rows.find((r) => r.email === 'owner@second-tenant.test')!.id;
    await owner.query(
      `insert into mfa_factors (user_id, secret_ciphertext, key_ref, confirmed_at)
       values ($1, '\\x00', 'local', now())`,
      [ownerB],
    );
    await owner.query(`insert into recovery_codes (user_id, code_hash) values ($1, '\\x01')`, [
      ownerB,
    ]);
  });

  afterAll(async () => {
    await owner.query(`delete from recovery_codes`);
    await owner.query(`delete from mfa_factors`);
    await owner.query(`update tenants set mfa_required = false`);
  });

  it('the new person tables are RLS-forced with policies for the identity zone and the counter only', async () => {
    const { rows } = await owner.query(`
      select c.relname as table, c.relforcerowsecurity as forced,
             (select array_agg(distinct r::text order by r::text) from pg_policies p, unnest(p.roles) r
               where p.schemaname = 'public' and p.tablename = c.relname) as roles
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relname in ('mfa_factors', 'recovery_codes')
      order by 1`);
    expect(rows).toEqual([
      { table: 'mfa_factors', forced: true, roles: ['app_identity', 'kaki_mfa_count'] },
      { table: 'recovery_codes', forced: true, roles: ['app_identity'] },
    ]);
  });

  it.each(['app_dashboard', 'app_agent_visitor', 'app_outbox'] as const)(
    '%s cannot read or insert factors or recovery codes',
    async (role) => {
      for (const table of ['mfa_factors', 'recovery_codes']) {
        await expect(
          asRole(role, TENANT_B, (c) => c.query(`select * from ${table}`)),
          `${role} reads ${table}`,
        ).rejects.toThrow(/permission denied/);
      }
      await expect(
        asRole(role, TENANT_B, (c) =>
          c.query(
            `insert into mfa_factors (user_id, secret_ciphertext, key_ref) values ($1, '\\x00', 'x')`,
            [ownerB],
          ),
        ),
      ).rejects.toThrow(/permission denied/);
      await expect(
        asRole(role, TENANT_B, (c) =>
          c.query(`insert into recovery_codes (user_id, code_hash) values ($1, '\\x02')`, [ownerB]),
        ),
      ).rejects.toThrow(/permission denied/);
    },
  );

  it("the dashboard in tenant B sets B's requirement only", async () => {
    const changed = await asRole('app_dashboard', TENANT_B, async (c) => {
      const r = await c.query(
        `update tenants set mfa_required = true where id in ($1, $2) returning id`,
        [TENANT_A, TENANT_B],
      );
      return r.rows;
    });
    expect(changed).toEqual([{ id: TENANT_B }]);
  });

  it('the identity zone cannot set the requirement and still sees only its current tenant', async () => {
    await expect(
      asRole('app_identity', TENANT_B, (c) => c.query(`update tenants set mfa_required = true`)),
    ).rejects.toThrow(/permission denied/);
    const rows = await asRole(
      'app_identity',
      TENANT_B,
      async (c) => (await c.query(`select id from tenants`)).rows,
    );
    expect(rows).toEqual([{ id: TENANT_B }]);
  });

  it("tenant_mfa_enrolment() counts the session tenant's active members only, for the dashboard only", async () => {
    const q = `select * from tenant_mfa_enrolment()`;
    const b = await asRole('app_dashboard', TENANT_B, async (c) => (await c.query(q)).rows);
    expect(b).toEqual([{ members: 1, enrolled: 1 }]);
    const a = await asRole('app_dashboard', TENANT_A, async (c) => (await c.query(q)).rows);
    expect(a).toEqual([{ members: 1, enrolled: 0 }]);
    const none = await asRole('app_dashboard', null, async (c) => (await c.query(q)).rows);
    expect(none).toEqual([{ members: 0, enrolled: 0 }]);
    for (const role of ['app_identity', 'app_agent_visitor'] as const)
      await expect(asRole(role, TENANT_B, (c) => c.query(q))).rejects.toThrow(/permission denied/);
  });

  it('user_mfa_required_by() lists the requiring workspaces, for the identity zone only', async () => {
    await owner.query(`update tenants set mfa_required = (id = $1)`, [TENANT_B]);
    const q = `select tenant_id from user_mfa_required_by($1)`;
    const b = await asRole('app_identity', null, async (c) => (await c.query(q, [ownerB])).rows);
    expect(b).toEqual([{ tenant_id: TENANT_B }]);
    const a = await asRole('app_identity', null, async (c) => (await c.query(q, [ownerA])).rows);
    expect(a).toEqual([]);
    await expect(asRole('app_dashboard', TENANT_B, (c) => c.query(q, [ownerB]))).rejects.toThrow(
      /permission denied/,
    );
    await owner.query(`update tenants set mfa_required = false`);
  });

  it('a reauth link needs a session, and a sign-in link must not have one', async () => {
    const s = await owner.query(
      `insert into sessions (user_id, token_hash, auth_method, expires_at)
       values ($1, sha256(random()::text::bytea), 'magic_link', now() + interval '1 day') returning id`,
      [ownerB],
    );
    const link = (purpose: string, session: string | null) =>
      owner.query(
        `insert into magic_links (email, token_hash, expires_at, purpose, session_id)
         values ('x@y.test', sha256(random()::text::bytea), now() + interval '15 minutes', $1, $2)`,
        [purpose, session],
      );
    await expect(link('reauth', null)).rejects.toThrow(/magic_links_session_ck/);
    await expect(link('sign_in', s.rows[0].id)).rejects.toThrow(/magic_links_session_ck/);
    await expect(link('reset', null)).rejects.toThrow(/magic_links_purpose_ck/);
    await expect(link('reauth', s.rows[0].id)).resolves.toBeDefined();
    await owner.query(`delete from magic_links where session_id = $1`, [s.rows[0].id]);
    await owner.query(`delete from sessions where id = $1`, [s.rows[0].id]);
  });
});

describe('boundary rules (FEAT-054)', () => {
  const USER = '00000000-0000-4000-8000-0000000000ab';
  const insert = (c: pg.Client, tenantId: string, version: number, extra = '') =>
    c.query(
      `insert into boundary_rules (tenant_id, version, created_by${extra ? ', forbidden_commitments' : ''})
       values ($1, $2, $3${extra ? `, ${extra}` : ''})`,
      [tenantId, version, USER],
    );

  it("tenant B can't read or insert tenant A's rules", async () => {
    await insert(owner, TENANT_A, 1);
    try {
      await asRole('app_dashboard', TENANT_B, async (c) => {
        expect((await c.query(`select * from boundary_rules`)).rows).toEqual([]);
        await expect(insert(c, TENANT_A, 2)).rejects.toThrow(/row-level security/);
      });
      const visitorB = await asRole(
        'app_agent_visitor',
        TENANT_B,
        async (c) => (await c.query(`select * from boundary_rules`)).rows,
      );
      expect(visitorB).toEqual([]);
      const visitorA = await asRole(
        'app_agent_visitor',
        TENANT_A,
        async (c) => (await c.query(`select version from boundary_rules`)).rows,
      );
      expect(visitorA).toEqual([{ version: 1 }]);
    } finally {
      await owner.query(`delete from boundary_rules`);
    }
  });

  it('the dashboard inserts versions but never updates or deletes them; the visitor only reads', async () => {
    await asRole('app_dashboard', TENANT_A, async (c) => {
      await insert(c, TENANT_A, 1);
      await c.query('savepoint s');
      await expect(c.query(`update boundary_rules set max_discount_pct = 5`)).rejects.toThrow(
        /permission denied/,
      );
      await c.query('rollback to savepoint s');
      await expect(c.query(`delete from boundary_rules`)).rejects.toThrow(/permission denied/);
    });
    await expect(
      asRole('app_agent_visitor', TENANT_A, (c) => insert(c, TENANT_A, 1)),
    ).rejects.toThrow(/permission denied/);
  });

  it('the checks refuse a missing locked commitment, an unknown key, 101% and a duplicate version', async () => {
    try {
      await expect(insert(owner, TENANT_A, 1, `'{refund,medical_advice}'`)).rejects.toThrow(
        /boundary_rules_commitments_ck/,
      );
      await expect(
        insert(owner, TENANT_A, 1, `'{legal_advice,medical_advice,free_cake}'`),
      ).rejects.toThrow(/boundary_rules_commitments_ck/);
      await expect(
        owner.query(
          `insert into boundary_rules (tenant_id, version, created_by, max_discount_pct) values ($1, 1, $2, 101)`,
          [TENANT_A, USER],
        ),
      ).rejects.toThrow(/boundary_rules_discount_ck/);
      await expect(insert(owner, TENANT_A, 0)).rejects.toThrow(/boundary_rules_version_ck/);
      await insert(owner, TENANT_A, 1, `'{legal_advice,medical_advice}'`);
      await expect(insert(owner, TENANT_A, 1)).rejects.toThrow(
        /boundary_rules_tenant_id_version_pk/,
      );
    } finally {
      await owner.query(`delete from boundary_rules`);
    }
  });
});

describe('onboarding progress (FEAT-035)', () => {
  it("tenant B can't read, update or insert tenant A's progress", async () => {
    await asRole('app_dashboard', TENANT_B, async (c) => {
      expect(
        (await c.query(`select tenant_id from onboarding_progress`)).rows.map((r) => r.tenant_id),
      ).toEqual([TENANT_B]);
      const upd = await c.query(
        `update onboarding_progress set current_step = 'review' where tenant_id = $1`,
        [TENANT_A],
      );
      expect(upd.rowCount).toBe(0);
      await expect(
        c.query(`insert into onboarding_progress (tenant_id) values ($1)`, [TENANT_A]),
      ).rejects.toThrow(/row-level security/);
    });
    const a = await owner.query(
      `select current_step from onboarding_progress where tenant_id = $1`,
      [TENANT_A],
    );
    expect(a.rows).toEqual([{ current_step: 'go_live' }]);
  });

  it('the dashboard updates its own row but never deletes; the visitor has no access', async () => {
    await asRole('app_dashboard', TENANT_A, async (c) => {
      const upd = await c.query(`update onboarding_progress set steps = '{"sources":"skipped"}'`);
      expect(upd.rowCount).toBe(1);
      await c.query('savepoint s');
      await expect(c.query(`delete from onboarding_progress`)).rejects.toThrow(/permission denied/);
      await c.query('rollback to savepoint s');
      await expect(c.query(`update onboarding_progress set current_step = 'nope'`)).rejects.toThrow(
        /onboarding_progress_step_ck/,
      );
    });
    await expect(
      asRole('app_agent_visitor', TENANT_A, (c) => c.query(`select * from onboarding_progress`)),
    ).rejects.toThrow(/permission denied/);
  });

  it('the 0039 backfill marks a tenant that was already live as live', async () => {
    const migration = readFileSync(
      new URL('../drizzle/0039_onboarding_progress.sql', import.meta.url),
      'utf8',
    );
    const backfill = migration.slice(migration.indexOf('INSERT INTO onboarding_progress'));
    const before = await owner.query(`select * from onboarding_progress where tenant_id = $1`, [
      TENANT_A,
    ]);
    await owner.query(`delete from onboarding_progress where tenant_id = $1`, [TENANT_A]);
    try {
      await owner.query(backfill);
      const { rows } = await owner.query(
        `select p.current_step, p.first_live_at = c.state_changed_at as same
         from onboarding_progress p join channel_connections c
           on c.tenant_id = p.tenant_id and c.kind = 'widget'
         where p.tenant_id = $1`,
        [TENANT_A],
      );
      expect(rows).toEqual([{ current_step: 'go_live', same: true }]);
    } finally {
      const b = before.rows[0];
      await owner.query(
        `update onboarding_progress set current_step = $2, steps = $3, first_live_at = $4
         where tenant_id = $1`,
        [TENANT_A, b.current_step, b.steps, b.first_live_at],
      );
    }
  });
});

// ---- FEAT-007: invitations, approval rights and the workspaces function (§4; AC-8) ------

describe('team and invitations (FEAT-007)', () => {
  let ownerA: string;
  let ownerB: string;
  let inviteA: string;

  const insertInvite = (c: pg.Client, tenantId: string, invitedBy: string, email: string) =>
    c.query<{ id: string }>(
      `insert into invitations (tenant_id, email, role, invited_by, token_hash, expires_at)
       values ($1, $2, 'agent', $3, decode(md5(random()::text), 'hex'), now() + interval '7 days') returning id`,
      [tenantId, email, invitedBy],
    );

  beforeAll(async () => {
    const ids = await owner.query<{ email: string; id: string }>(
      `select email, id from users where email in ('owner@kaki-bakery.test', 'owner@second-tenant.test')`,
    );
    ownerA = ids.rows.find((r) => r.email === 'owner@kaki-bakery.test')!.id;
    ownerB = ids.rows.find((r) => r.email === 'owner@second-tenant.test')!.id;
    inviteA = (await insertInvite(owner, TENANT_A, ownerA, 'staff@a.test')).rows[0]!.id;
  });

  afterAll(async () => {
    await owner.query(`delete from invitations`);
    await owner.query(`delete from memberships where user_id = $1 and tenant_id = $2`, [
      ownerB,
      TENANT_A,
    ]);
  });

  it("tenant B's identity context can't insert or update A's invitations", async () => {
    await asRole('app_identity', TENANT_B, (c) => insertInvite(c, TENANT_B, ownerB, 'x@b.test'));
    await expect(
      asRole('app_identity', TENANT_B, (c) => insertInvite(c, TENANT_A, ownerB, 'x@a.test')),
    ).rejects.toThrow(/row-level security/);
    const updated = await asRole('app_identity', TENANT_B, (c) =>
      c.query(`update invitations set revoked_at = now() where id = $1`, [inviteA]),
    );
    expect(updated.rowCount).toBe(0);
    const deleted = await asRole('app_identity', TENANT_B, (c) =>
      c.query(`delete from invitations where id = $1`, [inviteA]),
    );
    expect(deleted.rowCount).toBe(0);
  });

  it('the identity zone finds an invitation before tenant context; other zones read nothing', async () => {
    const found = await asRole(
      'app_identity',
      null,
      async (c) => (await c.query(`select id from invitations where id = $1`, [inviteA])).rows,
    );
    expect(found).toEqual([{ id: inviteA }]);
    for (const role of ['app_dashboard', 'app_agent_visitor', 'app_outbox'] as const) {
      await expect(
        asRole(role, TENANT_A, (c) => c.query(`select * from invitations`)),
      ).rejects.toThrow(/permission denied/);
    }
  });

  it('one live invitation per address and tenant', async () => {
    await expect(
      asRole('app_identity', TENANT_A, (c) => insertInvite(c, TENANT_A, ownerA, 'staff@a.test')),
    ).rejects.toThrow(/invitations_live_email_uq/);
  });

  it('approval rights only on an agent, updated in the current tenant only', async () => {
    await expect(
      owner.query(`update memberships set approval_rights = true where user_id = $1`, [ownerA]),
    ).rejects.toThrow(/memberships_rights_ck/);
    const crossTenant = await asRole('app_identity', TENANT_B, (c) =>
      c.query(`update memberships set status = 'deactivated' where user_id = $1`, [ownerA]),
    );
    expect(crossTenant.rowCount).toBe(0);
    await expect(
      asRole('app_dashboard', TENANT_A, (c) =>
        c.query(`update memberships set status = 'deactivated' where user_id = $1`, [ownerA]),
      ),
    ).rejects.toThrow(/permission denied/);
  });

  it("user_workspaces returns only the user's active memberships, with names across tenants", async () => {
    await owner.query(
      `insert into memberships (tenant_id, user_id, role) values ($1, $2, 'agent')`,
      [TENANT_A, ownerB],
    );
    const rows = await asRole(
      'app_identity',
      TENANT_B,
      async (c) =>
        (await c.query(`select tenant_id, role from user_workspaces($1) order by role`, [ownerB]))
          .rows,
    );
    expect(rows).toEqual([
      { tenant_id: TENANT_A, role: 'agent' },
      { tenant_id: TENANT_B, role: 'owner' },
    ]);
    const names = await asRole(
      'app_identity',
      null,
      async (c) => (await c.query(`select name from user_workspaces($1)`, [ownerB])).rows,
    );
    expect(names.every((r) => typeof r.name === 'string' && r.name.length > 0)).toBe(true);
    await owner.query(
      `update memberships set status = 'deactivated' where tenant_id = $1 and user_id = $2`,
      [TENANT_A, ownerB],
    );
    const after = await asRole(
      'app_identity',
      null,
      async (c) => (await c.query(`select tenant_id from user_workspaces($1)`, [ownerB])).rows,
    );
    expect(after).toEqual([{ tenant_id: TENANT_B }]);
    for (const role of ['app_dashboard', 'app_agent_visitor'] as const) {
      await expect(
        asRole(role, TENANT_A, (c) => c.query(`select * from user_workspaces($1)`, [ownerA])),
      ).rejects.toThrow(/permission denied/);
    }
  });
});

describe('my account (FEAT-008)', () => {
  async function user(email: string) {
    return (await owner.query(`insert into users (email) values ($1) returning id`, [email]))
      .rows[0].id as string;
  }

  it('a display name is 1 to 60 characters', async () => {
    const id = await user('name-check@example.test');
    await owner.query(`update users set display_name = $2 where id = $1`, [id, 'x'.repeat(60)]);
    await expect(
      owner.query(`update users set display_name = $2 where id = $1`, [id, 'x'.repeat(61)]),
    ).rejects.toThrow(/users_display_name_ck/);
    await expect(
      owner.query(`update users set display_name = '' where id = $1`, [id]),
    ).rejects.toThrow(/users_display_name_ck/);
  });

  it('a user has one live email change at a time', async () => {
    const id = await user('one-live@example.test');
    const insert = (n: number) =>
      owner.query(
        `insert into email_changes (user_id, old_email, new_email, token_hash, expires_at)
         values ($1, 'one-live@example.test', $2, $3, now() + interval '1 day') returning id`,
        [id, `new${n}@example.test`, Buffer.from(`hash-${n}-${id}`)],
      );
    const first = (await insert(1)).rows[0].id;
    await expect(insert(2)).rejects.toThrow(/email_changes_live_user_uq/);
    await owner.query(`update email_changes set cancelled_at = now() where id = $1`, [first]);
    await insert(3);
  });

  it('only the identity zone can read users and email changes', async () => {
    for (const role of ['app_dashboard', 'app_agent_visitor'] as const) {
      for (const table of ['users', 'email_changes']) {
        await expect(
          asRole(role, TENANT_A, (c) => c.query(`select * from ${table}`)),
        ).rejects.toThrow(/permission denied/);
      }
    }
    const rows = await asRole('app_identity', null, async (c) => {
      await c.query(`select id, display_name from users limit 1`);
      return (await c.query(`select id from email_changes`)).rows;
    });
    expect(rows.length).toBeGreaterThan(0);
  });
});

// ---- FEAT-042: inbox lifecycle (FEAT-042 §4; AC-5, AC-6, AC-9) ---------------------------

describe('inbox lifecycle (FEAT-042)', () => {
  /** Inserts a widget conversation; `sql` maps extra columns to SQL expressions. */
  const conversation = async (t: string, sql: Record<string, string> = {}) => {
    const cols = Object.keys(sql);
    const r = await owner.query<{ id: string }>(
      `insert into conversations (tenant_id, channel, visitor_id${cols.map((c) => ', ' + c).join('')})
       values ($1, 'widget', gen_random_uuid()${cols.map((c) => ', ' + sql[c]).join('')}) returning id`,
      [t],
    );
    return r.rows[0]!.id;
  };
  const queuedFor = (c: pg.Client, id: string) =>
    c
      .query<{
        n: number;
      }>(
        `select count(*)::int as n from outbox where group_key = $1 and payload ->> 'kind' = 'auto_close'`,
        [id],
      )
      .then((r) => r.rows[0]!.n);

  it('a closed conversation needs a close time and reason, and only known states', async () => {
    await expect(
      owner.query(
        `insert into conversations (tenant_id, channel, visitor_id, status) values ($1, 'widget', gen_random_uuid(), 'closed')`,
        [TENANT_A],
      ),
    ).rejects.toThrow(/conversations_closed_ck/);
    await expect(
      owner.query(
        `insert into conversations (tenant_id, channel, visitor_id, status) values ($1, 'widget', gen_random_uuid(), 'paused')`,
        [TENANT_A],
      ),
    ).rejects.toThrow(/conversations_status_ck/);
    await expect(
      owner.query(
        `insert into conversations (tenant_id, channel, visitor_id, closed_at, close_reason) values ($1, 'widget', gen_random_uuid(), now(), 'staff')`,
        [TENANT_A],
      ),
    ).rejects.toThrow(/conversations_closed_ck/);
    await owner.query(
      `insert into conversations (tenant_id, channel, visitor_id, status, closed_at, close_reason)
       values ($1, 'widget', gen_random_uuid(), 'closed', now(), 'staff')`,
      [TENANT_A],
    );
  });

  it('an agent reply stores only known task kinds', async () => {
    const id = await conversation(TENANT_A);
    await expect(
      owner.query(
        `insert into messages (tenant_id, conversation_id, author, body, task_kinds) values ($1, $2, 'agent', 'x', '{answer,dance}')`,
        [TENANT_A, id],
      ),
    ).rejects.toThrow(/messages_task_kinds_ck/);
    await owner.query(
      `insert into messages (tenant_id, conversation_id, author, body, task_kinds) values ($1, $2, 'agent', 'x', '{answer,capture_lead}')`,
      [TENANT_A, id],
    );
  });

  // FEAT-043 D5 changed this by design: the dashboard writes staff messages, so it may now move
  // last_message_at (staff replies count as activity for auto-close); the rest stays refused.
  it('the dashboard zone can update the lifecycle columns and last_message_at only', async () => {
    const id = await conversation(TENANT_A);
    const rows = await asRole('app_dashboard', TENANT_A, async (c) => {
      await c.query(
        `update conversations set status = 'closed', version = version + 1, closed_at = now(), close_reason = 'staff' where id = $1`,
        [id],
      );
      return (await c.query(`select status, version from conversations where id = $1`, [id])).rows;
    });
    expect(rows).toEqual([{ status: 'closed', version: 1 }]);
    const moved = await asRole('app_dashboard', TENANT_A, (c) =>
      c.query(`update conversations set last_message_at = now() where id = $1`, [id]),
    );
    expect(moved.rowCount).toBe(1);
    for (const set of [`flag_reasons = '{abuse}'`, `auto_close_queued_at = now()`])
      await expect(
        asRole('app_dashboard', TENANT_A, (c) =>
          c.query(`update conversations set ${set} where id = $1`, [id]),
        ),
      ).rejects.toThrow(/permission denied/);
    // Tenant B's dashboard can't touch tenant A's conversation.
    const other = await asRole('app_dashboard', TENANT_B, (c) =>
      c.query(`update conversations set version = version + 1 where id = $1`, [id]),
    );
    expect(other.rowCount).toBe(0);
  });

  it('the visitor zone can write the lifecycle columns', async () => {
    const id = await conversation(TENANT_A);
    const out = await asRole('app_agent_visitor', TENANT_A, (c) =>
      c.query(
        `update conversations set status = 'closed', version = version + 1, closed_at = now(), close_reason = 'visitor' where id = $1`,
        [id],
      ),
    );
    expect(out.rowCount).toBe(1);
  });

  it('inbox_queue_auto_close queues each idle conversation once per idle period', async () => {
    const idle = await conversation(TENANT_A, { last_message_at: `now() - interval '31 minutes'` });
    const fresh = await conversation(TENANT_A, {
      last_message_at: `now() - interval '29 minutes'`,
    });
    const closed = await owner.query<{ id: string }>(
      `insert into conversations (tenant_id, channel, visitor_id, status, closed_at, close_reason, last_message_at)
       values ($1, 'widget', gen_random_uuid(), 'closed', now(), 'staff', now() - interval '2 hours') returning id`,
      [TENANT_B],
    );
    const counts = await asRole('app_outbox', null, async (c) => {
      await c.query(`select * from inbox_queue_auto_close()`);
      const first = [
        await queuedFor(c, idle),
        await queuedFor(c, fresh),
        await queuedFor(c, closed.rows[0]!.id),
      ];
      const payload = (
        await c.query(`select tenant_id, topic, payload from outbox where group_key = $1`, [idle])
      ).rows;
      await c.query(`select * from inbox_queue_auto_close()`);
      const second = await queuedFor(c, idle);
      return { first, payload, second };
    });
    expect(counts.first).toEqual([1, 0, 0]);
    expect(counts.second).toBe(1);
    expect(counts.payload).toEqual([
      {
        tenant_id: TENANT_A,
        topic: 'conversation-turns',
        payload: { kind: 'auto_close', tenantId: TENANT_A, conversationId: idle },
      },
    ]);
  });

  it('a conversation queued before its latest message is due again once idle', async () => {
    const id = await conversation(TENANT_A, {
      last_message_at: `now() - interval '40 minutes'`,
      auto_close_queued_at: `now() - interval '50 minutes'`,
    });
    const already = await conversation(TENANT_A, {
      last_message_at: `now() - interval '50 minutes'`,
      auto_close_queued_at: `now() - interval '40 minutes'`,
    });
    const n = await asRole('app_outbox', null, async (c) => {
      await c.query(`select * from inbox_queue_auto_close()`);
      return [await queuedFor(c, id), await queuedFor(c, already)];
    });
    expect(n).toEqual([1, 0]);
  });

  it('only the outbox zone can run the auto-close scan, and its owner cannot sign in', async () => {
    for (const role of [
      'app_agent_visitor',
      'app_dashboard',
      'app_identity',
      'app_ingest',
    ] as const)
      await expect(
        asRole(role, TENANT_A, (c) => c.query(`select * from inbox_queue_auto_close()`)),
      ).rejects.toThrow(/permission denied/);
    const login = await owner.query(
      `select rolcanlogin from pg_roles where rolname = 'kaki_inbox_timer'`,
    );
    expect(login.rows).toEqual([{ rolcanlogin: false }]);
  });
});

// ---- FEAT-043: takeover (FEAT-043 §4; AC-9) ---------------------------------------------

describe('conversation owners and staff messages (FEAT-043)', () => {
  const conversation = async (t: string) =>
    (
      await owner.query<{ id: string }>(
        `insert into conversations (tenant_id, channel, visitor_id) values ($1, 'widget', gen_random_uuid()) returning id`,
        [t],
      )
    ).rows[0]!.id;
  const user = '33333333-3333-4333-8333-333333333333';

  it("tenant B sees, takes and deletes nothing of tenant A's owners", async () => {
    const id = await conversation(TENANT_A);
    await owner.query(
      `insert into conversation_owners (tenant_id, conversation_id, user_id, visitor_name) values ($1, $2, $3, 'Mei Ling')`,
      [TENANT_A, id, user],
    );
    try {
      for (const role of ['app_dashboard', 'app_agent_visitor'] as const) {
        const seen = await asRole(role, TENANT_B, async (c) => ({
          rows: (
            await c.query(`select * from conversation_owners where conversation_id = $1`, [id])
          ).rows,
          deleted: (
            await c.query(`delete from conversation_owners where conversation_id = $1`, [id])
          ).rowCount,
        }));
        expect(seen).toEqual({ rows: [], deleted: 0 });
        const own = await asRole(
          role,
          TENANT_A,
          async (c) =>
            (
              await c.query(`select user_id from conversation_owners where conversation_id = $1`, [
                id,
              ])
            ).rows,
        );
        expect(own).toEqual([{ user_id: user }]);
      }
      await expect(
        asRole('app_dashboard', TENANT_B, (c) =>
          c.query(
            `insert into conversation_owners (tenant_id, conversation_id, user_id) values ($1, $2, $3)`,
            [TENANT_A, id, user],
          ),
        ),
      ).rejects.toThrow(/row-level security/);
      // The visitor zone reads and deletes owners but never writes one.
      await expect(
        asRole('app_agent_visitor', TENANT_A, (c) =>
          c.query(`update conversation_owners set user_id = $2 where conversation_id = $1`, [
            id,
            user,
          ]),
        ),
      ).rejects.toThrow(/permission denied/);
    } finally {
      await owner.query(`delete from conversation_owners where conversation_id = $1`, [id]);
    }
  });

  it('one owner per conversation: a second insert does nothing', async () => {
    const id = await conversation(TENANT_A);
    const counts = await asRole('app_dashboard', TENANT_A, async (c) => {
      const ins = (u: string) =>
        c.query(
          `insert into conversation_owners (tenant_id, conversation_id, user_id) values ($1, $2, $3)
           on conflict do nothing`,
          [TENANT_A, id, u],
        );
      return [(await ins(user)).rowCount, (await ins(TENANT_B)).rowCount];
    });
    expect(counts).toEqual([1, 0]);
  });

  it('the dashboard zone inserts staff and system messages only', async () => {
    const id = await conversation(TENANT_A);
    const insert = (author: string) =>
      asRole('app_dashboard', TENANT_A, (c) =>
        c.query(
          `insert into messages (tenant_id, conversation_id, author, body, author_user_id, author_name)
           values ($1, $2, $3, 'On it', $4, 'Mei Ling')`,
          [TENANT_A, id, author, author === 'staff' || author === 'system' ? user : null],
        ),
      );
    await expect(insert('staff')).resolves.toMatchObject({ rowCount: 1 });
    await expect(insert('system')).resolves.toMatchObject({ rowCount: 1 });
    await expect(insert('visitor')).rejects.toThrow(/row-level security/);
    await expect(insert('agent')).rejects.toThrow(/row-level security/);
    // Never into another tenant's conversation.
    await expect(
      asRole('app_dashboard', TENANT_B, (c) =>
        c.query(
          `insert into messages (tenant_id, conversation_id, author, body) values ($1, $2, 'staff', 'x')`,
          [TENANT_A, id],
        ),
      ),
    ).rejects.toThrow(/row-level security/);
  });

  it('a staff author ID only on staff and system rows; notices take the four kinds', async () => {
    const id = await conversation(TENANT_A);
    await expect(
      owner.query(
        `insert into messages (tenant_id, conversation_id, author, body, author_user_id) values ($1, $2, 'visitor', 'x', $3)`,
        [TENANT_A, id, user],
      ),
    ).rejects.toThrow(/messages_staff_author_ck/);
    const notice = (kind: string) =>
      owner.query(
        `insert into messages (tenant_id, conversation_id, author, body, notice, notice_kind, author_user_id)
         values ($1, $2, 'system', '', 'Mei Ling joined the chat.', $3, $4)`,
        [TENANT_A, id, kind, user],
      );
    await expect(notice('staff_joined')).resolves.toBeTruthy();
    await expect(notice('staff_left')).resolves.toBeTruthy();
    await expect(notice('staff_typing')).rejects.toThrow(/messages_notice_ck/);
  });
});

// ---- FEAT-052: notification preferences and alerts (FEAT-052 §4; AC-9) ---------------------

describe('notification prefs and notifications (FEAT-052)', () => {
  let ownerA: string;
  let ownerB: string;

  const insertAlert = (c: pg.Client, tenantId: string, userId: string, key: string) =>
    c.query<{ id: string }>(
      `insert into notifications (tenant_id, user_id, kind, subject_type, subject_id, dedupe_key)
       values ($1, $2, 'escalation', 'conversation', gen_random_uuid(), $3) returning id`,
      [tenantId, userId, key],
    );

  beforeAll(async () => {
    const ids = await owner.query<{ email: string; id: string }>(
      `select email, id from users where email in ('owner@kaki-bakery.test', 'owner@second-tenant.test')`,
    );
    ownerA = ids.rows.find((r) => r.email === 'owner@kaki-bakery.test')!.id;
    ownerB = ids.rows.find((r) => r.email === 'owner@second-tenant.test')!.id;
    await owner.query(`insert into notification_prefs (tenant_id, user_id) values ($1, $2)`, [
      TENANT_A,
      ownerA,
    ]);
    await insertAlert(owner, TENANT_A, ownerA, 'a-1');
  });

  afterAll(async () => {
    await owner.query(`delete from notifications`);
    await owner.query(`delete from notification_prefs`);
  });

  it("tenant B reads, writes and cancels nothing of tenant A's", async () => {
    for (const role of ['app_dashboard', 'app_agent_visitor'] as const) {
      const seen = await asRole(role, TENANT_B, async (c) => ({
        alerts: (await c.query(`select id from notifications`)).rows,
        cancelled: (await c.query(`update notifications set status = 'cancelled'`)).rowCount,
      }));
      expect(seen).toEqual({ alerts: [], cancelled: 0 });
      await expect(
        asRole(role, TENANT_B, (c) => insertAlert(c, TENANT_A, ownerA, 'x')),
      ).rejects.toThrow(/row-level security/);
    }
    const prefs = await asRole('app_dashboard', TENANT_B, async (c) => ({
      rows: (await c.query(`select * from notification_prefs`)).rows,
      updated: (await c.query(`update notification_prefs set quiet_enabled = false`)).rowCount,
    }));
    expect(prefs).toEqual({ rows: [], updated: 0 });
    await expect(
      asRole('app_dashboard', TENANT_B, (c) =>
        c.query(`insert into notification_prefs (tenant_id, user_id) values ($1, $2)`, [
          TENANT_A,
          ownerB,
        ]),
      ),
    ).rejects.toThrow(/row-level security/);
    const own = await asRole(
      'app_dashboard',
      TENANT_A,
      async (c) => (await c.query(`select user_id from notification_prefs`)).rows,
    );
    expect(own).toEqual([{ user_id: ownerA }]);
  });

  it('producers change only the status; the dashboard never rewrites kind or recipient', async () => {
    await expect(
      asRole('app_dashboard', TENANT_A, (c) => c.query(`update notifications set kind = 'test'`)),
    ).rejects.toThrow(/permission denied/);
    await expect(
      asRole('app_agent_visitor', TENANT_A, (c) =>
        c.query(`update notifications set user_id = $1`, [ownerB]),
      ),
    ).rejects.toThrow(/permission denied/);
    await expect(
      asRole('app_dashboard', TENANT_A, (c) => c.query(`delete from notifications`)),
    ).rejects.toThrow(/permission denied/);
    const cancelled = await asRole('app_dashboard', TENANT_A, async (c) => {
      return (await c.query(`update notifications set status = 'cancelled'`)).rowCount;
    });
    expect(cancelled).toBe(1);
  });

  it('the identity zone scans due alerts across tenants but writes only in its tenant', async () => {
    await insertAlert(owner, TENANT_B, ownerB, 'b-1');
    const due = await asRole('app_identity', null, async (c) =>
      (
        await c.query<{ tenant_id: string }>(
          `select distinct tenant_id from notifications where status in ('pending', 'held') order by 1`,
        )
      ).rows.map((r) => r.tenant_id),
    );
    expect(due).toEqual([TENANT_A, TENANT_B].sort());
    const crossTenant = await asRole('app_identity', TENANT_B, (c) =>
      c.query(`update notifications set status = 'sent' where tenant_id = $1`, [TENANT_A]),
    );
    expect(crossTenant.rowCount).toBe(0);
    const purged = await asRole('app_identity', TENANT_B, (c) =>
      c.query(`delete from notifications where tenant_id = $1`, [TENANT_A]),
    );
    expect(purged.rowCount).toBe(0);
    // The outbox zone (the health job's channel_degraded alert, FEAT-037 §5.5) inserts and
    // cancels in its own tenant only, and never deletes.
    const outboxSeen = await asRole('app_outbox', TENANT_B, async (c) => ({
      rows: (await c.query(`select tenant_id from notifications where tenant_id = $1`, [TENANT_A]))
        .rowCount,
      cancelled: (
        await c.query(`update notifications set status = 'cancelled' where tenant_id = $1`, [
          TENANT_A,
        ])
      ).rowCount,
    }));
    expect(outboxSeen).toEqual({ rows: 0, cancelled: 0 });
    await expect(
      asRole('app_outbox', TENANT_A, (c) => c.query(`delete from notifications`)),
    ).rejects.toThrow(/permission denied/);
  });

  it('checks: one alert per recipient and dedupe key, no muted unknowns, distinct quiet bounds', async () => {
    await expect(insertAlert(owner, TENANT_A, ownerA, 'a-1')).rejects.toThrow(
      /notifications_dedupe_uq/,
    );
    await expect(
      owner.query(
        `update notification_prefs set email_muted = '{marketing}' where tenant_id = $1`,
        [TENANT_A],
      ),
    ).rejects.toThrow(/notification_prefs_muted_ck/);
    await expect(
      owner.query(
        `update notification_prefs set quiet_start = 480, quiet_end = 480 where tenant_id = $1`,
        [TENANT_A],
      ),
    ).rejects.toThrow(/notification_prefs_quiet_ck/);
    await expect(
      owner.query(`update notifications set status = 'skipped' where tenant_id = $1`, [TENANT_A]),
    ).rejects.toThrow(/notifications_skip_ck/);
    // An alert only for a member of that business.
    await expect(insertAlert(owner, TENANT_A, ownerB, 'a-2')).rejects.toThrow(/foreign key/);
  });
});

describe('escalations and routing (FEAT-044)', () => {
  const conversation = async (t: string) =>
    (
      await owner.query<{ id: string }>(
        `insert into conversations (tenant_id, channel, visitor_id, status) values ($1, 'widget', gen_random_uuid(), 'escalated') returning id`,
        [t],
      )
    ).rows[0]!.id;
  const escalate = (c: pg.Client, tenantId: string, conversationId: string) =>
    c.query(
      `insert into escalations (tenant_id, conversation_id, source, urgent, after_hours) values ($1, $2, 'visitor_button', true, false)`,
      [tenantId, conversationId],
    );
  let deactivated: string;

  beforeAll(async () => {
    deactivated = (
      await owner.query<{ id: string }>(
        `insert into users (email) values ('gone@kaki-bakery.test') returning id`,
      )
    ).rows[0]!.id;
    await owner.query(
      `insert into memberships (tenant_id, user_id, role, status) values ($1, $2, 'agent', 'deactivated')`,
      [TENANT_A, deactivated],
    );
  });

  afterAll(async () => {
    await owner.query(`delete from escalations`);
    await owner.query(`delete from escalation_routing`);
    await owner.query(`delete from memberships where user_id = $1`, [deactivated]);
    await owner.query(`delete from users where id = $1`, [deactivated]);
  });

  it("tenant B sees, writes and resolves nothing of tenant A's", async () => {
    const id = await conversation(TENANT_A);
    await escalate(owner, TENANT_A, id);
    await owner.query(`insert into escalation_routing (tenant_id) values ($1)`, [TENANT_A]);
    for (const role of ['app_dashboard', 'app_agent_visitor'] as const) {
      const seen = await asRole(role, TENANT_B, async (c) => ({
        escalations: (await c.query(`select id from escalations`)).rows,
        routing: (await c.query(`select tenant_id from escalation_routing`)).rows,
        resolved: (
          await c.query(
            `update escalations set resolved_at = now(), resolution = 'closed' where conversation_id = $1`,
            [id],
          )
        ).rowCount,
      }));
      expect(seen).toEqual({ escalations: [], routing: [], resolved: 0 });
      // Only the visitor zone opens escalations; the dashboard has no insert at all.
      await expect(asRole(role, TENANT_B, (c) => escalate(c, TENANT_A, id))).rejects.toThrow(
        role === 'app_agent_visitor' ? /row-level security/ : /permission denied/,
      );
      await expect(
        asRole(role, TENANT_B, (c) =>
          c.query(`insert into escalation_routing (tenant_id) values ($1)`, [TENANT_A]),
        ),
      ).rejects.toThrow(/row-level security/);
      const own = await asRole(
        role,
        TENANT_A,
        async (c) => (await c.query(`select conversation_id from escalations`)).rows,
      );
      expect(own).toEqual([{ conversation_id: id }]);
    }
    // The dashboard resolves but never re-routes; nobody deletes.
    await expect(
      asRole('app_dashboard', TENANT_A, (c) =>
        c.query(`update escalations set assignee_user_id = null`),
      ),
    ).rejects.toThrow(/permission denied/);
    await expect(
      asRole('app_agent_visitor', TENANT_A, (c) => c.query(`delete from escalations`)),
    ).rejects.toThrow(/permission denied/);
    await expect(
      asRole('app_agent_visitor', TENANT_A, (c) =>
        c.query(`update escalation_routing set mode = 'person'`),
      ),
    ).rejects.toThrow(/permission denied/);
  });

  it('one open escalation per conversation; checks hold', async () => {
    const id = await conversation(TENANT_A);
    await escalate(owner, TENANT_A, id);
    await expect(escalate(owner, TENANT_A, id)).rejects.toThrow(/escalations_open_uq/);
    await owner.query(
      `update escalations set resolved_at = now(), resolution = 'claimed' where conversation_id = $1`,
      [id],
    );
    await escalate(owner, TENANT_A, id);
    await expect(
      owner.query(
        `update escalations set resolution = 'claimed' where conversation_id = $1 and resolved_at is null`,
        [id],
      ),
    ).rejects.toThrow(/escalations_resolution_ck/);
    await expect(
      owner.query(
        `insert into escalations (tenant_id, conversation_id, source, urgent, after_hours) values ($1, $2, 'magic', true, false)`,
        [TENANT_A, await conversation(TENANT_A)],
      ),
    ).rejects.toThrow(/escalations_source_ck/);
    await expect(
      owner.query(
        `update escalation_routing set mode = 'person', person_user_id = null where tenant_id = $1`,
        [TENANT_A],
      ),
    ).rejects.toThrow(/escalation_routing_person_ck/);
    await expect(
      owner.query(`update escalation_routing set reminder_minutes = 0 where tenant_id = $1`, [
        TENANT_A,
      ]),
    ).rejects.toThrow(/escalation_routing_minutes_ck/);
    await expect(
      owner.query(
        `insert into messages (tenant_id, conversation_id, author, body, notice, notice_kind) values ($1, $2, 'system', 'x', 'x', 'escalated')`,
        [TENANT_A, id],
      ),
    ).resolves.toBeTruthy();
  });

  it("escalation_candidates() returns the current tenant's active members only", async () => {
    const members = await owner.query<{ user_id: string }>(
      `select user_id from memberships where tenant_id = $1 and status = 'active' order by user_id`,
      [TENANT_A],
    );
    for (const role of ['app_dashboard', 'app_agent_visitor'] as const) {
      const a = await asRole(
        role,
        TENANT_A,
        async (c) =>
          (
            await c.query<{ user_id: string; role: string }>(
              `select * from escalation_candidates()`,
            )
          ).rows,
      );
      expect(a.map((r) => r.user_id)).toEqual(members.rows.map((r) => r.user_id));
      expect(a.map((r) => r.user_id)).not.toContain(deactivated);
      expect(Object.keys(a[0]!).sort()).toEqual(['role', 'user_id']);
      const none = await asRole(
        role,
        null,
        async (c) => (await c.query(`select * from escalation_candidates()`)).rows,
      );
      expect(none).toEqual([]);
    }
    const b = await asRole(
      'app_agent_visitor',
      TENANT_B,
      async (c) =>
        (await c.query<{ user_id: string }>(`select user_id from escalation_candidates()`)).rows,
    );
    expect(b.map((r) => r.user_id)).not.toEqual(
      expect.arrayContaining(members.rows.map((r) => r.user_id)),
    );
    for (const role of ['app_identity', 'app_outbox'] as const) {
      await expect(
        asRole(role, TENANT_A, (c) => c.query(`select * from escalation_candidates()`)),
      ).rejects.toThrow(/permission denied/);
    }
    // The visitor zone still can't read memberships directly.
    await expect(
      asRole('app_agent_visitor', TENANT_A, (c) => c.query(`select * from memberships`)),
    ).rejects.toThrow(/permission denied/);
  });

  it('the reminder queue marks and queues each due escalation once, across tenants', async () => {
    await owner.query(`delete from escalations`);
    const a = await conversation(TENANT_A);
    const b = await conversation(TENANT_B);
    for (const [t, id] of [
      [TENANT_A, a],
      [TENANT_B, b],
    ] as const) {
      await owner.query(
        `insert into escalations (tenant_id, conversation_id, source, urgent, after_hours, next_reminder_at) values ($1, $2, 'visitor_button', true, false, now() - interval '1 minute')`,
        [t, id],
      );
    }
    const first = await asRole('app_outbox', null, async (c) => {
      const r = await c.query(`select * from inbox_queue_escalation_reminders()`);
      await c.query('commit');
      await c.query('begin');
      return r.rows;
    });
    expect(first).toEqual(
      [TENANT_A, TENANT_B].sort().map((tenant_id) => ({ tenant_id, queued: 1 })),
    );
    const again = await asRole(
      'app_outbox',
      null,
      async (c) => (await c.query(`select * from inbox_queue_escalation_reminders()`)).rows,
    );
    expect(again).toEqual([]);
    const jobs = await owner.query(
      `select payload from outbox where payload->>'kind' = 'escalation_reminder' order by tenant_id`,
    );
    expect(jobs.rows.map((r) => r.payload.tenantId)).toEqual([TENANT_A, TENANT_B].sort());
    await expect(
      asRole('app_dashboard', TENANT_A, (c) =>
        c.query(`select * from inbox_queue_escalation_reminders()`),
      ),
    ).rejects.toThrow(/permission denied/);
  });

  it('auto-close skips escalated conversations (D5)', async () => {
    const id = await conversation(TENANT_A);
    await owner.query(
      `update conversations set last_message_at = now() - interval '2 hours' where id = $1`,
      [id],
    );
    await asRole('app_outbox', null, (c) => c.query(`select * from inbox_queue_auto_close()`));
    const row = await owner.query(`select auto_close_queued_at from conversations where id = $1`, [
      id,
    ]);
    expect(row.rows[0].auto_close_queued_at).toBeNull();
  });
});

describe('suggestions (FEAT-045)', () => {
  const thread = async (t: string) => {
    const conversationId = (
      await owner.query<{ id: string }>(
        `insert into conversations (tenant_id, channel, visitor_id, status) values ($1, 'widget', gen_random_uuid(), 'human') returning id`,
        [t],
      )
    ).rows[0]!.id;
    const messageId = (
      await owner.query<{ id: string }>(
        `insert into messages (tenant_id, conversation_id, author, body) values ($1, $2, 'visitor', 'How much is the cake?') returning id`,
        [t, conversationId],
      )
    ).rows[0]!.id;
    return { conversationId, messageId };
  };
  const suggest = (
    c: pg.Client,
    tenantId: string,
    t: { conversationId: string; messageId: string },
  ) =>
    c.query<{ id: string }>(
      `insert into suggestions (tenant_id, conversation_id, for_message_id, requested_by, outcome, body, language)
       values ($1, $2, $3, gen_random_uuid(), 'ready', 'It is $48.', 'en') returning id`,
      [tenantId, t.conversationId, t.messageId],
    );

  afterAll(async () => {
    await owner.query(`delete from suggestions`);
  });

  it("tenant B sees and writes nothing of tenant A's; the visitor zone has no grant", async () => {
    const a = await thread(TENANT_A);
    await suggest(owner, TENANT_A, a);
    const seen = await asRole('app_dashboard', TENANT_B, async (c) => ({
      rows: (await c.query(`select id from suggestions`)).rows,
      updated: (await c.query(`update suggestions set status = 'superseded'`)).rowCount,
    }));
    expect(seen).toEqual({ rows: [], updated: 0 });
    await expect(asRole('app_dashboard', TENANT_B, (c) => suggest(c, TENANT_A, a))).rejects.toThrow(
      /row-level security/,
    );
    const own = await asRole(
      'app_dashboard',
      TENANT_A,
      async (c) => (await c.query(`select conversation_id from suggestions`)).rows,
    );
    expect(own).toEqual([{ conversation_id: a.conversationId }]);
    await expect(
      asRole('app_agent_visitor', TENANT_A, (c) => c.query(`select id from suggestions`)),
    ).rejects.toThrow(/permission denied/);
    await expect(
      asRole('app_dashboard', TENANT_A, (c) => c.query(`update suggestions set body = 'x'`)),
    ).rejects.toThrow(/permission denied/);
    await expect(
      asRole('app_dashboard', TENANT_A, (c) => c.query(`delete from suggestions`)),
    ).rejects.toThrow(/permission denied/);
  });

  it('checks hold; a deleted sent message clears only sent_message_id', async () => {
    const a = await thread(TENANT_A);
    await expect(
      owner.query(
        `insert into suggestions (tenant_id, conversation_id, for_message_id, requested_by, outcome, language)
         values ($1, $2, $3, gen_random_uuid(), 'ready', 'en')`,
        [TENANT_A, a.conversationId, a.messageId],
      ),
    ).rejects.toThrow(/suggestions_body_ck/);
    const id = (await suggest(owner, TENANT_A, a)).rows[0]!.id;
    await expect(
      owner.query(`update suggestions set status = 'sent' where id = $1`, [id]),
    ).rejects.toThrow(/suggestions_used_ck/);
    const sent = (
      await owner.query<{ id: string }>(
        `insert into messages (tenant_id, conversation_id, author, body) values ($1, $2, 'staff', 'It is $48.') returning id`,
        [TENANT_A, a.conversationId],
      )
    ).rows[0]!.id;
    await owner.query(
      `update suggestions set status = 'sent', sent_message_id = $2, used_at = now() where id = $1`,
      [id, sent],
    );
    await owner.query(`delete from messages where id = $1`, [sent]);
    const row = await owner.query(
      `select tenant_id, sent_message_id from suggestions where id = $1`,
      [id],
    );
    expect(row.rows[0]).toEqual({ tenant_id: TENANT_A, sent_message_id: null });
  });

  it('the dashboard updates only fact_ids, only on staff messages', async () => {
    const a = await thread(TENANT_A);
    const n = await asRole(
      'app_dashboard',
      TENANT_A,
      async (c) =>
        (await c.query(`update messages set fact_ids = '{}' where id = $1`, [a.messageId]))
          .rowCount,
    );
    expect(n).toBe(0);
    await expect(
      asRole('app_dashboard', TENANT_A, (c) =>
        c.query(`update messages set body = 'x' where id = $1`, [a.messageId]),
      ),
    ).rejects.toThrow(/permission denied/);
  });

  it('one reply_edit correction per suggestion', async () => {
    const change = JSON.stringify({ kind: 'reply_edit', suggestionId: TENANT_B });
    const insert = () =>
      owner.query(
        `insert into corrections (tenant_id, source_type, proposed_by, proposed_change) values ($1, 'staff_edit', 'staff', $2)`,
        [TENANT_A, change],
      );
    await insert();
    await expect(insert()).rejects.toThrow(/corrections_reply_edit_uq/);
    await owner.query(`delete from corrections where proposed_change->>'kind' = 'reply_edit'`);
  });
});

// ---- FEAT-046: conversation search (FEAT-046 §4, build note B1; AC-3) ---------------------

describe('inbox_search_hits (FEAT-046)', () => {
  it("returns the current tenant's latest matching message per conversation only", async () => {
    const seed = async (t: string, bodies: string[]) => {
      const { rows } = await owner.query<{ id: string }>(
        `insert into conversations (tenant_id, channel, visitor_id) values ($1, 'widget', gen_random_uuid()) returning id`,
        [t],
      );
      const conv = rows[0]!.id;
      for (const body of bodies)
        await owner.query(
          `insert into messages (tenant_id, conversation_id, author, body) values ($1, $2, 'visitor', $3)`,
          [t, conv, body],
        );
      return conv;
    };
    const a = await seed(TENANT_A, ['zebrafind one', 'zebrafind two', 'other']);
    const b = await seed(TENANT_B, ['zebrafind in b']);
    const hits = (role: 'app_dashboard', t: string | null) =>
      asRole(
        role,
        t,
        async (c) =>
          (
            await c.query<{ tenant_id: string; conversation_id: string; body: string }>(
              `select tenant_id, conversation_id, body from inbox_search_hits(array['%ZEBRAFIND%'])`,
            )
          ).rows,
      );
    try {
      expect(await hits('app_dashboard', TENANT_A)).toEqual([
        { tenant_id: TENANT_A, conversation_id: a, body: 'zebrafind two' },
      ]);
      expect(await hits('app_dashboard', TENANT_B)).toEqual([
        { tenant_id: TENANT_B, conversation_id: b, body: 'zebrafind in b' },
      ]);
      expect(await hits('app_dashboard', null)).toEqual([]);
      for (const role of ['app_agent_visitor', 'app_identity', 'app_outbox', 'app_ingest'] as const)
        await expect(
          asRole(role, TENANT_A, (c) => c.query(`select * from inbox_search_hits(array['%a%'])`)),
        ).rejects.toThrow(/permission denied/);
      const login = await owner.query(
        `select rolcanlogin, rolbypassrls from pg_roles where rolname = 'kaki_inbox_search'`,
      );
      expect(login.rows).toEqual([{ rolcanlogin: false, rolbypassrls: false }]);
      // The role reads only the columns search needs.
      const cols = await owner.query<{ column_name: string }>(
        `select column_name from information_schema.column_privileges
         where grantee = 'kaki_inbox_search' and table_name = 'messages' and privilege_type = 'SELECT'
         order by column_name`,
      );
      expect(cols.rows.map((r) => r.column_name)).toEqual([
        'author',
        'body',
        'conversation_id',
        'created_at',
        'id',
        'seq',
        'tenant_id',
      ]);
    } finally {
      await owner.query(`delete from messages where conversation_id = any($1::uuid[])`, [[a, b]]);
      await owner.query(`delete from conversations where id = any($1::uuid[])`, [[a, b]]);
    }
  });
});

describe('contacts, consents, leads and lead settings (FEAT-049)', () => {
  const capture = async (t: string, email: string) => {
    const conversationId = (
      await owner.query<{ id: string }>(
        `insert into conversations (tenant_id, channel, visitor_id) values ($1, 'widget', gen_random_uuid()) returning id`,
        [t],
      )
    ).rows[0]!.id;
    const wordingId = (
      await owner.query<{ id: string }>(
        `insert into wording_versions (tenant_id, kind, seq, content)
         values ($1, 'purpose_statement', coalesce((select max(seq) from wording_versions where tenant_id = $1 and kind = 'purpose_statement'), 0) + 1, '{"en":"To reply."}') returning id`,
        [t],
      )
    ).rows[0]!.id;
    const contactId = (
      await owner.query<{ id: string }>(
        `insert into contacts (tenant_id, name, email, phone) values ($1, 'Mei', $2, null) returning id`,
        [t, email],
      )
    ).rows[0]!.id;
    const consentId = (
      await owner.query<{ id: string }>(
        `insert into consents (tenant_id, contact_id, conversation_id, purpose, decision, wording_id, channel)
         values ($1, $2, $3, 'enquiry', 'agreed', $4, 'widget') returning id`,
        [t, contactId, conversationId, wordingId],
      )
    ).rows[0]!.id;
    await owner.query(
      `insert into leads (tenant_id, contact_id, consent_id, conversation_id) values ($1, $2, $3, $4)`,
      [t, contactId, consentId, conversationId],
    );
    await owner.query(`update conversations set contact_id = $2 where id = $1`, [
      conversationId,
      contactId,
    ]);
    return { conversationId, wordingId, contactId, consentId };
  };

  afterAll(async () => {
    await owner.query(`delete from leads`);
    await owner.query(`delete from consents`);
    await owner.query(`update conversations set contact_id = null`);
    await owner.query(`delete from contacts`);
    await owner.query(`delete from lead_settings`);
  });

  it("tenant B reads and writes none of tenant A's rows, in either zone", async () => {
    const a = await capture(TENANT_A, 'mei@a.test');
    for (const role of ['app_dashboard', 'app_agent_visitor'] as const) {
      const seen = await asRole(role, TENANT_B, async (c) => ({
        contacts: (await c.query(`select id from contacts`)).rows,
        consents: (await c.query(`select id from consents`)).rows,
        leads: (await c.query(`select id from leads`)).rows,
        settings: (await c.query(`select tenant_id from lead_settings`)).rows,
      }));
      expect(seen).toEqual({ contacts: [], consents: [], leads: [], settings: [] });
    }
    const updated = await asRole('app_agent_visitor', TENANT_B, async (c) => ({
      contacts: (await c.query(`update contacts set name = 'x'`)).rowCount,
      leads: (await c.query(`update leads set need = 'x'`)).rowCount,
    }));
    expect(updated).toEqual({ contacts: 0, leads: 0 });
    await expect(
      asRole('app_agent_visitor', TENANT_B, (c) =>
        c.query(`insert into contacts (tenant_id, name) values ($1, 'x')`, [TENANT_A]),
      ),
    ).rejects.toThrow(/row-level security/);
    const own = await asRole(
      'app_dashboard',
      TENANT_A,
      async (c) => (await c.query(`select contact_id from leads`)).rows,
    );
    expect(own).toEqual([{ contact_id: a.contactId }]);
  });

  it('consents are append-only; the dashboard reads but never writes contacts or leads', async () => {
    const a = await capture(TENANT_A, 'ah.kow@a.test');
    for (const sql of [
      `update consents set decision = 'declined'`,
      `delete from consents`,
      `update leads set status = 'won'`,
      `delete from contacts`,
    ])
      await expect(asRole('app_agent_visitor', TENANT_A, (c) => c.query(sql))).rejects.toThrow(
        /permission denied/,
      );
    for (const sql of [
      `insert into contacts (tenant_id, name) values ('${TENANT_A}', 'x')`,
      `update contacts set name = 'x'`,
      `update leads set need = 'x'`,
    ])
      await expect(asRole('app_dashboard', TENANT_A, (c) => c.query(sql))).rejects.toThrow(
        /permission denied/,
      );
    // From FEAT-051 the dashboard may insert consents, but only dashboard withdrawals.
    await expect(
      asRole('app_dashboard', TENANT_A, (c) =>
        c.query(
          `insert into consents (tenant_id, purpose, decision, wording_id, channel) values ($1, 'enquiry', 'agreed', $2, 'widget')`,
          [TENANT_A, a.wordingId],
        ),
      ),
    ).rejects.toThrow(/row-level security/);
    // The visitor role reads lead_settings and may set only consents.contact_id, and from
    // FEAT-039 only on a consent not linked yet (consents_link_once): a linked one is untouched.
    const set = await asRole('app_agent_visitor', TENANT_A, async (c) => ({
      contact: (
        await c.query(`update consents set contact_id = contact_id where id = $1`, [a.consentId])
      ).rowCount,
      settings: (await c.query(`select tenant_id from lead_settings`)).rowCount,
    }));
    expect(set).toEqual({ contact: 0, settings: 0 });
  });

  it('one open lead per contact; checks hold for phone, email, decisions and cards', async () => {
    const a = await capture(TENANT_A, 'one.open@a.test');
    await expect(
      owner.query(`insert into leads (tenant_id, contact_id, consent_id) values ($1, $2, $3)`, [
        TENANT_A,
        a.contactId,
        a.consentId,
      ]),
    ).rejects.toThrow(/leads_one_open_uq/);
    await owner.query(`update leads set status = 'won' where contact_id = $1`, [a.contactId]);
    await owner.query(`insert into leads (tenant_id, contact_id, consent_id) values ($1, $2, $3)`, [
      TENANT_A,
      a.contactId,
      a.consentId,
    ]);
    await expect(
      owner.query(`insert into contacts (tenant_id, phone) values ($1, '91234567')`, [TENANT_A]),
    ).rejects.toThrow(/contacts_phone_ck/);
    await expect(
      owner.query(`insert into contacts (tenant_id, email) values ($1, 'Mei@A.test')`, [TENANT_A]),
    ).rejects.toThrow(/contacts_email_ck/);
    // FEAT-039 D4: contact columns are display values, so two contacts may show one email;
    // identifiers are unique only as verified contact_identities.
    await owner.query(`insert into contacts (tenant_id, email) values ($1, 'one.open@a.test')`, [
      TENANT_A,
    ]);
    await expect(
      owner.query(
        `insert into consents (tenant_id, contact_id, purpose, decision, wording_id, channel)
         values ($1, $2, 'enquiry', 'declined', $3, 'widget')`,
        [TENANT_A, a.contactId, a.wordingId],
      ),
    ).rejects.toThrow(/consents_declined_ck/);
    await expect(
      owner.query(
        `insert into messages (tenant_id, conversation_id, author, body, card) values ($1, $2, 'visitor', 'hi', '{"kind":"consent"}')`,
        [TENANT_A, a.conversationId],
      ),
    ).rejects.toThrow(/messages_card_ck/);
    await expect(
      owner.query(
        `insert into lead_settings (tenant_id, fields, marketing_enabled) values ($1, '[]', true)`,
        [TENANT_A],
      ),
    ).rejects.toThrow(/lead_settings_marketing_ck/);
  });

  it('visitor_privacy returns the marketing wording only while the opt-in is on', async () => {
    const m = (
      await owner.query<{ id: string }>(
        `insert into wording_versions (tenant_id, kind, seq, content) values ($1, 'marketing_consent', 1, '{"en":"Send me offers"}') returning id`,
        [TENANT_A],
      )
    ).rows[0]!.id;
    await owner.query(
      `insert into lead_settings (tenant_id, fields, marketing_enabled, marketing_wording_id) values ($1, '[{"key":"name","mode":"required"}]', true, $2)`,
      [TENANT_A, m],
    );
    const read = (t: string) =>
      asRole(
        'app_agent_visitor',
        t,
        async (c) =>
          (await c.query(`select marketing_wording_id, lead_fields from visitor_privacy()`)).rows,
      );
    expect(await read(TENANT_A)).toEqual([
      { marketing_wording_id: m, lead_fields: [{ key: 'name', mode: 'required' }] },
    ]);
    expect(await read(TENANT_B)).toEqual([{ marketing_wording_id: null, lead_fields: null }]);
    await owner.query(`update lead_settings set marketing_enabled = false where tenant_id = $1`, [
      TENANT_A,
    ]);
    expect((await read(TENANT_A))[0]).toMatchObject({ marketing_wording_id: null });
  });

  it("inbox_contact_hits returns the current tenant's conversations by contact field only", async () => {
    const a = await capture(TENANT_A, 'zebracontact@a.test');
    await capture(TENANT_B, 'zebracontact@b.test');
    const hits = (t: string | null, patterns: string[]) =>
      asRole(
        'app_dashboard',
        t,
        async (c) =>
          (
            await c.query<{ conversation_id: string; field: string; value: string }>(
              `select conversation_id, field, value from inbox_contact_hits($1::text[])`,
              [patterns],
            )
          ).rows,
      );
    expect(await hits(TENANT_A, ['%ZEBRACONTACT%'])).toEqual([
      { conversation_id: a.conversationId, field: 'email', value: 'zebracontact@a.test' },
    ]);
    expect(await hits(null, ['%zebracontact%'])).toEqual([]);
    await expect(
      asRole('app_agent_visitor', TENANT_A, (c) =>
        c.query(`select * from inbox_contact_hits(array['%a%'])`),
      ),
    ).rejects.toThrow(/permission denied/);
  });
});

// ---- FEAT-055: approvals (FEAT-055 §4; AC-11, AC-12) ------------------------------------
describe('approvals (FEAT-055)', () => {
  const conversation = async (t: string, status = 'waiting_approval', idle = '0 minutes') =>
    (
      await owner.query<{ id: string }>(
        `insert into conversations (tenant_id, channel, visitor_id, status, last_message_at)
         values ($1, 'widget', gen_random_uuid(), $2, now() - $3::interval) returning id`,
        [t, status, idle],
      )
    ).rows[0]!.id;
  const draft = (
    c: pg.Client | pg.Client,
    tenantId: string,
    conversationId: string,
    due: { sla?: string; urgent?: string | null; expires?: string } = {},
  ) =>
    c.query<{ id: string }>(
      `insert into approvals (tenant_id, conversation_id, kind, request, draft, prices, sla_due_at, urgent_at, expires_at)
       values ($1, $2, 'quote', '{}', '{"lines":[],"discountPct":0,"note":""}', '[]',
               now() + $3::interval, now() + $4::interval, now() + $5::interval) returning id`,
      [
        tenantId,
        conversationId,
        due.sla ?? '2 hours',
        due.urgent === null ? null : (due.urgent ?? '90 minutes'),
        due.expires ?? '7 days',
      ],
    );
  const queued = (c: pg.Client, approvalId: string) =>
    c
      .query<{ timer: string }>(
        `select payload->>'timer' as timer from outbox where payload->>'approvalId' = $1 order by id`,
        [approvalId],
      )
      .then((r) => r.rows.map((x) => x.timer));

  afterAll(async () => {
    await owner.query(`delete from outbox where payload->>'kind' = 'approval_timer'`);
    await owner.query(`delete from approvals`);
  });

  it("tenant B can't read or decide tenant A's approvals; no context reads nothing", async () => {
    const conv = await conversation(TENANT_A);
    const id = (await draft(owner, TENANT_A, conv)).rows[0]!.id;
    for (const role of ['app_dashboard', 'app_agent_visitor'] as const) {
      const seen = await asRole(role, TENANT_B, async (c) => ({
        rows: (await c.query(`select id from approvals where id = $1`, [id])).rows,
      }));
      expect(seen.rows).toEqual([]);
      const none = await asRole(
        role,
        null,
        async (c) => (await c.query(`select id from approvals`)).rows,
      );
      expect(none).toEqual([]);
    }
    const updated = await asRole('app_dashboard', TENANT_B, async (c) =>
      c.query(
        `update approvals set status = 'rejected', reason = 'x', decided_at = now() where id = $1`,
        [id],
      ),
    );
    expect(updated.rowCount).toBe(0);
    await expect(
      asRole('app_agent_visitor', TENANT_B, (c) => draft(c, TENANT_A, conv)),
    ).rejects.toThrow(/row-level security|violates/);
  });

  it('one pending approval per conversation', async () => {
    const conv = await conversation(TENANT_A);
    await asRole('app_agent_visitor', TENANT_A, async (c) => {
      await draft(c, TENANT_A, conv);
      await expect(draft(c, TENANT_A, conv)).rejects.toThrow(/approvals_one_pending_uq/);
    });
  });

  it('the visitor zone inserts and reads but never updates; the dashboard updates decision columns only', async () => {
    const conv = await conversation(TENANT_A);
    const id = (await draft(owner, TENANT_A, conv)).rows[0]!.id;
    await expect(
      asRole('app_agent_visitor', TENANT_A, (c) =>
        c.query(`update approvals set status = 'expired' where id = $1`, [id]),
      ),
    ).rejects.toThrow(/permission denied/);
    await expect(
      asRole('app_dashboard', TENANT_A, (c) =>
        c.query(`update approvals set draft = '{}' where id = $1`, [id]),
      ),
    ).rejects.toThrow(/permission denied/);
    await expect(
      asRole('app_dashboard', TENANT_A, (c) =>
        c.query(
          `insert into approvals (tenant_id, conversation_id, kind, request, draft, prices, sla_due_at, expires_at) values ($1, $2, 'quote', '{}', '{}', '[]', now(), now())`,
          [TENANT_A, conv],
        ),
      ),
    ).rejects.toThrow(/permission denied/);
    const ok = await asRole('app_dashboard', TENANT_A, (c) =>
      c.query(
        `update approvals set status = 'approved', final = draft, decided_by = gen_random_uuid(), decided_at = now(), version = version + 1 where id = $1`,
        [id],
      ),
    );
    expect(ok.rowCount).toBe(1);
  });

  it('checks: a rejection needs a reason; a decision needs a time; unknown kinds fail', async () => {
    const conv = await conversation(TENANT_A);
    const id = (await draft(owner, TENANT_A, conv)).rows[0]!.id;
    await expect(
      asRole('app_dashboard', TENANT_A, (c) =>
        c.query(
          `update approvals set status = 'rejected', decided_at = now(), reason = '  ' where id = $1`,
          [id],
        ),
      ),
    ).rejects.toThrow(/approvals_reason_ck/);
    await expect(
      asRole('app_dashboard', TENANT_A, (c) =>
        c.query(`update approvals set status = 'approved' where id = $1`, [id]),
      ),
    ).rejects.toThrow(/approvals_decided_ck/);
    await expect(
      owner.query(
        `insert into approvals (tenant_id, conversation_id, kind, request, draft, prices, sla_due_at, expires_at) values ($1, $2, 'gift', '{}', '{}', '[]', now(), now())`,
        [TENANT_A, await conversation(TENANT_A)],
      ),
    ).rejects.toThrow(/approvals_kind_ck/);
    await expect(
      owner.query(
        `insert into boundary_rules (tenant_id, version, created_by, approval_sla_minutes) values ($1, 999, gen_random_uuid(), 10)`,
        [TENANT_A],
      ),
    ).rejects.toThrow(/boundary_rules_sla_ck/);
  });

  it('approvals_queue_due() queues urgent, sla and expire once each and marks the expiry', async () => {
    const [c1, c2, c3, c4] = [
      await conversation(TENANT_A),
      await conversation(TENANT_A),
      await conversation(TENANT_B),
      await conversation(TENANT_A),
    ];
    const urgent = (await draft(owner, TENANT_A, c1, { urgent: '-1 minute' })).rows[0]!.id;
    const sla = (await draft(owner, TENANT_A, c2, { sla: '-1 minute', urgent: null })).rows[0]!.id;
    const expire = (
      await draft(owner, TENANT_B, c3, { sla: '-7 days', urgent: null, expires: '-1 minute' })
    ).rows[0]!.id;
    const quiet = (await draft(owner, TENANT_A, c4)).rows[0]!.id;
    const out = await asRole('app_outbox', null, async (c) => {
      await c.query(`select * from approvals_queue_due()`);
      await c.query(`select * from approvals_queue_due()`);
      return {
        urgent: await queued(c, urgent),
        sla: await queued(c, sla),
        expire: await queued(c, expire),
        quiet: await queued(c, quiet),
        payload: (
          await c.query(
            `select tenant_id, topic, group_key, payload from outbox where payload->>'approvalId' = $1`,
            [expire],
          )
        ).rows,
      };
    });
    expect(out).toMatchObject({ urgent: ['urgent'], sla: ['sla'], expire: ['expire'], quiet: [] });
    expect(out.payload).toEqual([
      {
        tenant_id: TENANT_B,
        topic: 'conversation-turns',
        group_key: c3,
        payload: {
          kind: 'approval_timer',
          tenantId: TENANT_B,
          approvalId: expire,
          timer: 'expire',
        },
      },
    ]);
    // Rolled back above; run it for real to check the marks.
    await owner.query(`set role app_outbox`);
    try {
      await owner.query(`select * from approvals_queue_due()`);
    } finally {
      await owner.query(`reset role`);
    }
    const rows = await owner.query<{
      id: string;
      status: string;
      urgent_at: Date | null;
      escalated_at: Date | null;
    }>(`select id, status, urgent_at, escalated_at from approvals where id = any($1)`, [
      [urgent, sla, expire],
    ]);
    const by = Object.fromEntries(rows.rows.map((r) => [r.id, r]));
    expect(by[urgent]).toMatchObject({ status: 'pending', urgent_at: null, escalated_at: null });
    expect(by[sla]!.escalated_at).not.toBeNull();
    expect(by[expire]!.status).toBe('expired');
  });

  it('only the outbox zone runs the sweep, and its owner cannot sign in', async () => {
    for (const role of [
      'app_agent_visitor',
      'app_dashboard',
      'app_identity',
      'app_ingest',
    ] as const)
      await expect(
        asRole(role, TENANT_A, (c) => c.query(`select * from approvals_queue_due()`)),
      ).rejects.toThrow(/permission denied/);
    const login = await owner.query(
      `select rolcanlogin from pg_roles where rolname = 'kaki_approvals_timer'`,
    );
    expect(login.rows).toEqual([{ rolcanlogin: false }]);
  });

  it('approval_candidates() returns active owners, admins and agents with rights, IDs only', async () => {
    const expected = await owner.query<{ user_id: string }>(
      `select user_id from memberships where tenant_id = $1 and status = 'active'
         and (role in ('owner', 'admin') or approval_rights) order by user_id`,
      [TENANT_A],
    );
    const rows = await asRole(
      'app_agent_visitor',
      TENANT_A,
      async (c) => (await c.query<{ user_id: string }>(`select * from approval_candidates()`)).rows,
    );
    expect(rows).toEqual(expected.rows);
    expect(rows.length).toBeGreaterThan(0);
    const none = await asRole(
      'app_agent_visitor',
      null,
      async (c) => (await c.query(`select * from approval_candidates()`)).rows,
    );
    expect(none).toEqual([]);
  });

  it('auto-close leaves a quiet waiting_approval conversation open', async () => {
    const waiting = await conversation(TENANT_A, 'waiting_approval', '45 minutes');
    const idle = await conversation(TENANT_A, 'ai', '45 minutes');
    const n = await asRole('app_outbox', null, async (c) => {
      await c.query(`select * from inbox_queue_auto_close()`);
      const count = async (id: string) =>
        Number(
          (await c.query(`select count(*) from outbox where group_key = $1`, [id])).rows[0].count,
        );
      return [await count(waiting), await count(idle)];
    });
    expect(n).toEqual([0, 1]);
  });
});

// ---- FEAT-056: approval links (FEAT-056 §4; AC-8) ----------------------------------------
describe('used_link_nonces and magic_links.approval_link (FEAT-056)', () => {
  const approvalIn = async (t: string) => {
    const conv = (
      await owner.query<{ id: string }>(
        `insert into conversations (tenant_id, channel, visitor_id, status, last_message_at)
         values ($1, 'widget', gen_random_uuid(), 'waiting_approval', now()) returning id`,
        [t],
      )
    ).rows[0]!.id;
    return (
      await owner.query<{ id: string }>(
        `insert into approvals (tenant_id, conversation_id, kind, request, draft, prices, sla_due_at, expires_at)
         values ($1, $2, 'quote', '{}', '{}', '[]', now() + interval '2 hours', now() + interval '7 days') returning id`,
        [t, conv],
      )
    ).rows[0]!.id;
  };
  const use = (c: pg.Client, t: string, approvalId: string, nonce: string) =>
    c.query(
      `insert into used_link_nonces (tenant_id, nonce, approval_id, user_id, expires_at)
       values ($1, $2, $3, gen_random_uuid(), now() + interval '1 day')`,
      [t, nonce, approvalId],
    );

  afterAll(async () => {
    await owner.query(`delete from used_link_nonces`);
    await owner.query(`delete from approvals`);
  });

  it("tenant B can't see or insert tenant A's used nonces; a nonce is used once", async () => {
    const a = await approvalIn(TENANT_A);
    await asRole('app_dashboard', TENANT_A, async (c) => {
      await use(c, TENANT_A, a, 'nonce-cccccccccccc');
      await expect(use(c, TENANT_A, a, 'nonce-cccccccccccc')).rejects.toThrow(
        /used_link_nonces_tenant_id_nonce_pk/,
      );
    });
    await use(owner, TENANT_A, a, 'nonce-aaaaaaaaaaaa');
    const seen = await asRole(
      'app_dashboard',
      TENANT_B,
      async (c) => (await c.query(`select nonce from used_link_nonces`)).rows,
    );
    expect(seen).toEqual([]);
    const none = await asRole(
      'app_dashboard',
      null,
      async (c) => (await c.query(`select nonce from used_link_nonces`)).rows,
    );
    expect(none).toEqual([]);
    await expect(
      asRole('app_dashboard', TENANT_B, (c) => use(c, TENANT_A, a, 'nonce-bbbbbbbbbbbb')),
    ).rejects.toThrow(/row-level security|violates/);
    const own = await asRole(
      'app_dashboard',
      TENANT_A,
      async (c) => (await c.query(`select nonce from used_link_nonces`)).rows,
    );
    expect(own).toEqual([{ nonce: 'nonce-aaaaaaaaaaaa' }]);
    await expect(
      asRole('app_dashboard', TENANT_A, (c) => use(c, TENANT_A, a, 'short')),
    ).rejects.toThrow(/used_link_nonces_nonce_ck/);
    const deleted = await asRole('app_dashboard', TENANT_B, (c) =>
      c.query(`delete from used_link_nonces`),
    );
    expect(deleted.rowCount).toBe(0);
  });

  it('only the dashboard zone touches used nonces', async () => {
    for (const role of ['app_agent_visitor', 'app_outbox'] as const) {
      await expect(
        asRole(role, TENANT_A, (c) => c.query(`select nonce from used_link_nonces`)),
      ).rejects.toThrow(/permission denied/);
    }
    await expect(
      asRole('app_dashboard', TENANT_A, (c) =>
        c.query(`update used_link_nonces set used_at = now()`),
      ),
    ).rejects.toThrow(/permission denied/);
  });

  it('an approval link rides only on a sign-in link without an invitation', async () => {
    const s = await owner.query<{ id: string }>(
      `insert into sessions (user_id, token_hash, auth_method, expires_at)
       select id, sha256(random()::text::bytea), 'magic_link', now() + interval '1 day'
         from users limit 1 returning id`,
    );
    const session = s.rows[0]!.id;
    const link = (purpose: string, invitation: string | null, approvalLink: string | null) =>
      owner.query(
        `insert into magic_links (email, token_hash, expires_at, purpose, session_id, invitation_id, approval_link)
         values ('x@y.test', sha256(random()::text::bytea), now() + interval '15 minutes', $1, $2, $3, $4)
         returning id`,
        [purpose, purpose === 'reauth' ? session : null, invitation, approvalLink],
      );
    await expect(link('reauth', null, 'tok')).rejects.toThrow(/magic_links_approval_link_ck/);
    await expect(link('sign_in', randomUUID(), 'tok')).rejects.toThrow(
      /magic_links_approval_link_ck/,
    );
    const ok = await link('sign_in', null, 'tok');
    await owner.query(`delete from magic_links where id = $1`, [ok.rows[0].id]);
    await owner.query(`delete from sessions where id = $1`, [session]);
  });
});

describe('lead scoring and status (FEAT-050)', () => {
  const lead = async (t: string, email: string) => {
    const conversationId = (
      await owner.query<{ id: string }>(
        `insert into conversations (tenant_id, channel, visitor_id) values ($1, 'widget', gen_random_uuid()) returning id`,
        [t],
      )
    ).rows[0]!.id;
    const wordingId = (
      await owner.query<{ id: string }>(
        `insert into wording_versions (tenant_id, kind, seq, content)
         values ($1, 'purpose_statement', coalesce((select max(seq) from wording_versions where tenant_id = $1 and kind = 'purpose_statement'), 0) + 1, '{"en":"To reply."}') returning id`,
        [t],
      )
    ).rows[0]!.id;
    const contactId = (
      await owner.query<{ id: string }>(
        `insert into contacts (tenant_id, name, email) values ($1, 'Mei', $2) returning id`,
        [t, email],
      )
    ).rows[0]!.id;
    const consentId = (
      await owner.query<{ id: string }>(
        `insert into consents (tenant_id, contact_id, conversation_id, purpose, decision, wording_id, channel)
         values ($1, $2, $3, 'enquiry', 'agreed', $4, 'widget') returning id`,
        [t, contactId, conversationId, wordingId],
      )
    ).rows[0]!.id;
    return (
      await owner.query<{ id: string }>(
        `insert into leads (tenant_id, contact_id, consent_id, conversation_id) values ($1, $2, $3, $4) returning id`,
        [t, contactId, consentId, conversationId],
      )
    ).rows[0]!.id;
  };
  const score = `score = 'hot', score_points = 5, score_reasons = '[]', scored_at = now()`;

  afterAll(async () => {
    await owner.query(`delete from leads`);
    await owner.query(`delete from consents`);
    await owner.query(`delete from contacts`);
    await owner.query(`delete from lead_settings`);
  });

  it('the visitor zone sets the score columns but never status or version', async () => {
    const id = await lead(TENANT_A, 'score.visitor@a.test');
    const n = await asRole(
      'app_agent_visitor',
      TENANT_A,
      async (c) =>
        (await c.query(`update leads set ${score}, hot_alerted_at = now() where id = $1`, [id]))
          .rowCount,
    );
    expect(n).toBe(1);
    for (const sql of [
      `update leads set status = 'contacted'`,
      `update leads set version = 2`,
      `update leads set status_changed_at = now()`,
      `update lead_settings set qualification = '{}'`,
    ])
      await expect(asRole('app_agent_visitor', TENANT_A, (c) => c.query(sql))).rejects.toThrow(
        /permission denied/,
      );
  });

  it('the dashboard zone moves status and rescores but never touches captured fields', async () => {
    const id = await lead(TENANT_A, 'score.dashboard@a.test');
    const n = await asRole(
      'app_dashboard',
      TENANT_A,
      async (c) =>
        (
          await c.query(
            `update leads set status = 'contacted', version = version + 1, status_changed_at = now(),
               updated_at = now(), ${score} where id = $1`,
            [id],
          )
        ).rowCount,
    );
    expect(n).toBe(1);
    for (const sql of [
      `update leads set need = 'x'`,
      `update leads set contact_id = contact_id`,
      `update leads set hot_alerted_at = now()`,
      `delete from leads`,
    ])
      await expect(asRole('app_dashboard', TENANT_A, (c) => c.query(sql))).rejects.toThrow(
        /permission denied/,
      );
  });

  it('a half-set score and a non-object qualification are refused', async () => {
    const id = await lead(TENANT_A, 'score.check@a.test');
    await expect(owner.query(`update leads set score = 'hot' where id = $1`, [id])).rejects.toThrow(
      /leads_scored_ck/,
    );
    await expect(
      owner.query(`update leads set ${score.replace("'hot'", "'boiling'")} where id = $1`, [id]),
    ).rejects.toThrow(/leads_score_ck/);
    await expect(
      owner.query(
        `insert into lead_settings (tenant_id, fields, qualification) values ($1, '[]', '[]')`,
        [TENANT_A],
      ),
    ).rejects.toThrow(/lead_settings_qualification_ck/);
  });

  it("tenant B can't score or move tenant A's lead", async () => {
    const id = await lead(TENANT_A, 'score.cross@a.test');
    const counts = {
      visitor: await asRole(
        'app_agent_visitor',
        TENANT_B,
        async (c) => (await c.query(`update leads set ${score} where id = $1`, [id])).rowCount,
      ),
      dashboard: await asRole(
        'app_dashboard',
        TENANT_B,
        async (c) =>
          (await c.query(`update leads set status = 'won', ${score} where id = $1`, [id])).rowCount,
      ),
    };
    expect(counts).toEqual({ visitor: 0, dashboard: 0 });
    const { rows } = await owner.query(`select status, score from leads where id = $1`, [id]);
    expect(rows[0]).toEqual({ status: 'new', score: null });
  });
});

describe('consent withdrawals (FEAT-051)', () => {
  const contactOf = async (t: string, email: string) => {
    const conversationId = (
      await owner.query<{ id: string }>(
        `insert into conversations (tenant_id, channel, visitor_id) values ($1, 'widget', gen_random_uuid()) returning id`,
        [t],
      )
    ).rows[0]!.id;
    const contactId = (
      await owner.query<{ id: string }>(
        `insert into contacts (tenant_id, name, email) values ($1, 'Siti', $2) returning id`,
        [t, email],
      )
    ).rows[0]!.id;
    const wordingId = (
      await owner.query<{ id: string }>(
        `insert into wording_versions (tenant_id, kind, seq, content)
         values ($1, 'purpose_statement', coalesce((select max(seq) from wording_versions where tenant_id = $1 and kind = 'purpose_statement'), 0) + 1, '{"en":"To reply."}') returning id`,
        [t],
      )
    ).rows[0]!.id;
    return { conversationId, contactId, wordingId };
  };
  const insert = (
    c: pg.Client,
    v: {
      tenantId: string;
      contactId: string | null;
      decision: string;
      channel: string;
      wordingId?: string | null;
      recordedBy?: string | null;
      purpose?: string;
    },
  ) =>
    c.query(
      `insert into consents (tenant_id, contact_id, purpose, decision, wording_id, channel, recorded_by)
       values ($1, $2, $3, $4, $5, $6, $7) returning id`,
      [
        v.tenantId,
        v.contactId,
        v.purpose ?? 'enquiry',
        v.decision,
        v.wordingId ?? null,
        v.channel,
        v.recordedBy ?? null,
      ],
    );

  afterAll(async () => {
    await owner.query(`delete from consents`);
    await owner.query(`update conversations set contact_id = null`);
    await owner.query(`delete from contacts`);
  });

  it('the dashboard inserts only dashboard withdrawals, with who recorded them', async () => {
    const a = await contactOf(TENANT_A, 'siti@a.test');
    const staff = randomUUID();
    const ok = await asRole(
      'app_dashboard',
      TENANT_A,
      async (c) =>
        (
          await insert(c, {
            tenantId: TENANT_A,
            contactId: a.contactId,
            decision: 'withdrawn',
            channel: 'dashboard',
            recordedBy: staff,
          })
        ).rowCount,
    );
    expect(ok).toBe(1);
    for (const v of [
      { decision: 'agreed', channel: 'dashboard', wordingId: a.wordingId, recordedBy: staff },
      { decision: 'withdrawn', channel: 'widget' },
    ])
      await expect(
        asRole('app_dashboard', TENANT_A, (c) =>
          insert(c, { tenantId: TENANT_A, contactId: a.contactId, ...v }),
        ),
      ).rejects.toThrow(/row-level security/);
  });

  it('the visitor zone inserts widget withdrawals but never a dashboard row', async () => {
    const a = await contactOf(TENANT_A, 'siti.v@a.test');
    const ok = await asRole(
      'app_agent_visitor',
      TENANT_A,
      async (c) =>
        (
          await insert(c, {
            tenantId: TENANT_A,
            contactId: a.contactId,
            decision: 'withdrawn',
            channel: 'widget',
          })
        ).rowCount,
    );
    expect(ok).toBe(1);
    await expect(
      asRole('app_agent_visitor', TENANT_A, (c) =>
        insert(c, {
          tenantId: TENANT_A,
          contactId: a.contactId,
          decision: 'withdrawn',
          channel: 'dashboard',
          recordedBy: randomUUID(),
        }),
      ),
    ).rejects.toThrow(/row-level security/);
  });

  it('a withdrawal needs a contact and no wording; a dashboard row needs its recorder', async () => {
    const a = await contactOf(TENANT_A, 'siti.ck@a.test');
    const base = { tenantId: TENANT_A, contactId: a.contactId, decision: 'withdrawn' };
    for (const [v, ck] of [
      [{ ...base, contactId: null, channel: 'widget' }, 'consents_withdrawn_ck'],
      [{ ...base, channel: 'widget', wordingId: a.wordingId }, 'consents_wording_ck'],
      [{ ...base, decision: 'agreed', channel: 'widget' }, 'consents_wording_ck'],
      [{ ...base, channel: 'widget', recordedBy: randomUUID() }, 'consents_recorded_by_ck'],
      [{ ...base, channel: 'dashboard' }, 'consents_recorded_by_ck'],
      [{ ...base, channel: 'phone' }, 'consents_channel_ck'],
    ] as const)
      await expect(
        owner.query(
          `insert into consents (tenant_id, contact_id, purpose, decision, wording_id, channel, recorded_by)
           values ($1, $2, 'enquiry', $3, $4, $5, $6)`,
          [
            v.tenantId,
            v.contactId,
            v.decision,
            'wordingId' in v ? v.wordingId : null,
            v.channel,
            'recordedBy' in v ? v.recordedBy : null,
          ],
        ),
      ).rejects.toThrow(ck);
    // The new card, notice, alert and escalation-source values pass their checks.
    await owner.query(
      `insert into messages (tenant_id, conversation_id, author, body, card, notice, notice_kind)
       values ($1, $2, 'system', 'Done.', '{"kind":"withdraw","offers":true}', 'Done.', 'consent_withdrawn')`,
      [TENANT_A, a.conversationId],
    );
  });

  it("tenant B can't insert a withdrawal for tenant A's contact, in either zone", async () => {
    const a = await contactOf(TENANT_A, 'siti.x@a.test');
    for (const [role, channel] of [
      ['app_dashboard', 'dashboard'],
      ['app_agent_visitor', 'widget'],
    ] as const)
      await expect(
        asRole(role, TENANT_B, (c) =>
          insert(c, {
            tenantId: TENANT_A,
            contactId: a.contactId,
            decision: 'withdrawn',
            channel,
            recordedBy: channel === 'dashboard' ? randomUUID() : null,
          }),
        ),
      ).rejects.toThrow(/row-level security/);
    const seen = await asRole(
      'app_dashboard',
      TENANT_B,
      async (c) => (await c.query(`select id from consents`)).rowCount,
    );
    expect(seen).toBe(0);
  });
});

describe('email channel (FEAT-036)', () => {
  const connections: Record<string, string> = {};
  const emailConversation = async (t: string) =>
    (
      await owner.query<{ id: string }>(
        `insert into conversations (tenant_id, channel, visitor_id) values ($1, 'email', gen_random_uuid()) returning id`,
        [t],
      )
    ).rows[0]!.id;
  const deliveries = (conversationId: string) =>
    owner
      .query<{ message_id: string; status: string }>(
        `select message_id, status from message_deliveries where conversation_id = $1`,
        [conversationId],
      )
      .then((r) => r.rows);
  const jobs = (conversationId: string) =>
    owner
      .query<{ topic: string; payload: { messageId: string } }>(
        `select topic, payload from outbox where group_key = $1 and topic = 'channel-send'`,
        [conversationId],
      )
      .then((r) => r.rows);

  beforeAll(async () => {
    for (const [t, local] of [
      [TENANT_A, 'kaki-bakery-rls'],
      [TENANT_B, 'second-tenant-rls'],
    ] as const) {
      const c = await owner.query<{ id: string }>(
        `insert into channel_connections (tenant_id, kind, state, offline_mode, health, ai_reply_cap)
         values ($1, 'email', 'live', 'hidden', 'ok', 10)
         on conflict (tenant_id, kind) do update set ai_reply_cap = 10 returning id`,
        [t],
      );
      connections[t] = c.rows[0]!.id;
      await owner.query(
        `insert into email_settings (tenant_id, connection_id, forwarding_local) values ($1, $2, $3)
         on conflict (tenant_id) do nothing`,
        [t, connections[t], local],
      );
    }
  });

  afterAll(async () => {
    await owner.query(
      `delete from outbox where topic = 'channel-send' or payload->>'kind' = 'delivery_failed'`,
    );
    for (const table of [
      'message_deliveries',
      'email_attachments',
      'email_messages',
      'email_threads',
      'inbound_events',
      'email_settings',
    ])
      await owner.query(`delete from ${table}`);
  });

  it('a staff, agent and system message in an email conversation each get one delivery and job; widget and visitor rows none', async () => {
    const conv = await emailConversation(TENANT_A);
    const ids: string[] = [];
    await asRole('app_agent_visitor', TENANT_A, async (c) => {
      for (const author of ['agent', 'system', 'visitor'])
        ids.push(
          (
            await c.query<{ id: string }>(
              `insert into messages (tenant_id, conversation_id, author, body) values ($1, $2, $3, 'hi') returning id`,
              [TENANT_A, conv, author],
            )
          ).rows[0]!.id,
        );
      await c.query('commit');
    });
    await asRole('app_dashboard', TENANT_A, async (c) => {
      ids.push(
        (
          await c.query<{ id: string }>(
            `insert into messages (tenant_id, conversation_id, author, body) values ($1, $2, 'staff', 'hello') returning id`,
            [TENANT_A, conv],
          )
        ).rows[0]!.id,
      );
      await c.query('commit');
    });
    const expected = [ids[0], ids[1], ids[3]].sort();
    expect((await deliveries(conv)).map((d) => d.message_id).sort()).toEqual(expected);
    expect((await deliveries(conv)).every((d) => d.status === 'pending')).toBe(true);
    expect((await jobs(conv)).map((j) => j.payload.messageId).sort()).toEqual(expected);

    const widget = (
      await owner.query<{ id: string }>(
        `insert into conversations (tenant_id, channel, visitor_id) values ($1, 'widget', gen_random_uuid()) returning id`,
        [TENANT_A],
      )
    ).rows[0]!.id;
    await owner.query(
      `insert into messages (tenant_id, conversation_id, author, body) values ($1, $2, 'agent', 'hi')`,
      [TENANT_A, widget],
    );
    expect(await deliveries(widget)).toEqual([]);
    expect(await jobs(widget)).toEqual([]);
  });

  it('email_route() resolves a local part without tenant context; unknown is nothing; only the visitor zone runs it', async () => {
    const hit = await asRole(
      'app_agent_visitor',
      null,
      async (c) => (await c.query(`select * from email_route('Kaki-Bakery-RLS')`)).rows,
    );
    expect(hit).toEqual([{ tenant_id: TENANT_A, connection_id: connections[TENANT_A] }]);
    const miss = await asRole(
      'app_agent_visitor',
      null,
      async (c) => (await c.query(`select * from email_route('nobody')`)).rows,
    );
    expect(miss).toEqual([]);
    await expect(
      asRole('app_dashboard', null, (c) => c.query(`select * from email_route('x')`)),
    ).rejects.toThrow(/permission denied/);
  });

  it('channel_deliveries_due() queues a due retry once and times out a 25-hour-old delivery', async () => {
    const conv = await emailConversation(TENANT_A);
    const [due, old] = await Promise.all(
      ['due', 'old'].map(
        async (body) =>
          (
            await owner.query<{ id: string }>(
              `insert into messages (tenant_id, conversation_id, author, body) values ($1, $2, 'agent', $3) returning id`,
              [TENANT_A, conv, body],
            )
          ).rows[0]!.id,
      ),
    );
    await owner.query(
      `update message_deliveries set next_attempt_at = now() - interval '1 minute' where message_id = $1`,
      [due],
    );
    await owner.query(
      `update message_deliveries set first_attempt_at = now() - interval '25 hours' where message_id = $1`,
      [old],
    );
    const swept = await asRole('app_outbox', null, async (c) => {
      const first = (await c.query(`select * from channel_deliveries_due()`)).rows;
      const second = (await c.query(`select * from channel_deliveries_due()`)).rows;
      await c.query('commit');
      return { first, second };
    });
    expect(
      swept.first
        .filter((r: { conversation_id: string }) => r.conversation_id === conv)
        .map((r: { message_id: string; outcome: string }) => [r.message_id, r.outcome])
        .sort(),
    ).toEqual(
      [
        [due, 'due'],
        [old, 'timed_out'],
      ].sort(),
    );
    expect(
      swept.second.filter((r: { conversation_id: string }) => r.conversation_id === conv),
    ).toEqual([]);
    const rows = await owner.query(
      `select message_id, status, failed_reason from message_deliveries where conversation_id = $1`,
      [conv],
    );
    expect(rows.rows).toEqual(
      expect.arrayContaining([
        { message_id: due, status: 'pending', failed_reason: null },
        { message_id: old, status: 'failed', failed_reason: 'timed_out' },
      ]),
    );
    const escalate = await owner.query(
      `select payload->>'messageId' as id from outbox where payload->>'kind' = 'delivery_failed' and group_key = $1`,
      [conv],
    );
    expect(escalate.rows).toEqual([{ id: old }]);
    for (const role of ['app_agent_visitor', 'app_dashboard', 'app_ingest'] as const)
      await expect(
        asRole(role, TENANT_A, (c) => c.query(`select * from channel_deliveries_due()`)),
      ).rejects.toThrow(/permission denied/);
    const login = await owner.query(
      `select rolname, rolcanlogin from pg_roles where rolname in ('kaki_channel_timer', 'kaki_channel_delivery', 'kaki_email_route') order by 1`,
    );
    expect(login.rows.every((r: { rolcanlogin: boolean }) => !r.rolcanlogin)).toBe(true);
    expect(login.rows).toHaveLength(3);
  });

  it("tenant B reads and writes none of tenant A's email rows", async () => {
    const conv = await emailConversation(TENANT_A);
    const msg = (
      await owner.query<{ id: string }>(
        `insert into messages (tenant_id, conversation_id, author, body) values ($1, $2, 'visitor', 'in') returning id`,
        [TENANT_A, conv],
      )
    ).rows[0]!.id;
    await owner.query(
      `insert into inbound_events (tenant_id, connection_id, provider_event_id, outcome) values ($1, $2, 'ses-1', 'accepted')`,
      [TENANT_A, connections[TENANT_A]],
    );
    await owner.query(
      `insert into email_messages (tenant_id, rfc_message_id, conversation_id, message_id, direction) values ($1, '<a@x>', $2, $3, 'in')`,
      [TENANT_A, conv, msg],
    );
    await owner.query(
      `insert into email_threads (tenant_id, conversation_id, subject) values ($1, $2, 'Cake')`,
      [TENANT_A, conv],
    );
    await owner.query(
      `insert into email_attachments (tenant_id, conversation_id, message_id, name, size) values ($1, $2, $3, 'a.pdf', 10)`,
      [TENANT_A, conv, msg],
    );
    await owner.query(
      `insert into messages (tenant_id, conversation_id, author, body) values ($1, $2, 'agent', 'out')`,
      [TENANT_A, conv],
    );
    const tables = [
      'email_settings',
      'inbound_events',
      'email_messages',
      'email_threads',
      'message_deliveries',
      'email_attachments',
    ];
    for (const role of ['app_dashboard', 'app_agent_visitor'] as const) {
      const seen = await asRole(role, TENANT_B, async (c) => {
        const out: Record<string, number> = {};
        for (const t of tables)
          out[t] = (await c.query(`select 1 from ${t} where tenant_id = $1`, [TENANT_A])).rowCount!;
        return out;
      });
      expect(seen).toEqual(Object.fromEntries(tables.map((t) => [t, 0])));
    }
    const upd = await asRole('app_dashboard', TENANT_B, (c) =>
      c.query(`update message_deliveries set attempts = 0 where tenant_id = $1`, [TENANT_A]),
    );
    expect(upd.rowCount).toBe(0);
    await expect(
      asRole('app_agent_visitor', TENANT_B, (c) =>
        c.query(
          `insert into inbound_events (tenant_id, connection_id, provider_event_id, outcome) values ($1, $2, 'ses-x', 'accepted')`,
          [TENANT_A, connections[TENANT_A]],
        ),
      ),
    ).rejects.toThrow(/row-level security|violates/);
    await expect(
      asRole('app_dashboard', TENANT_B, (c) =>
        c.query(
          `insert into channel_connections (tenant_id, kind, state, offline_mode, health) values ($1, 'telegram', 'offline', 'message', 'ok')`,
          [TENANT_A],
        ),
      ),
    ).rejects.toThrow(/row-level security|violates/);
  });

  it('the dashboard may add an email connection but never a widget one; the cap is 1–50; email may be hidden offline', async () => {
    await asRole('app_dashboard', TENANT_B, async (c) => {
      await expect(
        c.query(
          `insert into channel_connections (tenant_id, kind, state, offline_mode, health) values ($1, 'widget', 'offline', 'hidden', 'ok')`,
          [TENANT_B],
        ),
      ).rejects.toThrow(/row-level security/);
    });
    await expect(
      owner.query(`update channel_connections set ai_reply_cap = 51 where id = $1`, [
        connections[TENANT_A],
      ]),
    ).rejects.toThrow(/channel_connections_reply_cap_ck/);
    await expect(
      owner.query(
        `insert into channel_connections (tenant_id, kind, state, offline_mode, health) values ($1, 'messenger', 'offline', 'hidden', 'ok')`,
        [TENANT_A],
      ),
    ).rejects.toThrow(/channel_connections_offline_mode_ck/);
    const cap = await asRole(
      'app_agent_visitor',
      TENANT_A,
      async (c) =>
        (await c.query(`select ai_reply_cap, offline_mode from visitor_channel('email')`)).rows,
    );
    expect(cap).toEqual([{ ai_reply_cap: 10, offline_mode: 'hidden' }]);
  });
});

// ---- FEAT-037: Telegram channel (FEAT-037 §4; AC-7) ------------------------------------------
describe('telegram channel (FEAT-037)', () => {
  const connections: Record<string, string> = {};
  const members: string[] = [];
  const hash = Buffer.alloc(32, 7);

  beforeAll(async () => {
    for (const [t, bot] of [
      [TENANT_A, 900001],
      [TENANT_B, 900002],
    ] as const) {
      const c = await owner.query<{ id: string }>(
        `insert into channel_connections (tenant_id, kind, state, offline_mode, health)
         values ($1, 'telegram', 'live', 'hidden', 'ok')
         on conflict (tenant_id, kind) do update set state = 'live' returning id`,
        [t],
      );
      connections[t] = c.rows[0]!.id;
      await owner.query(
        `insert into telegram_settings (tenant_id, connection_id, bot_id, bot_username, bot_name, webhook_secret_hash)
         values ($1, $2, $3, $4, 'Bot', $5)`,
        [t, connections[t], bot, `bot_${bot}`, t === TENANT_A ? hash : Buffer.alloc(32, 9)],
      );
      const contact = await owner.query<{ id: string }>(
        `insert into contacts (tenant_id, name, telegram_id, telegram_username) values ($1, 'Tg', $2, 'tg') returning id`,
        [t, bot + 10],
      );
      await owner.query(
        `insert into telegram_chats (tenant_id, chat_id, bot_id, contact_id) values ($1, $2, 1, $3)`,
        [t, bot + 10, contact.rows[0]!.id],
      );
    }
    for (const email of ['tg-one@kaki-bakery.test', 'tg-two@kaki-bakery.test']) {
      const u = await owner.query<{ id: string }>(
        `insert into users (email) values ($1) returning id`,
        [email],
      );
      members.push(u.rows[0]!.id);
      await owner.query(
        `insert into memberships (tenant_id, user_id, role) values ($1, $2, 'agent')`,
        [TENANT_A, u.rows[0]!.id],
      );
      await owner.query(
        `insert into telegram_alert_links (tenant_id, user_id, chat_id, linked_at, telegram_name)
         values ($1, $2, $3, now(), 'Me')`,
        [TENANT_A, u.rows[0]!.id, members.length],
      );
    }
  });

  afterAll(async () => {
    await owner.query(`delete from outbox where topic = 'channel-send'`);
    for (const table of [
      'message_deliveries',
      'telegram_alert_links',
      'telegram_chats',
      'telegram_settings',
    ])
      await owner.query(`delete from ${table}`);
    await owner.query(`delete from contacts where telegram_id is not null`);
    await owner.query(`delete from channel_connections where kind = 'telegram'`);
    await owner.query(`delete from memberships where user_id = any($1)`, [members]);
    await owner.query(`delete from users where id = any($1)`, [members]);
  });

  it('channel_hook_route() resolves a connection without tenant context; another kind or ID is nothing; only the visitor zone runs it', async () => {
    const route = (id: string, kind: string) =>
      asRole(
        'app_agent_visitor',
        null,
        async (c) =>
          (
            await c.query<{ tenant_id: string; secret_hash: Buffer }>(
              `select * from channel_hook_route($1, $2)`,
              [id, kind],
            )
          ).rows,
      );
    const hit = await route(connections[TENANT_A]!, 'telegram');
    expect(hit).toHaveLength(1);
    expect(hit[0]!.tenant_id).toBe(TENANT_A);
    expect(Buffer.compare(hit[0]!.secret_hash, hash)).toBe(0);
    expect(await route(connections[TENANT_A]!, 'email')).toEqual([]);
    expect(await route(randomUUID(), 'telegram')).toEqual([]);
    await expect(
      asRole('app_dashboard', null, (c) =>
        c.query(`select * from channel_hook_route($1, 'telegram')`, [connections[TENANT_A]]),
      ),
    ).rejects.toThrow(/permission denied/);
  });

  it('a bot is connected to one business only', async () => {
    await expect(
      owner.query(`update telegram_settings set bot_id = 900001 where tenant_id = $1`, [TENANT_B]),
    ).rejects.toThrow(/telegram_settings_bot_uq/);
  });

  it('a staff message in a Telegram conversation gets a delivery and a channel-send job', async () => {
    const conv = (
      await owner.query<{ id: string }>(
        `insert into conversations (tenant_id, channel, visitor_id) values ($1, 'telegram', gen_random_uuid()) returning id`,
        [TENANT_A],
      )
    ).rows[0]!.id;
    await asRole('app_dashboard', TENANT_A, async (c) => {
      await c.query(
        `insert into messages (tenant_id, conversation_id, author, body) values ($1, $2, 'staff', 'hello')`,
        [TENANT_A, conv],
      );
      await c.query('commit');
    });
    const d = await owner.query(
      `select connection_id from message_deliveries where conversation_id = $1`,
      [conv],
    );
    expect(d.rows).toEqual([{ connection_id: connections[TENANT_A] }]);
    const jobs = await owner.query(
      `select 1 from outbox where topic = 'channel-send' and group_key = $1`,
      [conv],
    );
    expect(jobs.rowCount).toBe(1);
  });

  it("the dashboard sees a member's own alert link only; the count and clear functions see the business", async () => {
    const asMember = (userId: string | null) =>
      asRole('app_dashboard', TENANT_A, async (c) => {
        if (userId) await c.query(`select set_config('app.user_id', $1, true)`, [userId]);
        return {
          rows: (await c.query<{ user_id: string }>(`select user_id from telegram_alert_links`))
            .rows,
          updated: (
            await c.query(
              `update telegram_alert_links set code_hash = null, code_expires_at = null`,
            )
          ).rowCount,
          count: (await c.query<{ n: number }>(`select telegram_alert_link_count() as n`)).rows[0]!
            .n,
        };
      });
    const one = await asMember(members[0]!);
    expect(one.rows).toEqual([{ user_id: members[0] }]);
    expect(one.updated).toBe(1);
    expect(one.count).toBe(2);
    const none = await asMember(null);
    expect(none.rows).toEqual([]);
    expect(none.updated).toBe(0);
    await expect(
      asRole('app_dashboard', TENANT_A, async (c) => {
        await c.query(`select set_config('app.user_id', $1, true)`, [members[0]]);
        await c.query(
          `insert into telegram_alert_links (tenant_id, user_id) values ($1, $2)
           on conflict (tenant_id, user_id) do nothing`,
          [TENANT_A, members[1]],
        );
      }),
    ).rejects.toThrow(/row-level security/);
    const cleared = await asRole('app_dashboard', TENANT_B, async (c) => {
      return (await c.query<{ n: number }>(`select telegram_alert_links_clear() as n`)).rows[0]!.n;
    });
    expect(cleared).toBe(0);
    const visitor = await asRole('app_agent_visitor', TENANT_A, async (c) => {
      return (await c.query(`select user_id from telegram_alert_links`)).rowCount;
    });
    expect(visitor).toBe(2);
    await expect(
      asRole('app_identity', TENANT_A, (c) => c.query(`select 1 from telegram_alert_links`)),
    ).rejects.toThrow(/permission denied/);
  });

  it("tenant B can't read or write tenant A's Telegram rows", async () => {
    for (const role of ['app_dashboard', 'app_agent_visitor'] as const) {
      const seen = await asRole(role, TENANT_B, async (c) => {
        if (role === 'app_dashboard')
          await c.query(`select set_config('app.user_id', $1, true)`, [members[0]]);
        return {
          settings: (await c.query(`select tenant_id from telegram_settings`)).rows,
          chats: (await c.query(`select tenant_id from telegram_chats`)).rows,
          links: (await c.query(`select tenant_id from telegram_alert_links`)).rows,
          updated: (
            await c.query(
              `update telegram_settings set last_received_at = now() where tenant_id = $1`,
              [TENANT_A],
            )
          ).rowCount,
        };
      });
      expect(seen.settings).toEqual([{ tenant_id: TENANT_B }]);
      expect(seen.chats).toEqual([{ tenant_id: TENANT_B }]);
      expect(seen.links).toEqual([]);
      expect(seen.updated).toBe(0);
    }
    await expect(
      asRole('app_agent_visitor', TENANT_B, (c) =>
        c.query(
          `insert into telegram_chats (tenant_id, chat_id, bot_id, contact_id) values ($1, 1, 1, gen_random_uuid())`,
          [TENANT_A],
        ),
      ),
    ).rejects.toThrow(/row-level security/);
  });

  it('the visitor zone reads its own sealed credential only through channel_credential()', async () => {
    await owner.query(
      `update channel_connections set credential_ciphertext = '\\x01', credential_key_ref = 'local' where id = $1`,
      [connections[TENANT_A]],
    );
    const mine = await asRole('app_agent_visitor', TENANT_A, async (c) => {
      return (await c.query(`select key_ref from channel_credential($1)`, [connections[TENANT_A]]))
        .rows;
    });
    expect(mine).toEqual([{ key_ref: 'local' }]);
    const other = await asRole('app_agent_visitor', TENANT_B, async (c) => {
      return (await c.query(`select key_ref from channel_credential($1)`, [connections[TENANT_A]]))
        .rows;
    });
    expect(other).toEqual([]);
    await expect(
      asRole('app_dashboard', TENANT_A, (c) =>
        c.query(`select credential_ciphertext from channel_connections`),
      ),
    ).rejects.toThrow(/permission denied/);
  });
});

describe('contact identities and merges (FEAT-039)', () => {
  const seeded: Record<string, { survivor: string; merged: string; wording: string }> = {};
  const q = <T extends pg.QueryResultRow = { id: string }>(sql: string, args: unknown[] = []) =>
    owner.query<T>(sql, args);

  /** One contact with a conversation, a linked consent, an open lead and, optionally, Telegram. */
  const person = async (t: string, wording: string, name: string, telegram?: number) => {
    const contact = (
      await q(
        `insert into contacts (tenant_id, name, telegram_id) values ($1, $2, $3) returning id`,
        [t, name, telegram ?? null],
      )
    ).rows[0]!.id;
    const conversation = (
      await q(
        `insert into conversations (tenant_id, channel, visitor_id, contact_id)
         values ($1, 'widget', gen_random_uuid(), $2) returning id`,
        [t, contact],
      )
    ).rows[0]!.id;
    const consent = (
      await q(
        `insert into consents (tenant_id, contact_id, conversation_id, purpose, decision, wording_id, channel)
         values ($1, $2, $3, 'enquiry', 'agreed', $4, 'widget') returning id`,
        [t, contact, conversation, wording],
      )
    ).rows[0]!.id;
    await q(
      `insert into leads (tenant_id, contact_id, consent_id, conversation_id, need) values ($1, $2, $3, $4, 'Cake')`,
      [t, contact, consent, conversation],
    );
    if (telegram) {
      await q(
        `insert into telegram_chats (tenant_id, chat_id, bot_id, contact_id) values ($1, $2, 1, $3)`,
        [t, telegram, contact],
      );
      await q(
        `insert into contact_identities (tenant_id, contact_id, kind, value, source, verified_at)
         values ($1, $2, 'telegram', $3, 'telegram', now())`,
        [t, contact, String(telegram)],
      );
    }
    await q(
      `insert into audit_pii (tenant_id, contact_id, salt, data) values ($1, $2, '\\x01', '{}')`,
      [t, contact],
    );
    return contact;
  };

  /** Every contact-keyed row of the tenant, by contact, for before/after comparison. */
  const snapshot = async (t: string) => {
    const rows = async (sql: string) => (await q<Record<string, unknown>>(sql, [t])).rows;
    return {
      conversations: await rows(
        `select id, contact_id from conversations where tenant_id = $1 and contact_id is not null order by id`,
      ),
      consents: await rows(`select id, contact_id from consents where tenant_id = $1 order by id`),
      leads: await rows(
        `select id, contact_id, superseded_by, status from leads where tenant_id = $1 order by id`,
      ),
      chats: await rows(
        `select chat_id, contact_id from telegram_chats where tenant_id = $1 order by chat_id`,
      ),
      pii: await rows(
        `select id, contact_id from audit_pii where tenant_id = $1 and contact_id is not null order by id`,
      ),
      identities: await rows(
        `select id, contact_id from contact_identities where tenant_id = $1 order by id`,
      ),
      contacts: await rows(
        `select id, name, email, phone, telegram_id, telegram_username, merged_into, merged_at
         from contacts where tenant_id = $1 order by id`,
      ),
    };
  };

  beforeAll(async () => {
    for (const t of [TENANT_A, TENANT_B]) {
      const wording = (
        await q(
          `insert into wording_versions (tenant_id, kind, seq, content)
           values ($1, 'purpose_statement', coalesce((select max(seq) from wording_versions where tenant_id = $1 and kind = 'purpose_statement'), 0) + 1, '{"en":"To reply."}') returning id`,
          [t],
        )
      ).rows[0]!.id;
      const survivor = await person(t, wording, 'Siti');
      const merged = await person(t, wording, 'Siti T', t === TENANT_A ? 700001 : 700002);
      seeded[t] = { survivor, merged, wording };
    }
  });

  afterAll(async () => {
    for (const table of [
      'contact_merges',
      'contact_identities',
      'telegram_chats',
      'leads',
      'consents',
    ])
      await q(`delete from ${table}`);
    await q(`delete from audit_pii where contact_id is not null`);
    await q(`update conversations set contact_id = null`);
    await q(`update contacts set merged_into = null, merged_at = null`);
    await q(`delete from contacts`);
  });

  it("tenant B can't read A's identities or merges, add to them, or merge A's contacts", async () => {
    const a = seeded[TENANT_A]!;
    await q(
      `insert into contact_merges (tenant_id, survivor_id, merged_id, automatic, moved, undone_at)
       values ($1, $2, $3, false, '{}', now())`,
      [TENANT_A, a.survivor, a.merged],
    );
    for (const role of ['app_dashboard', 'app_agent_visitor'] as const) {
      const seen = await asRole(role, TENANT_B, async (c) => ({
        identities: (await c.query(`select tenant_id from contact_identities`)).rows,
        merges: (await c.query(`select tenant_id from contact_merges`)).rows,
      }));
      expect(seen.identities).toEqual([{ tenant_id: TENANT_B }]);
      expect(seen.merges).toEqual([]);
      await expect(
        asRole(role, TENANT_B, (c) =>
          c.query(`select contact_merge($1, $2, false, null)`, [a.survivor, a.merged]),
        ),
      ).rejects.toMatchObject({ code: 'KC000' });
      await expect(
        asRole(role, TENANT_B, (c) =>
          c.query(`select contact_merge($1, $2, false, null)`, [
            seeded[TENANT_B]!.survivor,
            a.merged,
          ]),
        ),
      ).rejects.toMatchObject({ code: 'KC000' });
    }
    await expect(
      asRole('app_agent_visitor', TENANT_B, (c) =>
        c.query(
          `insert into contact_identities (tenant_id, contact_id, kind, value, source)
           values ($1, $2, 'email', 'x@y.test', 'lead_form')`,
          [TENANT_A, a.survivor],
        ),
      ),
    ).rejects.toThrow(/row-level security/);
    await q(`delete from contact_merges`);
  });

  it("app roles can't re-key consents or set a contact's merge columns directly", async () => {
    const a = seeded[TENANT_A]!;
    await expect(
      asRole('app_dashboard', TENANT_A, (c) =>
        c.query(`update consents set contact_id = $1`, [a.survivor]),
      ),
    ).rejects.toThrow(/permission denied/);
    // The visitor zone links an unlinked consent once (lead capture), never re-keys a linked one.
    const rekeyed = await asRole('app_agent_visitor', TENANT_A, async (c) => {
      const linked = await c.query(`update consents set contact_id = $1 where contact_id = $2`, [
        a.survivor,
        a.merged,
      ]);
      const fresh = await c.query(
        `insert into consents (tenant_id, purpose, decision, wording_id, channel)
         values ($1, 'enquiry', 'agreed', $2, 'widget') returning id`,
        [TENANT_A, a.wording],
      );
      const link = await c.query(`update consents set contact_id = $1 where id = $2`, [
        a.survivor,
        fresh.rows[0].id,
      ]);
      return { linked: linked.rowCount, link: link.rowCount };
    });
    expect(rekeyed).toEqual({ linked: 0, link: 1 });
    for (const role of ['app_dashboard', 'app_agent_visitor'] as const) {
      await expect(
        asRole(role, TENANT_A, (c) =>
          c.query(`update contacts set merged_into = $1, merged_at = now() where id = $2`, [
            a.survivor,
            a.merged,
          ]),
        ),
      ).rejects.toThrow(/permission denied/);
      await expect(
        asRole(role, TENANT_A, (c) =>
          c.query(`update contact_identities set contact_id = $1`, [a.survivor]),
        ),
      ).rejects.toThrow(/permission denied/);
    }
  });

  it('a verified value has one owner; two lead-form contacts may share a typed one', async () => {
    const a = seeded[TENANT_A]!;
    await asRole('app_agent_visitor', TENANT_A, async (c) => {
      for (const contact of [a.survivor, a.merged])
        await c.query(
          `insert into contact_identities (tenant_id, contact_id, kind, value, source)
           values ($1, $2, 'email', 'shared@kaki.test', 'lead_form'), ($1, $2, 'phone', '+6591234567', 'lead_form')`,
          [TENANT_A, contact],
        );
      expect(
        (
          await c.query(
            `select count(*)::int as n from contact_identities where value = 'shared@kaki.test'`,
          )
        ).rows[0].n,
      ).toBe(2);
    });
    await expect(
      asRole('app_agent_visitor', TENANT_A, async (c) => {
        for (const contact of [a.survivor, a.merged])
          await c.query(
            `insert into contact_identities (tenant_id, contact_id, kind, value, source, verified_at)
             values ($1, $2, 'email', 'verified@kaki.test', 'email', now())`,
            [TENANT_A, contact],
          );
      }),
    ).rejects.toThrow(/contact_identities_verified_uq/);
    await expect(
      asRole('app_agent_visitor', TENANT_A, (c) =>
        c.query(
          `insert into contact_identities (tenant_id, contact_id, kind, value, source, verified_at)
           values ($1, $2, 'email', 'typed@kaki.test', 'lead_form', now())`,
          [TENANT_A, a.survivor],
        ),
      ),
    ).rejects.toThrow(/contact_identities_lead_form_ck/);
  });

  it('contact_merge moves every contact-keyed row and contact_unmerge restores exactly that, once', async () => {
    const a = seeded[TENANT_A]!;
    // The survivor already holds the merged contact's typed email: that row stays put.
    await q(
      `insert into contact_identities (tenant_id, contact_id, kind, value, source)
       values ($1, $2, 'email', 'both@kaki.test', 'lead_form'), ($1, $3, 'email', 'both@kaki.test', 'lead_form')`,
      [TENANT_A, a.survivor, a.merged],
    );
    await q(
      `update contacts set email = 'both@kaki.test', telegram_username = 'siti' where id = $1`,
      [a.merged],
    );
    const before = await snapshot(TENANT_A);
    const otherBefore = await snapshot(TENANT_B);

    const mergeId = await asRole('app_dashboard', TENANT_A, async (c) => {
      const id = (
        await c.query<{ id: string }>(`select contact_merge($1, $2, false, null) as id`, [
          a.survivor,
          a.merged,
        ])
      ).rows[0]!.id;
      await c.query('commit');
      await c.query('begin');
      return id;
    });
    const after = await snapshot(TENANT_A);
    const on = (rows: Record<string, unknown>[], id: string) =>
      rows.filter((r) => r.contact_id === id).length;
    expect(on(after.conversations, a.merged)).toBe(0);
    expect(on(after.consents, a.merged)).toBe(0);
    expect(on(after.leads, a.merged)).toBe(0);
    expect(on(after.chats, a.merged)).toBe(0);
    expect(on(after.pii, a.merged)).toBe(0);
    expect(on(after.conversations, a.survivor)).toBe(2);
    // Two open leads: the merged one points at the survivor's (D6).
    const open = after.leads.filter((l) => l.superseded_by === null);
    const superseded = after.leads.filter((l) => l.superseded_by !== null);
    expect(open.filter((l) => l.contact_id === a.survivor)).toHaveLength(1);
    expect(superseded).toHaveLength(1);
    expect(superseded[0]!.superseded_by).toBe(open.find((l) => l.contact_id === a.survivor)!.id);
    // The identical lead-form email stays on the merged contact; the Telegram ID moves.
    expect(on(after.identities, a.merged)).toBe(1);
    const survivorAfter = after.contacts.find((k) => k.id === a.survivor)!;
    expect(survivorAfter).toMatchObject({
      name: 'Siti',
      email: 'both@kaki.test',
      telegram_id: '700001',
      telegram_username: 'siti',
    });
    expect(after.contacts.find((k) => k.id === a.merged)!.merged_into).toBe(a.survivor);
    expect(await snapshot(TENANT_B)).toEqual(otherBefore);
    // A merged-away contact can't be merged again.
    await expect(
      asRole('app_dashboard', TENANT_A, (c) =>
        c.query(`select contact_merge($1, $2, false, null)`, [a.survivor, a.merged]),
      ),
    ).rejects.toMatchObject({ code: 'KC002' });
    await expect(
      asRole('app_dashboard', TENANT_A, (c) =>
        c.query(`select contact_merge($1, $1, false, null)`, [a.survivor]),
      ),
    ).rejects.toMatchObject({ code: 'KC001' });
    // Undo from the other zone's tenant is nothing; from A it restores every row.
    await expect(
      asRole('app_dashboard', TENANT_B, (c) =>
        c.query(`select contact_unmerge($1, null)`, [mergeId]),
      ),
    ).rejects.toMatchObject({ code: 'KC000' });
    await asRole('app_dashboard', TENANT_A, async (c) => {
      const restored = (await c.query(`select contact_unmerge($1, null) as id`, [mergeId])).rows[0]
        .id;
      expect(restored).toBe(a.merged);
      await c.query('commit');
      await c.query('begin');
    });
    const undone = await snapshot(TENANT_A);
    const strip = (s: Awaited<ReturnType<typeof snapshot>>) => ({
      ...s,
      contacts: s.contacts.map(({ merged_at: _m, ...k }) => k),
    });
    expect(strip(undone)).toEqual(strip(before));
    await expect(
      asRole('app_dashboard', TENANT_A, (c) =>
        c.query(`select contact_unmerge($1, null)`, [mergeId]),
      ),
    ).rejects.toMatchObject({ code: 'KC003' });
  });

  it('the backfill gives an existing Telegram contact a verified identity, typed values unverified ones', async () => {
    const migration = readFileSync(
      new URL('../drizzle/0055_contact_identity.sql', import.meta.url),
      'utf8',
    );
    const backfill = migration
      .slice(migration.indexOf('-- Backfill (§4)'))
      .split('--> statement-breakpoint')
      .map((s) => s.trim())
      .filter(Boolean);
    await owner.query('begin');
    try {
      const contact = (
        await q(
          `insert into contacts (tenant_id, telegram_id, email, phone) values ($1, 700099, 'old@kaki.test', '+6581234567') returning id`,
          [TENANT_A],
        )
      ).rows[0]!.id;
      await q(`delete from contact_identities`);
      for (const statement of backfill) await owner.query(statement);
      const { rows } = await q<{ kind: string; value: string; source: string; verified: boolean }>(
        `select kind, value, source, verified_at is not null as verified from contact_identities
         where contact_id = $1 order by kind`,
        [contact],
      );
      expect(rows).toEqual([
        { kind: 'email', value: 'old@kaki.test', source: 'lead_form', verified: false },
        { kind: 'phone', value: '+6581234567', source: 'lead_form', verified: false },
        { kind: 'telegram', value: '700099', source: 'telegram', verified: true },
      ]);
    } finally {
      await owner.query('rollback');
    }
  });
});

describe('channel handoff links (FEAT-038)', () => {
  const seeded: Record<string, { contact: string; conversation: string }> = {};
  const q = <T extends pg.QueryResultRow = { id: string }>(sql: string, args: unknown[] = []) =>
    owner.query<T>(sql, args);
  const link = (t: string, extra = '', values: unknown[] = []) =>
    q(
      `insert into handoff_links (tenant_id, conversation_id, contact_id, channel, email, created_at, expires_at)
       values ($1, $2, $3, ${extra || `'telegram', null, now(), now() + interval '30 minutes'`}) returning id`,
      [t, seeded[t]!.conversation, seeded[t]!.contact, ...values],
    );

  beforeAll(async () => {
    for (const t of [TENANT_A, TENANT_B]) {
      const contact = (
        await q(`insert into contacts (tenant_id, name) values ($1, 'Handoff') returning id`, [t])
      ).rows[0]!.id;
      const conversation = (
        await q(
          `insert into conversations (tenant_id, channel, visitor_id, contact_id)
           values ($1, 'widget', gen_random_uuid(), $2) returning id`,
          [t, contact],
        )
      ).rows[0]!.id;
      seeded[t] = { contact, conversation };
    }
  });

  afterAll(async () => {
    await q(`delete from handoff_links`);
    await q(`delete from contact_identities where source = 'link'`);
    for (const t of [TENANT_A, TENANT_B]) {
      await q(`delete from conversations where id = $1`, [seeded[t]!.conversation]);
      await q(`delete from contacts where id = $1`, [seeded[t]!.contact]);
    }
  });

  it("tenant B can't read, redeem or add to A's links; only the definer lookup crosses tenants", async () => {
    const a = (await link(TENANT_A)).rows[0]!.id;
    await link(TENANT_B);
    const seen = await asRole('app_agent_visitor', TENANT_B, async (c) => ({
      rows: (await c.query(`select tenant_id from handoff_links`)).rows,
      used: (await c.query(`update handoff_links set used_at = now() where id = $1`, [a])).rowCount,
      tenant: (await c.query(`select handoff_link_tenant($1) as t`, [a])).rows[0].t,
    }));
    expect(seen).toEqual({ rows: [{ tenant_id: TENANT_B }], used: 0, tenant: TENANT_A });
    await expect(
      asRole('app_agent_visitor', TENANT_B, (c) =>
        c.query(
          `insert into handoff_links (tenant_id, conversation_id, contact_id, channel, expires_at)
           values ($1, $2, $3, 'telegram', now() + interval '1 hour')`,
          [TENANT_A, seeded[TENANT_A]!.conversation, seeded[TENANT_A]!.contact],
        ),
      ),
    ).rejects.toThrow(/row-level security/);
    await expect(
      asRole('app_dashboard', TENANT_A, (c) => c.query(`select 1 from handoff_links`)),
    ).rejects.toThrow(/permission denied/);
    await expect(
      asRole('app_dashboard', null, (c) => c.query(`select handoff_link_tenant($1)`, [a])),
    ).rejects.toThrow(/permission denied/);
    // The visitor zone moves a conversation only through conversation_move_channel():
    // widget → telegram/email, at the expected version, in its own tenant.
    const conv = seeded[TENANT_A]!.conversation;
    const moves = await asRole('app_agent_visitor', TENANT_A, async (c) => {
      const v = (await c.query(`select version from conversations where id = $1`, [conv])).rows[0]
        .version as number;
      const call = async (to: string, version: number) =>
        (await c.query(`select conversation_move_channel($1, $2, $3) as v`, [conv, to, version]))
          .rows[0].v as number | null;
      const stale = await call('telegram', v + 5);
      const bad = await call('widget', v);
      const ok = await call('telegram', v);
      const again = await call('email', v + 1);
      const channel = (await c.query(`select channel from conversations where id = $1`, [conv]))
        .rows[0].channel;
      return { stale, bad, ok: ok === v + 1, again, channel };
    });
    expect(moves).toEqual({ stale: null, bad: null, ok: true, again: null, channel: 'telegram' });
    const fromB = await asRole('app_agent_visitor', TENANT_B, async (c) => {
      return (await c.query(`select conversation_move_channel($1, 'email', 0) as v`, [conv]))
        .rows[0].v;
    });
    expect(fromB).toBeNull();
    await expect(
      asRole('app_agent_visitor', TENANT_A, (c) =>
        c.query(`update handoff_links set email = 'x@y.test' where id = $1`, [a]),
      ),
    ).rejects.toThrow(/permission denied/);
    await q(`delete from handoff_links`);
  });

  it('an email link needs its address, a Telegram link has none; a link identity is verified', async () => {
    await expect(link(TENANT_A, `'email', null, now(), now() + interval '1 day'`)).rejects.toThrow(
      /handoff_links_email_ck/,
    );
    await expect(
      link(TENANT_A, `'telegram', 'a@b.test', now(), now() + interval '1 day'`),
    ).rejects.toThrow(/handoff_links_email_ck/);
    await expect(
      link(TENANT_A, `'email', 'Upper@b.test', now(), now() + interval '1 day'`),
    ).rejects.toThrow(/handoff_links_email_ck/);
    await link(TENANT_A, `'email', 'siti@b.test', now(), now() + interval '1 day'`);
    await expect(
      q(
        `insert into contact_identities (tenant_id, contact_id, kind, value, source)
         values ($1, $2, 'email', 'siti@b.test', 'link')`,
        [TENANT_A, seeded[TENANT_A]!.contact],
      ),
    ).rejects.toThrow(/contact_identities_link_ck/);
    for (const [kind, value] of [
      ['email', 'siti@b.test'],
      ['telegram', '7000099'],
    ])
      await q(
        `insert into contact_identities (tenant_id, contact_id, kind, value, source, verified_at)
         values ($1, $2, $3, $4, 'link', now())`,
        [TENANT_A, seeded[TENANT_A]!.contact, kind, value],
      );
    await q(`delete from handoff_links`);
  });

  it('handoff_links_purge() deletes only links 7 days past expiry, across tenants, and only for the scheduler', async () => {
    const old = `now() - interval '9 days', now() - interval '8 days'`;
    const recent = `now() - interval '7 days', now() - interval '6 days'`;
    for (const t of [TENANT_A, TENANT_B]) {
      await link(t, `'telegram', null, ${old}`);
      await link(t, `'telegram', null, ${recent}`);
      await link(t);
    }
    const n = await asRole('app_outbox', null, async (c) => {
      await c.query(`select handoff_links_purge()`);
      return (await c.query<{ n: number }>(`select handoff_links_purge() as n`)).rows[0]!.n;
    });
    expect(n).toBe(0);
    const first = await asRole('app_outbox', null, async (c) => {
      return (await c.query<{ n: number }>(`select handoff_links_purge() as n`)).rows[0]!.n;
    });
    expect(first).toBe(2);
    for (const role of ['app_agent_visitor', 'app_dashboard'] as const)
      await expect(
        asRole(role, TENANT_A, (c) => c.query(`select handoff_links_purge()`)),
      ).rejects.toThrow(/permission denied/);
    await q(`delete from handoff_links`);
  });

  it('deleting a contact deletes its links', async () => {
    const extra = (
      await q(`insert into contacts (tenant_id, name) values ($1, 'Gone') returning id`, [TENANT_A])
    ).rows[0]!.id;
    await q(
      `insert into handoff_links (tenant_id, conversation_id, contact_id, channel, expires_at)
       values ($1, $2, $3, 'telegram', now() + interval '1 hour')`,
      [TENANT_A, seeded[TENANT_A]!.conversation, extra],
    );
    await q(`delete from contacts where id = $1`, [extra]);
    expect((await q(`select id from handoff_links`)).rowCount).toBe(0);
  });
});

describe('conversation memory (FEAT-026)', () => {
  const conv: Record<string, string> = {};
  const q = <T extends pg.QueryResultRow = { id: string }>(sql: string, args: unknown[] = []) =>
    owner.query<T>(sql, args);
  const memory = (t: string, seq: number, extra = '{"visitorName":"Siti"}') =>
    q(
      `insert into conversation_summaries (tenant_id, conversation_id, upto_seq, memory, messages_folded)
       values ($1, $2, $3, $4::jsonb, 10) returning id`,
      [t, conv[t], seq, extra],
    );

  beforeAll(async () => {
    for (const t of [TENANT_A, TENANT_B]) {
      conv[t] = (
        await q(
          `insert into conversations (tenant_id, channel, visitor_id) values ($1, 'widget', gen_random_uuid()) returning id`,
          [t],
        )
      ).rows[0]!.id;
      await memory(t, 10);
    }
  });

  afterAll(async () => {
    for (const t of [TENANT_A, TENANT_B])
      await q(`delete from conversations where id = $1`, [conv[t]]);
  });

  it("tenant B can't read or add to A's memories; visitor zone selects and inserts, dashboard only selects", async () => {
    const seen = await asRole('app_agent_visitor', TENANT_B, async (c) => ({
      rows: (await c.query(`select tenant_id from conversation_summaries`)).rows,
      inserted: (
        await c.query(
          `insert into conversation_summaries (tenant_id, conversation_id, upto_seq, memory, messages_folded)
           values ($1, $2, 20, '{}'::jsonb, 10)`,
          [TENANT_B, conv[TENANT_B]],
        )
      ).rowCount,
    }));
    expect(seen).toEqual({ rows: [{ tenant_id: TENANT_B }], inserted: 1 });
    await expect(
      asRole('app_agent_visitor', TENANT_B, (c) =>
        c.query(
          `insert into conversation_summaries (tenant_id, conversation_id, upto_seq, memory, messages_folded)
           values ($1, $2, 20, '{}'::jsonb, 10)`,
          [TENANT_A, conv[TENANT_A]],
        ),
      ),
    ).rejects.toThrow(/row-level security/);
    for (const stmt of [
      `update conversation_summaries set upto_seq = 11`,
      `delete from conversation_summaries`,
    ]) {
      await expect(asRole('app_agent_visitor', TENANT_A, (c) => c.query(stmt))).rejects.toThrow(
        /permission denied/,
      );
    }
    const dash = await asRole(
      'app_dashboard',
      TENANT_A,
      async (c) => (await c.query(`select tenant_id from conversation_summaries`)).rows,
    );
    expect(dash).toEqual([{ tenant_id: TENANT_A }]);
    await expect(
      asRole('app_dashboard', TENANT_A, (c) =>
        c.query(
          `insert into conversation_summaries (tenant_id, conversation_id, upto_seq, memory, messages_folded)
           values ($1, $2, 30, '{}'::jsonb, 10)`,
          [TENANT_A, conv[TENANT_A]],
        ),
      ),
    ).rejects.toThrow(/permission denied/);
  });

  it('one row per upto_seq, bounded object memory, and rows go with their conversation', async () => {
    await expect(memory(TENANT_A, 10)).rejects.toThrow(/conversation_summaries_upto_uq/);
    await expect(memory(TENANT_A, 20, '[]')).rejects.toThrow(/conversation_summaries_memory_ck/);
    await expect(
      memory(TENANT_A, 20, JSON.stringify({ notes: ['x'.repeat(4000)] })),
    ).rejects.toThrow(/conversation_summaries_memory_ck/);
    const extra = (
      await q(
        `insert into conversations (tenant_id, channel, visitor_id) values ($1, 'widget', gen_random_uuid()) returning id`,
        [TENANT_A],
      )
    ).rows[0]!.id;
    await q(
      `insert into conversation_summaries (tenant_id, conversation_id, upto_seq, memory, messages_folded)
       values ($1, $2, 10, '{}'::jsonb, 10)`,
      [TENANT_A, extra],
    );
    await q(`delete from conversations where id = $1`, [extra]);
    const left = await q<{ n: string }>(
      `select count(*) as n from conversation_summaries where conversation_id = $1`,
      [extra],
    );
    expect(left.rows[0]!.n).toBe('0');
  });
});

describe('web context tracking (FEAT-029)', () => {
  const q = <T extends pg.QueryResultRow = { id: string }>(sql: string, args: unknown[] = []) =>
    owner.query<T>(sql, args);
  const visitor = { [TENANT_A]: randomUUID(), [TENANT_B]: randomUUID() };
  const event = (t: string, viewedAt = 'now()') =>
    q(
      `insert into visitor_events (tenant_id, id, visitor_id, session_id, path, consented, viewed_at)
       values ($1, gen_random_uuid(), $2, gen_random_uuid(), '/menu', false, ${viewedAt}) returning id`,
      [t, visitor[t]],
    );
  const choice = (t: string, decidedAt = 'now()') =>
    q(
      `insert into visitor_tracking_choices (tenant_id, visitor_id, choice, wording, decided_at)
       values ($1, $2, 'accepted', 'v1', ${decidedAt})
       on conflict (tenant_id, visitor_id) do update set decided_at = excluded.decided_at`,
      [t, visitor[t]],
    );

  afterAll(async () => {
    await q(`delete from visitor_events`);
    await q(`delete from visitor_tracking_choices`);
  });

  it("tenant B can't read or write tenant A's events or choices", async () => {
    const a = (await event(TENANT_A)).rows[0]!.id;
    await choice(TENANT_A);
    for (const role of ['app_agent_visitor', 'app_dashboard'] as const) {
      const seen = await asRole(role, TENANT_B, async (c) => ({
        events: (await c.query(`select 1 from visitor_events`)).rowCount,
        choices: (await c.query(`select 1 from visitor_tracking_choices`)).rowCount,
      }));
      expect(seen).toEqual({ events: 0, choices: 0 });
    }
    const writes = await asRole('app_agent_visitor', TENANT_B, async (c) => ({
      engage: (await c.query(`update visitor_events set dwell_ms = 5 where id = $1`, [a])).rowCount,
      del: (await c.query(`delete from visitor_events where id = $1`, [a])).rowCount,
      choice: (
        await c.query(
          `update visitor_tracking_choices set choice = 'declined' where visitor_id = $1`,
          [visitor[TENANT_A]],
        )
      ).rowCount,
    }));
    expect(writes).toEqual({ engage: 0, del: 0, choice: 0 });
    await expect(
      asRole('app_agent_visitor', TENANT_B, (c) =>
        c.query(
          `insert into visitor_events (tenant_id, id, visitor_id, session_id, path, consented, viewed_at)
           values ($1, gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), '/x', false, now())`,
          [TENANT_A],
        ),
      ),
    ).rejects.toThrow(/row-level security/);
    const own = await asRole('app_agent_visitor', TENANT_A, async (c) => ({
      engage: (
        await c.query(`update visitor_events set dwell_ms = 5, scroll_pct = 40 where id = $1`, [a])
      ).rowCount,
      read: (await c.query(`select 1 from visitor_tracking_choices`)).rowCount,
    }));
    expect(own).toEqual({ engage: 1, read: 1 });
    await q(`delete from visitor_events`);
    await q(`delete from visitor_tracking_choices`);
  });

  it('the visitor zone can update only dwell and scroll; the dashboard only reads', async () => {
    const a = (await event(TENANT_A)).rows[0]!.id;
    for (const col of [
      `path = '/other'`,
      `consented = true`,
      `viewed_at = now()`,
      `visitor_id = gen_random_uuid()`,
    ])
      await expect(
        asRole('app_agent_visitor', TENANT_A, (c) =>
          c.query(`update visitor_events set ${col} where id = $1`, [a]),
        ),
      ).rejects.toThrow(/permission denied/);
    for (const sql of [
      `update visitor_events set dwell_ms = 1`,
      `delete from visitor_events`,
      `insert into visitor_tracking_choices (tenant_id, visitor_id, choice, wording) values ('${TENANT_A}', gen_random_uuid(), 'accepted', 'v1')`,
    ])
      await expect(asRole('app_dashboard', TENANT_A, (c) => c.query(sql))).rejects.toThrow(
        /permission denied/,
      );
    await q(`delete from visitor_events`);
  });

  it('the dashboard sets the tracking mode and the visitor zone reads it', async () => {
    const out = await asRole(
      'app_dashboard',
      TENANT_A,
      async (c) =>
        (
          await c.query(
            `update widget_settings set tracking_enabled = true, tracking_consent_mode = true, tracking_updated_at = now()`,
          )
        ).rowCount,
    );
    expect(out).toBe(1);
    const read = await asRole(
      'app_agent_visitor',
      TENANT_A,
      async (c) =>
        (await c.query(`select tracking_enabled, tracking_consent_mode from widget_settings`)).rows,
    );
    expect(read).toEqual([{ tracking_enabled: true, tracking_consent_mode: false }]);
    await expect(
      asRole('app_agent_visitor', TENANT_A, (c) =>
        c.query(`update widget_settings set tracking_enabled = false`),
      ),
    ).rejects.toThrow(/permission denied/);
  });

  it('paths start with a slash and fit 512 characters', async () => {
    const conv = (await q(`select id from conversations where tenant_id = $1 limit 1`, [TENANT_A]))
      .rows[0]!.id;
    const msg = (page: string) =>
      q(
        `insert into messages (tenant_id, conversation_id, author, body, page_path) values ($1, $2, 'visitor', 'hi', $3)`,
        [TENANT_A, conv, page],
      );
    await expect(msg('menu')).rejects.toThrow(/messages_page_path_ck/);
    await expect(msg('/' + 'x'.repeat(512))).rejects.toThrow(/messages_page_path_ck/);
    await expect(
      q(
        `insert into visitor_events (tenant_id, id, visitor_id, session_id, path, consented, viewed_at)
         values ($1, gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), 'menu', false, now())`,
        [TENANT_A],
      ),
    ).rejects.toThrow(/visitor_events_path_ck/);
    const e = (await event(TENANT_A)).rows[0]!.id;
    await expect(
      q(`update visitor_events set scroll_pct = 101 where id = $1`, [e]),
    ).rejects.toThrow(/visitor_events_engage_ck/);
    await q(`delete from messages where page_path is not null`);
    await q(`delete from visitor_events`);
  });

  it('visitor_events_purge() deletes events past 180 days and choices past 13 months, for the scheduler only', async () => {
    for (const t of [TENANT_A, TENANT_B]) {
      await event(t, `now() - interval '181 days'`);
      await event(t, `now() - interval '179 days'`);
    }
    await choice(TENANT_A, `now() - interval '14 months'`);
    await choice(TENANT_B, `now() - interval '12 months'`);
    const n = await asRole('app_outbox', null, async (c) => {
      const first = (await c.query<{ n: number }>(`select visitor_events_purge() as n`)).rows[0]!.n;
      const left = (await c.query<{ n: number }>(`select visitor_events_purge() as n`)).rows[0]!.n;
      return { first, left };
    });
    expect(n).toEqual({ first: 3, left: 0 });
    for (const role of ['app_agent_visitor', 'app_dashboard'] as const)
      await expect(
        asRole(role, TENANT_A, (c) => c.query(`select visitor_events_purge()`)),
      ).rejects.toThrow(/permission denied/);
  });
});

describe('data-subject requests (FEAT-061)', () => {
  const q = <T extends pg.QueryResultRow = { id: string }>(sql: string, args: unknown[] = []) =>
    owner.query<T>(sql, args);
  const request = (t: string, receivedOn = `current_date`) =>
    q(
      `insert into dsr_requests (tenant_id, type, source, received_on, requester_email, created_by)
       values ($1, 'deletion', 'dashboard', ${receivedOn}, 'mei@example.com', gen_random_uuid()) returning id`,
      [t],
    );

  afterAll(async () => {
    await q(`delete from dsr_requests`);
  });

  it("tenant B can't see, change or insert tenant A's requests", async () => {
    const a = (await request(TENANT_A)).rows[0]!.id;
    for (const role of ['app_agent_visitor', 'app_dashboard'] as const) {
      const seen = await asRole(
        role,
        TENANT_B,
        async (c) => (await c.query(`select id from dsr_requests`)).rowCount,
      );
      expect(seen).toBe(0);
    }
    const changed = await asRole(
      'app_dashboard',
      TENANT_B,
      async (c) =>
        (await c.query(`update dsr_requests set note = 'x' where id = $1`, [a])).rowCount,
    );
    expect(changed).toBe(0);
    await expect(
      asRole('app_dashboard', TENANT_B, (c) =>
        c.query(
          `insert into dsr_requests (tenant_id, type, source, received_on, requester_email, created_by)
           values ($1, 'access', 'dashboard', current_date, 'x@example.com', gen_random_uuid())`,
          [TENANT_A],
        ),
      ),
    ).rejects.toThrow(/row-level security/);
    const due = await q<{ due: string }>(
      `select (due_on - received_on)::text as due from dsr_requests where id = $1`,
      [a],
    );
    expect(due.rows[0]!.due).toBe('30');
  });

  it('the visitor zone opens only conversation requests, one live per conversation', async () => {
    const conv = randomUUID();
    const open = (c: pg.Client, source = 'conversation') =>
      c.query(
        `insert into dsr_requests (tenant_id, type, source, received_on, conversation_id)
         values ($1, 'deletion', $2, current_date, $3)
         on conflict (tenant_id, conversation_id) where status in ('open', 'verified') do nothing
         returning id`,
        [TENANT_A, source, conv],
      );
    const n = await asRole('app_agent_visitor', TENANT_A, async (c) => [
      (await open(c)).rowCount,
      (await open(c)).rowCount,
    ]);
    expect(n).toEqual([1, 0]);
    await expect(
      asRole('app_agent_visitor', TENANT_A, (c) => open(c, 'dashboard')),
    ).rejects.toThrow(/row-level security/);
    await expect(
      asRole('app_agent_visitor', TENANT_A, (c) => c.query(`select note from dsr_requests`)),
    ).rejects.toThrow(/permission denied/);
  });

  it("the dashboard can't delete stored data directly, only through dsr_erase()", async () => {
    for (const sql of [
      `delete from messages`,
      `delete from conversations`,
      `delete from contacts`,
      `delete from dsr_requests`,
    ])
      await expect(asRole('app_dashboard', TENANT_A, (c) => c.query(sql))).rejects.toThrow(
        /permission denied/,
      );
    for (const role of ['app_agent_visitor', 'app_outbox'] as const)
      await expect(
        asRole(role, TENANT_A, (c) =>
          c.query(`select dsr_erase(gen_random_uuid(), '{}', '{}', '{}', '{}')`),
        ),
      ).rejects.toThrow(/permission denied/);
    const a = (await request(TENANT_A)).rows[0]!.id;
    // Not verified yet: refused.
    await expect(
      asRole('app_dashboard', TENANT_A, (c) =>
        c.query(`select dsr_erase($1, '{}', '{}', '{}', '{}')`, [a]),
      ),
    ).rejects.toThrow(/not a verified deletion request/);
    // Another tenant's request is not found.
    await expect(
      asRole('app_dashboard', TENANT_B, (c) =>
        c.query(`select dsr_erase($1, '{}', '{}', '{}', '{}')`, [a]),
      ),
    ).rejects.toThrow(/request not found/);
  });

  it("the dashboard still can't write contacts, leads or identities directly, only through dsr_correct()", async () => {
    for (const sql of [
      `update contacts set email = 'x@y.co'`,
      `update leads set need = 'x'`,
      `delete from contact_identities`,
      `insert into contact_identities (tenant_id, contact_id, kind, value, source) values ('${TENANT_A}', gen_random_uuid(), 'email', 'x@y.co', 'lead_form')`,
    ])
      await expect(asRole('app_dashboard', TENANT_A, (c) => c.query(sql))).rejects.toThrow(
        /permission denied/,
      );
    const a = (await request(TENANT_A)).rows[0]!.id;
    await expect(
      asRole('app_dashboard', TENANT_A, (c) =>
        c.query(`select dsr_correct($1, gen_random_uuid(), '{}', null, null)`, [a]),
      ),
    ).rejects.toThrow(/not a verified correction request/);
    await expect(
      asRole('app_agent_visitor', TENANT_A, (c) =>
        c.query(`select dsr_correct($1, gen_random_uuid(), '{}', null, null)`, [a]),
      ),
    ).rejects.toThrow(/permission denied/);
  });

  it('dsr_queue_due_alerts() marks requests within 7 days of due once, for the scheduler only', async () => {
    await q(`delete from dsr_requests`);
    const soon = (await request(TENANT_A, `current_date - 24`)).rows[0]!.id;
    await request(TENANT_A, `current_date - 20`);
    const other = (await request(TENANT_B, `current_date - 23`)).rows[0]!.id;
    const closed = (await request(TENANT_B, `current_date - 25`)).rows[0]!.id;
    await q(
      `update dsr_requests set status = 'closed', closed_at = now(), close_reason = 'dup' where id = $1`,
      [closed],
    );
    const rows = await asRole('app_outbox', null, async (c) => [
      (await c.query<{ id: string }>(`select id from dsr_queue_due_alerts()`)).rows.map(
        (r) => r.id,
      ),
      (await c.query(`select id from dsr_queue_due_alerts()`)).rowCount,
    ]);
    expect(new Set(rows[0] as string[])).toEqual(new Set([soon, other]));
    expect(rows[1]).toBe(0);
    for (const role of ['app_agent_visitor', 'app_dashboard'] as const)
      await expect(
        asRole(role, TENANT_A, (c) => c.query(`select dsr_queue_due_alerts()`)),
      ).rejects.toThrow(/permission denied/);
  });
});

describe('retention settings (FEAT-059)', () => {
  const q = <T extends pg.QueryResultRow = { id: string }>(sql: string, args: unknown[] = []) =>
    owner.query<T>(sql, args);
  // 04:00 Singapore time today, and 02:00 (before the window).
  const at = (hour: number) =>
    `(date_trunc('day', now() at time zone 'Asia/Singapore') + interval '${hour} hours') at time zone 'Asia/Singapore'`;

  // Like asRole, but commits.
  const committed = async <T>(tenantId: string | null, fn: (c: pg.Client) => Promise<T>) => {
    const c = new pg.Client({ connectionString: tdb.urlFor('app_outbox') });
    await c.connect();
    try {
      await c.query('begin');
      if (tenantId) await c.query(`select set_config('app.tenant_id', $1, true)`, [tenantId]);
      const out = await fn(c);
      await c.query('commit');
      return out;
    } finally {
      await c.end();
    }
  };

  afterAll(async () => {
    await q(`delete from retention_settings`);
  });

  it("tenant B can't read or write tenant A's row; the dashboard sets only the periods", async () => {
    await q(`delete from retention_settings`);
    await asRole('app_dashboard', TENANT_A, (c) =>
      c.query(
        `insert into retention_settings (tenant_id, conversation_months, version) values ($1, 12, 1)`,
        [TENANT_A],
      ),
    );
    await q(
      `insert into retention_settings (tenant_id, conversation_months, version) values ($1, 12, 1)`,
      [TENANT_A],
    );
    const seen = await asRole(
      'app_dashboard',
      TENANT_B,
      async (c) => (await c.query(`select * from retention_settings`)).rowCount,
    );
    expect(seen).toBe(0);
    const changed = await asRole(
      'app_dashboard',
      TENANT_B,
      async (c) => (await c.query(`update retention_settings set lead_months = 6`)).rowCount,
    );
    expect(changed).toBe(0);
    await expect(
      asRole('app_dashboard', TENANT_B, (c) =>
        c.query(`insert into retention_settings (tenant_id) values ($1)`, [TENANT_A]),
      ),
    ).rejects.toThrow(/row-level security/);
    await expect(
      asRole('app_dashboard', TENANT_A, (c) =>
        c.query(`update retention_settings set run_complete = true, last_run_on = current_date`),
      ),
    ).rejects.toThrow(/permission denied/);
    await expect(
      asRole('app_dashboard', TENANT_B, (c) =>
        c.query(
          `insert into retention_settings (tenant_id, last_run_on) values ($1, current_date)`,
          [TENANT_B],
        ),
      ),
    ).rejects.toThrow(/row-level security/);
    await expect(
      asRole('app_dashboard', TENANT_A, (c) =>
        c.query(`update retention_settings set conversation_months = 25`),
      ),
    ).rejects.toThrow(/retention_settings_months_ck/);
  });

  it('only the scheduler runs the purge functions; the dashboard only previews', async () => {
    for (const role of ['app_dashboard', 'app_agent_visitor'] as const) {
      await expect(
        asRole(role, TENANT_A, (c) => c.query(`select retention_purge_batch($1, 10)`, [TENANT_A])),
      ).rejects.toThrow(/permission denied/);
      await expect(
        asRole(role, TENANT_A, (c) => c.query(`select * from retention_claim_due(now())`)),
      ).rejects.toThrow(/permission denied/);
      await expect(
        asRole(role, TENANT_A, (c) =>
          c.query(`select retention_finish_run($1, current_date, '{}', true)`, [TENANT_A]),
        ),
      ).rejects.toThrow(/permission denied/);
    }
    await expect(
      asRole('app_agent_visitor', TENANT_A, (c) => c.query(`select retention_preview(24, 24, 10)`)),
    ).rejects.toThrow(/permission denied/);
    const preview = await asRole(
      'app_dashboard',
      TENANT_A,
      async (c) => (await c.query(`select retention_preview(24, 24, 10) as p`)).rows[0].p,
    );
    expect(preview).toEqual({ conversations: 0, leads: 0, capped: false });
    // The outbox zone runs a batch only for the tenant it set.
    const out = await asRole(
      'app_outbox',
      TENANT_A,
      async (c) =>
        (await c.query(`select retention_purge_batch($1, 10) as r`, [TENANT_A])).rows[0].r,
    );
    expect(out).toMatchObject({ objectKeys: [], more: false });
    await expect(
      asRole('app_outbox', TENANT_B, (c) =>
        c.query(`select retention_purge_batch($1, 10)`, [TENANT_A]),
      ),
    ).rejects.toThrow(/tenant mismatch/);
    await expect(
      asRole('app_outbox', null, (c) =>
        c.query(`select retention_purge_batch($1, 10)`, [TENANT_A]),
      ),
    ).rejects.toThrow(/tenant mismatch/);
  });

  it('retention_claim_due() waits for 03:00 SGT, creates default rows and skips finished runs', async () => {
    await q(`delete from retention_settings`);
    const early = await asRole(
      'app_outbox',
      null,
      async (c) => (await c.query(`select * from retention_claim_due(${at(2)})`)).rowCount,
    );
    expect(early).toBe(0);
    expect((await q(`select 1 from retention_settings`)).rowCount).toBe(0);
    const claimed = await committed(
      null,
      async (c) =>
        (
          await c.query<{ tenant_id: string; conversation_months: number }>(
            `select * from retention_claim_due(${at(4)})`,
          )
        ).rows,
    );
    expect(claimed.map((r) => r.tenant_id).sort()).toEqual([TENANT_A, TENANT_B].sort());
    expect(claimed[0]!.conversation_months).toBe(24);
    // Tenant A's run finishes; B's stops incomplete, so only B is claimed again.
    for (const [t, complete] of [
      [TENANT_A, true],
      [TENANT_B, false],
    ] as const)
      await committed(t, (c) =>
        c.query(
          `select retention_finish_run($1, (${at(4)} at time zone 'Asia/Singapore')::date, '{"conversations": 2}', $2)`,
          [t, complete],
        ),
      );
    const again = await asRole(
      'app_outbox',
      null,
      async (c) =>
        (await c.query<{ tenant_id: string }>(`select * from retention_claim_due(${at(4)})`)).rows,
    );
    expect(again.map((r) => r.tenant_id)).toEqual([TENANT_B]);
    const row = await q<{ last_counts: Record<string, number>; run_complete: boolean }>(
      `select last_counts, run_complete from retention_settings where tenant_id = $1`,
      [TENANT_A],
    );
    expect(row.rows[0]).toEqual({ last_counts: { conversations: 2 }, run_complete: true });
  });
});

describe('tenant exports and the export zone (FEAT-062)', () => {
  const q = <T extends pg.QueryResultRow = { id: string }>(sql: string, args: unknown[] = []) =>
    owner.query<T>(sql, args);
  const ownerOf = async (t: string) =>
    (
      await q<{ user_id: string }>(`select user_id from memberships where tenant_id = $1 limit 1`, [
        t,
      ])
    ).rows[0]!.user_id;

  afterAll(async () => {
    await q(`delete from outbox where payload->>'kind' = 'export_delete'`);
    await q(`delete from tenant_exports`);
  });

  it("tenant B can't see A's export; the dashboard inserts requests and counts downloads only", async () => {
    await q(`delete from tenant_exports`);
    const userA = await ownerOf(TENANT_A);
    await asRole('app_dashboard', TENANT_A, async (c) => {
      await c.query(`insert into tenant_exports (tenant_id, requested_by) values ($1, $2)`, [
        TENANT_A,
        userA,
      ]);
      expect((await c.query(`update tenant_exports set downloads = downloads + 1`)).rowCount).toBe(
        1,
      );
    });
    await q(`insert into tenant_exports (tenant_id, requested_by) values ($1, $2)`, [
      TENANT_A,
      userA,
    ]);
    for (const role of ['app_dashboard', 'app_export'] as const) {
      const seen = await asRole(
        role,
        TENANT_B,
        async (c) => (await c.query(`select * from tenant_exports`)).rowCount,
      );
      expect(seen, role).toBe(0);
    }
    await expect(
      asRole('app_dashboard', TENANT_B, (c) =>
        c.query(`insert into tenant_exports (tenant_id, requested_by) values ($1, $2)`, [
          TENANT_A,
          userA,
        ]),
      ),
    ).rejects.toThrow(/row-level security/);
    for (const stmt of [
      `update tenant_exports set status = 'running'`,
      `update tenant_exports set object_key = 'x'`,
      `insert into tenant_exports (tenant_id, requested_by, status) values ('${TENANT_A}', '${userA}', 'ready')`,
      `delete from tenant_exports`,
    ])
      await expect(
        asRole('app_dashboard', TENANT_A, (c) => c.query(stmt)),
        stmt,
      ).rejects.toThrow(/permission denied/);
  });

  it('allows one live export per tenant and keeps ready and failed rows consistent', async () => {
    await q(`delete from tenant_exports`);
    const userA = await ownerOf(TENANT_A);
    await q(`insert into tenant_exports (tenant_id, requested_by) values ($1, $2)`, [
      TENANT_A,
      userA,
    ]);
    await expect(
      q(`insert into tenant_exports (tenant_id, requested_by, status) values ($1, $2, 'running')`, [
        TENANT_A,
        userA,
      ]),
    ).rejects.toThrow(/tenant_exports_live_uq/);
    // Tenant B has its own live export; finished ones don't count.
    await q(`insert into tenant_exports (tenant_id, requested_by) values ($1, gen_random_uuid())`, [
      TENANT_B,
    ]);
    await q(
      `insert into tenant_exports (tenant_id, requested_by, status, failure) values ($1, $2, 'failed', 'internal')`,
      [TENANT_A, userA],
    );
    await expect(
      q(`insert into tenant_exports (tenant_id, requested_by, status) values ($1, $2, 'ready')`, [
        TENANT_A,
        userA,
      ]),
    ).rejects.toThrow(/tenant_exports_ready_ck/);
    await expect(
      q(`insert into tenant_exports (tenant_id, requested_by, status) values ($1, $2, 'failed')`, [
        TENANT_A,
        userA,
      ]),
    ).rejects.toThrow(/tenant_exports_failed_ck/);
  });

  it('app_export reads only its tenant, never omitted columns, and writes only progress, audit and alerts', async () => {
    await q(`delete from tenant_exports`);
    const userA = await ownerOf(TENANT_A);
    const { rows } = await q(
      `insert into tenant_exports (tenant_id, requested_by) values ($1, $2) returning id`,
      [TENANT_A, userA],
    );
    const id = rows[0]!.id;
    await asRole('app_export', TENANT_A, async (c) => {
      expect((await c.query(`select body from messages`)).rows.length).toBeGreaterThan(0);
      expect(
        (await c.query(`select tenant_id from messages where tenant_id = $1`, [TENANT_B])).rowCount,
      ).toBe(0);
      const team = await c.query<{ email: string; role: string }>(
        `select email, role from export_team()`,
      );
      expect(team.rows).toEqual([{ email: 'owner@kaki-bakery.test', role: 'owner' }]);
      const upd = await c.query(
        `update tenant_exports set status = 'running', attempt = attempt + 1, step = 'kb', progress_done = 0, progress_total = 10 where id = $1`,
        [id],
      );
      expect(upd.rowCount).toBe(1);
    });
    for (const stmt of [
      `select gap_embedding from messages`,
      `select upload_key from kb_sources`,
      `select credential_ciphertext from channel_connections`,
      `select cost_governor_step from tenants`,
      `select * from audit_pii`,
      `select * from kb_chunks`,
      `select * from telegram_settings`,
      `select * from email_settings`,
      `select * from invitations`,
      `select email from users`,
      `update tenant_exports set downloads = 5`,
      `update tenant_exports set requested_by = gen_random_uuid()`,
      `insert into tenant_exports (tenant_id, requested_by) values ('${TENANT_A}', '${userA}')`,
      `delete from tenant_exports`,
      `delete from messages`,
      `delete from audit_entries`,
      `update contacts set name = 'x'`,
      `update conversations set status = 'closed'`,
      `insert into contacts (tenant_id, name) values ('${TENANT_A}', 'x')`,
    ])
      await expect(
        asRole('app_export', TENANT_A, (c) => c.query(stmt)),
        stmt,
      ).rejects.toThrow(/permission denied/);
    // B's context can't touch A's export.
    const touched = await asRole(
      'app_export',
      TENANT_B,
      async (c) =>
        (await c.query(`update tenant_exports set step = 'kb' where id = $1`, [id])).rowCount,
    );
    expect(touched).toBe(0);
    // The alert and outbox inserts it needs work under its tenant.
    await asRole('app_export', TENANT_A, async (c) => {
      await c.query(
        `insert into notifications (tenant_id, user_id, channel, kind, subject_type, subject_id, dedupe_key)
         select $1, $2, ch, 'export_ready', 'export', $3::uuid, 'export_ready:' || $3::text from unnest(alert_channels()) ch
         on conflict (tenant_id, user_id, channel, dedupe_key) do nothing`,
        [TENANT_A, userA, id],
      );
      await c.query(
        `insert into outbox (tenant_id, id, topic, group_key, payload) values ($1, gen_random_uuid(), 'ingest', 'x', '{}')`,
        [TENANT_A],
      );
      await c.query(`select * from audit_head_lock()`);
    });
  });

  it('tenant_exports_sweep() expires ready exports (queueing deletion) and times out stale ones, across tenants', async () => {
    await q(`delete from tenant_exports`);
    const userA = await ownerOf(TENANT_A);
    const ins = async (t: string, cols: string, vals: string) =>
      (
        await q(
          `insert into tenant_exports (tenant_id, requested_by, ${cols}) values ($1, $2, ${vals}) returning id`,
          [t, userA],
        )
      ).rows[0]!.id;
    const expired = await ins(
      TENANT_A,
      'status, object_key, ready_at, expires_at, requested_at',
      `'ready', 'exports/a/1.zip', now() - interval '25 hours', now() - interval '1 hour', now() - interval '26 hours'`,
    );
    const fresh = await ins(
      TENANT_A,
      'status, object_key, ready_at, expires_at',
      `'ready', 'exports/a/2.zip', now(), now() + interval '24 hours'`,
    );
    const stale = await ins(
      TENANT_B,
      'status, requested_at',
      `'running', now() - interval '3 hours'`,
    );
    const queued = await ins(TENANT_B, 'requested_at', `now() - interval '1 hour'`).catch(
      () => null,
    );
    expect(queued).toBeNull(); // B already has a live (running) export
    const out = await asRole(
      'app_outbox',
      null,
      async (c) =>
        (
          await c.query<{ export_id: string; action: string; object_key: string | null }>(
            `select export_id, action, object_key from tenant_exports_sweep(now()) order by action`,
          )
        ).rows,
    );
    expect(out).toEqual([
      { export_id: expired, action: 'expired', object_key: 'exports/a/1.zip' },
      { export_id: stale, action: 'timed_out', object_key: null },
    ]);
    // Committed run: statuses change and one delete job is queued on the tenant's group.
    const c = new pg.Client({ connectionString: tdb.urlFor('app_outbox') });
    await c.connect();
    await c.query(`select * from tenant_exports_sweep(now())`);
    await c.end();
    const st = await q<{ id: string; status: string; failure: string | null }>(
      `select id, status, failure from tenant_exports order by requested_at`,
    );
    expect(Object.fromEntries(st.rows.map((r) => [r.id, [r.status, r.failure]]))).toEqual({
      [expired]: ['expired', null],
      [fresh]: ['ready', null],
      [stale]: ['failed', 'timed_out'],
    });
    const jobs = await q<{ tenant_id: string; group_key: string; payload: unknown }>(
      `select tenant_id, group_key, payload from outbox where payload->>'kind' = 'export_delete'`,
    );
    expect(jobs.rows).toEqual([
      {
        tenant_id: TENANT_A,
        group_key: `export:${TENANT_A}`,
        payload: {
          kind: 'export_delete',
          tenantId: TENANT_A,
          exportId: expired,
          key: 'exports/a/1.zip',
        },
      },
    ]);
    // Nothing is due twice; other roles can't run it.
    const again = await asRole(
      'app_outbox',
      null,
      async (c2) => (await c2.query(`select * from tenant_exports_sweep(now())`)).rowCount,
    );
    expect(again).toBe(0);
    for (const role of ['app_dashboard', 'app_export', 'app_ingest'] as const)
      await expect(
        asRole(role, TENANT_A, (c2) => c2.query(`select * from tenant_exports_sweep(now())`)),
        role,
      ).rejects.toThrow(/permission denied/);
  });
});

describe('operator zone (FEAT-070)', () => {
  const q = <T extends pg.QueryResultRow = Record<string, unknown>>(
    sql: string,
    args: unknown[] = [],
  ) => owner.query<T>(sql, args);
  const extra: string[] = [];
  let operatorId: string;

  beforeAll(async () => {
    operatorId = (
      await q<{ id: string }>(
        `insert into operators (email, display_name) values ('ops-rls@kakiagent.test', 'RLS Op') returning id`,
      )
    ).rows[0]!.id;
    // Three extra tenants with known plans, states, usage and channel health.
    const mk = async (slug: string, name: string, plan: string, assigned: boolean) => {
      const id = (
        await q<{ id: string }>(
          `insert into tenants (slug, name, widget_key, plan, plan_assigned_at, plan_assigned_by)
           values ($1, $2, $3, $4, $5, $6) returning id`,
          [
            slug,
            name,
            `wk_${slug}`,
            plan,
            assigned ? new Date() : null,
            assigned ? operatorId : null,
          ],
        )
      ).rows[0]!.id;
      extra.push(id);
      return id;
    };
    const pro = await mk('ops-zeta-pro', 'Zeta Pro Pte Ltd', 'pro', true);
    const starter = await mk('ops-alpha-starter', 'Alpha Starter', 'starter', true);
    const susp = await mk('ops-mid-suspended', 'Mid Suspended', 'growth', false);
    // Starter: 3 conversations this month (over its fair use only when we lower it — instead
    // we give it 1,001 cheaply via generate_series), spend in the last 7 days, a degraded channel.
    await q(
      `insert into conversations (tenant_id, channel, visitor_id, created_at, last_message_at)
       select $1, 'widget', gen_random_uuid(), now(), now() from generate_series(1, 1001)`,
      [starter],
    );
    await q(
      `insert into conversations (tenant_id, channel, visitor_id, created_at, last_message_at)
       values ($1, 'widget', gen_random_uuid(), now() - interval '40 days', now() - interval '40 days')`,
      [pro],
    );
    await q(
      `insert into usage_events (tenant_id, purpose, model, provider, provider_model_id, cost_usd, created_at)
       values ($1, 'reply', 'm', 'fake', 'm', 0.25, now() - interval '1 day'),
              ($1, 'reply', 'm', 'fake', 'm', 1.5, now() - interval '20 days')`,
      [pro],
    );
    await q(
      `update channel_connections set health = 'degraded', health_reason = 'credential_revoked',
         degraded_since = now() where tenant_id = $1 and kind = 'widget'`,
      [starter],
    );
    await q(
      `update tenants set status = 'suspended', suspended_at = now(), suspended_by = $2,
         suspend_reason = 'aup_breach' where id = $1`,
      [susp, operatorId],
    );
  });

  afterAll(async () => {
    for (const id of extra) {
      await q(`delete from conversations where tenant_id = $1`, [id]);
      await q(`delete from usage_events where tenant_id = $1`, [id]);
      await q(`delete from channel_connections where tenant_id = $1`, [id]);
      await q(`delete from widget_settings where tenant_id = $1`, [id]);
      await q(`delete from tenants where id = $1`, [id]);
    }
  });

  // FEAT-063: conversations, messages and facts are now SELECT-granted behind the restrictive
  // support_read policy; the 'support access (FEAT-063)' block proves they return 0 rows
  // without an open support session.
  it.each([
    'contacts',
    'leads',
    'usage_events',
    'users',
    'memberships',
    'audit_entries',
    'channel_connections',
  ])('app_operator cannot read %s', async (table) => {
    await expect(
      asRole('app_operator', TENANT_A, (c) => c.query(`select * from ${table}`)),
    ).rejects.toThrow(/permission denied/);
  });

  it('app_operator reads and writes only the plan and suspension columns of its tenant', async () => {
    await asRole('app_operator', TENANT_A, async (c) => {
      const r = await c.query(`select id, status, plan, plan_assigned_at from tenants`);
      expect(r.rows.map((x) => x.id)).toEqual([TENANT_A]);
      const u = await c.query(
        `update tenants set plan = 'pro', plan_assigned_at = now(), plan_assigned_by = $1`,
        [operatorId],
      );
      expect(u.rowCount).toBe(1);
    });
    for (const stmt of [
      `select name from tenants`,
      `update tenants set name = 'x'`,
      `update tenants set ai_paused = true, ai_paused_at = now()`,
      `update tenants set mfa_required = true`,
      `update tenants set widget_key = 'x'`,
      `insert into tenants (slug, name, widget_key) values ('x', 'x', 'x')`,
      `delete from tenants`,
    ])
      await expect(
        asRole('app_operator', TENANT_A, (c) => c.query(stmt)),
        stmt,
      ).rejects.toThrow(/permission denied/);
    // Another tenant's row is invisible under tenant_isolation.
    const other = await asRole('app_operator', TENANT_B, (c) =>
      c.query(`update tenants set plan = 'pro' where id = $1`, [TENANT_A]),
    );
    expect(other.rowCount).toBe(0);
  });

  it('operator_audit is append-only, even for the table owner', async () => {
    await asRole('app_operator', null, (c) =>
      c.query(
        `insert into operator_audit (actor, operator_id, action) values ('operator', $1, 'operator.step_up')`,
        [operatorId],
      ),
    );
    for (const stmt of [
      `update operator_audit set action = 'tenant.viewed'`,
      `delete from operator_audit`,
    ])
      await expect(
        asRole('app_operator', null, (c) => c.query(stmt)),
        stmt,
      ).rejects.toThrow(/permission denied/);
    await q(
      `insert into operator_audit (actor, operator_id, action) values ('cli', null, 'operator.added')`,
    );
    await expect(q(`delete from operator_audit`)).rejects.toThrow(/append-only/);
    await expect(q(`update operator_audit set detail = '{}'`)).rejects.toThrow(/append-only/);
    await expect(q(`truncate operator_audit`)).rejects.toThrow(/append-only/);
    await expect(
      q(`insert into operator_audit (actor, action) values ('operator', 'tenant.deleted')`),
    ).rejects.toThrow(/operator_audit_action_ck/);
  });

  it('other zones have no grant on the operator tables or functions', async () => {
    for (const role of [
      'app_dashboard',
      'app_agent_visitor',
      'app_outbox',
      'app_identity',
      'app_ingest',
      'app_export',
    ] as const) {
      for (const stmt of [
        'select * from operators',
        'select * from operator_sessions',
        'select * from operator_links',
        'select * from operator_recovery_codes',
        'select * from operator_audit',
        `select * from ops_tenants(null, null, null, null, null, 'name', 1)`,
        `select * from ops_tenant('${TENANT_A}')`,
      ])
        await expect(
          asRole(role, TENANT_A, (c) => c.query(stmt)),
          `${role}: ${stmt}`,
        ).rejects.toThrow(/permission denied/);
    }
  });

  it('tenants_suspension_ck rejects half-set suspensions', async () => {
    const [id] = extra;
    for (const set of [
      `status = 'suspended'`,
      `status = 'suspended', suspended_at = now()`,
      `suspend_reason = 'security'`,
      `suspended_by = '${operatorId}'`,
      `suspended_at = now(), suspend_reason = 'security'`,
    ])
      await expect(q(`update tenants set ${set} where id = $1`, [id]), set).rejects.toThrow(
        /tenants_suspension_ck/,
      );
    await expect(q(`update tenants set plan = 'enterprise' where id = $1`, [id])).rejects.toThrow(
      /tenants_plan_ck/,
    );
  });

  const list = (args: {
    q?: string | null;
    plan?: string | null;
    state?: string | null;
    health?: string | null;
    over?: boolean | null;
    sort?: string;
    page?: number;
  }) =>
    asRole(
      'app_operator',
      null,
      async (c) =>
        (
          await c.query(`select * from ops_tenants($1, $2, $3, $4, $5, $6, $7)`, [
            args.q ?? null,
            args.plan ?? null,
            args.state ?? null,
            args.health ?? null,
            args.over ?? null,
            args.sort ?? 'name',
            args.page ?? 1,
          ])
        ).rows,
    );

  it('ops_tenants lists every tenant with counts and sums that match the rows', async () => {
    const rows = await list({});
    const all = await q<{ n: string }>(`select count(*) n from tenants`);
    expect(rows).toHaveLength(Number(all.rows[0]!.n));
    expect(Number(rows[0]!.total)).toBe(Number(all.rows[0]!.n));
    // Sorted by name: Alpha first.
    expect(rows[0]!.slug).toBe('ops-alpha-starter');
    const [, starter, susp] = [extra[0], extra[1], extra[2]];
    const alpha = rows.find((r) => r.id === starter)!;
    expect(Number(alpha.conversations_this_month)).toBe(1001);
    expect(alpha.fair_use).toBe(1000);
    expect(alpha.channels_degraded).toBe(1);
    expect(alpha.last_active_at).toBeInstanceOf(Date);
    const zeta = rows.find((r) => r.id === extra[0])!;
    expect(Number(zeta.spend_usd_7d)).toBeCloseTo(0.25);
    expect(Number(zeta.conversations_this_month)).toBe(0);
    expect(zeta.fair_use).toBe(10000);
    expect(rows.find((r) => r.id === susp)!.status).toBe('suspended');
    // Compare every row's counts against direct aggregates.
    const direct = await q<{ id: string; conv: string; ch: number }>(
      `select t.id,
              (select count(*) from conversations c where c.tenant_id = t.id
                 and c.created_at >= date_trunc('month', now() at time zone 'Asia/Singapore') at time zone 'Asia/Singapore') conv,
              (select count(*)::int from channel_connections cc where cc.tenant_id = t.id and cc.state = 'live') ch
         from tenants t`,
    );
    for (const d of direct.rows) {
      const r = rows.find((x) => x.id === d.id)!;
      expect(Number(r.conversations_this_month), d.id).toBe(Number(d.conv));
      expect(r.channels_live, d.id).toBe(d.ch);
    }
    // No content columns.
    expect(Object.keys(rows[0]!).sort()).toEqual(
      [
        'id',
        'name',
        'slug',
        'status',
        'plan',
        'plan_assigned_at',
        'created_at',
        'conversations_this_month',
        'fair_use',
        'spend_usd_7d',
        'channels_live',
        'channels_offline',
        'channels_degraded',
        'last_active_at',
        'total',
      ].sort(),
    );
  });

  it('ops_tenants honours each filter, sort and page', async () => {
    const ids = (rows: { id: string }[]) => rows.map((r) => r.id);
    const [pro, starter, susp] = extra as [string, string, string];
    expect(ids(await list({ q: 'ZETA' }))).toEqual([pro]);
    expect(ids(await list({ q: 'alpha-sta' }))).toEqual([starter]);
    expect(ids(await list({ q: '%' }))).toEqual([]);
    expect(ids(await list({ plan: 'pro' }))).toEqual([pro]);
    expect(ids(await list({ plan: 'starter' }))).toEqual([starter]);
    const trial = ids(await list({ plan: 'trial' }));
    expect(trial).toContain(susp);
    expect(trial).toContain(TENANT_A);
    expect(trial).not.toContain(pro);
    expect(ids(await list({ state: 'suspended' }))).toEqual([susp]);
    expect(ids(await list({ state: 'active' }))).not.toContain(susp);
    expect(ids(await list({ health: 'degraded' }))).toEqual([starter]);
    expect(ids(await list({ over: true }))).toEqual([starter]);
    expect(ids(await list({ sort: 'conversations' }))[0]).toBe(starter);
    expect(ids(await list({ sort: 'spend' }))[0]).toBe(pro);
    expect(ids(await list({ sort: 'created' }))[0]).toBe(susp);
    const page2 = await list({ page: 2 });
    expect(page2).toEqual([]);
  });

  it('ops_tenants pages by 50', async () => {
    const made: string[] = [];
    for (let i = 0; i < 50; i++)
      made.push(
        (
          await q<{ id: string }>(
            `insert into tenants (slug, name, widget_key) values ($1, $1, $1) returning id`,
            [`ops-page-${String(i).padStart(2, '0')}`],
          )
        ).rows[0]!.id,
      );
    extra.push(...made);
    const p1 = await list({ q: 'ops-' });
    const p2 = await list({ q: 'ops-', page: 2 });
    expect(p1).toHaveLength(50);
    expect(p2).toHaveLength(3);
    expect(Number(p1[0]!.total)).toBe(53);
    expect(new Set([...p1, ...p2].map((r) => r.id)).size).toBe(53);
  });

  it('ops_tenant returns Owners, members, usage and channels, and no content', async () => {
    const one = async (id: string) =>
      asRole(
        'app_operator',
        null,
        async (c) => (await c.query(`select * from ops_tenant($1)`, [id])).rows,
      );
    const [a] = await one(TENANT_A);
    const ownerRow = await q<{ email: string; display_name: string | null }>(
      `select u.email, u.display_name from memberships m join users u on u.id = m.user_id
        where m.tenant_id = $1 and m.role = 'owner'`,
      [TENANT_A],
    );
    expect(a!.owners).toEqual(ownerRow.rows.map((r) => ({ name: r.display_name, email: r.email })));
    expect(a!.members).toBeGreaterThanOrEqual(1);
    expect(a!.channel_list).toEqual(
      expect.arrayContaining([expect.objectContaining({ kind: 'widget', state: 'live' })]),
    );
    const [pro] = await one(extra[0]!);
    expect(pro!.plan_assigned_by_id).toBe(operatorId);
    expect(pro!.plan_assigned_by_name).toBe('RLS Op');
    expect(Number(pro!.spend_usd_30d)).toBeCloseTo(1.75);
    expect(Number(pro!.spend_usd_7d)).toBeCloseTo(0.25);
    expect(Number(pro!.conversations_this_month)).toBe(0);
    const [susp] = await one(extra[2]!);
    expect(susp).toMatchObject({
      status: 'suspended',
      suspend_reason: 'aup_breach',
      suspended_by_name: 'RLS Op',
    });
    expect(await one('00000000-0000-4000-8000-000000000000')).toEqual([]);
    const forbidden = /body|message|contact|lead|fact|phone|visitor/;
    expect(Object.keys(a!).filter((k) => forbidden.test(k))).toEqual([]);
  });

  it('visitor_tenant_state reports suspension', async () => {
    const state = (t: string) =>
      asRole(
        'app_agent_visitor',
        t,
        async (c) =>
          (await c.query(`select suspended, ai_paused from visitor_tenant_state()`)).rows[0],
      );
    expect(await state(TENANT_B)).toEqual({ suspended: false, ai_paused: false });
    await q(
      `update tenants set status = 'suspended', suspended_at = now(), suspend_reason = 'security' where id = $1`,
      [TENANT_B],
    );
    try {
      expect(await state(TENANT_B)).toEqual({ suspended: true, ai_paused: false });
      const dash = await asRole(
        'app_dashboard',
        TENANT_B,
        async (c) => (await c.query(`select suspended from visitor_tenant_state()`)).rows[0],
      );
      expect(dash).toEqual({ suspended: true });
    } finally {
      await q(
        `update tenants set status = 'active', suspended_at = null, suspend_reason = null, suspended_by = null where id = $1`,
        [TENANT_B],
      );
    }
  });
});

describe('support access (FEAT-063)', () => {
  const q = <T extends pg.QueryResultRow = Record<string, unknown>>(
    sql: string,
    args: unknown[] = [],
  ) => owner.query<T>(sql, args);
  const CONVERSATION_TABLES = [
    'conversations',
    'messages',
    'email_threads',
    'conversation_owners',
    'escalations',
    'message_deliveries',
    'email_attachments',
  ];
  const KNOWLEDGE_TABLES = ['facts', 'kb_sources'];
  const CONTENT = [...CONVERSATION_TABLES, ...KNOWLEDGE_TABLES];
  let opA: string;
  let opB: string;
  let opSessA: string;
  let opSessB: string;
  let ownerA: string;

  /** Seeds one row in every content table for a tenant (as the superuser). */
  async function seedContent(t: string) {
    const user = (
      await q<{ id: string }>(
        `insert into users (email, display_name) values ($1, 'Support RLS') returning id`,
        [`support-rls-${randomUUID()}@example.test`],
      )
    ).rows[0]!.id;
    await q(`insert into memberships (tenant_id, user_id, role) values ($1, $2, 'agent')`, [
      t,
      user,
    ]);
    const conv = (
      await q<{ id: string }>(
        `insert into conversations (tenant_id, channel, visitor_id) values ($1, 'email', gen_random_uuid()) returning id`,
        [t],
      )
    ).rows[0]!.id;
    const msg = (
      await q<{ id: string }>(
        `insert into messages (tenant_id, conversation_id, author, body) values ($1, $2, 'visitor', 'support rls') returning id`,
        [t, conv],
      )
    ).rows[0]!.id;
    await q(
      `insert into email_threads (tenant_id, conversation_id, subject) values ($1, $2, 's')`,
      [t, conv],
    );
    await q(
      `insert into conversation_owners (tenant_id, conversation_id, user_id) values ($1, $2, $3)`,
      [t, conv, user],
    );
    await q(
      `insert into escalations (tenant_id, conversation_id, source, urgent, after_hours) values ($1, $2, 'visitor_button', false, false)`,
      [t, conv],
    );
    await q(
      `insert into message_deliveries (tenant_id, message_id, conversation_id, connection_id)
       select $1, $2, $3, id from channel_connections where tenant_id = $1 limit 1`,
      [t, msg, conv],
    );
    await q(
      `insert into email_attachments (tenant_id, conversation_id, message_id, name, size) values ($1, $2, $3, 'a.pdf', 10)`,
      [t, conv, msg],
    );
    await q(
      `insert into facts (tenant_id, type, status, value) values ($1, 'faq', 'approved', '{"question":"q","answer":"a"}')`,
      [t],
    );
    await q(
      `insert into kb_sources (tenant_id, kind, name, url, domain, page_limit, attested_by, attested_at, created_by)
       values ($1, 'website', 'x.test', 'https://x.test/', 'x.test', 100, 'u', now(), 'u')`,
      [t],
    );
  }

  async function opSession(operator: string) {
    return (
      await q<{ id: string }>(
        `insert into operator_sessions (operator_id, token_hash, expires_at, two_step_at)
         values ($1, decode(md5(random()::text), 'hex'), now() + interval '8 hours', now()) returning id`,
        [operator],
      )
    ).rows[0]!.id;
  }

  async function grant(t: string, areas: string[], operator: string | null = opA) {
    return (
      await q<{ id: string }>(
        `insert into support_grants (tenant_id, areas, hours, granted_by, expires_at, operator_id, operator_name)
         values ($1, $2, 1, $3, now() + interval '1 hour', $4, $5) returning id`,
        [t, areas, ownerA, operator, operator ? 'Op' : null],
      )
    ).rows[0]!.id;
  }

  async function session(t: string, grantId: string, operator = opA, opSess = opSessA) {
    return (
      await q<{ id: string }>(
        `insert into support_sessions (tenant_id, grant_id, operator_id, operator_name, operator_session_id)
         values ($1, $2, $3, 'Op', $4) returning id`,
        [t, grantId, operator, opSess],
      )
    ).rows[0]!.id;
  }

  /** Row counts per table as app_operator with the tenant and the support settings set. */
  async function counts(
    tenant: string | null,
    tables: string[],
    ids: { operator?: string; session?: string } = {},
  ) {
    return asRole('app_operator', tenant, async (c) => {
      if (ids.operator)
        await c.query(`select set_config('app.operator_id', $1, true)`, [ids.operator]);
      if (ids.session)
        await c.query(`select set_config('app.support_session_id', $1, true)`, [ids.session]);
      const out: Record<string, number> = {};
      for (const t of tables)
        out[t] = (await c.query(`select count(*)::int as n from ${t}`)).rows[0].n;
      return out;
    });
  }
  const zeros = (tables: string[]) => Object.fromEntries(tables.map((t) => [t, 0]));

  beforeAll(async () => {
    opA = (
      await q<{ id: string }>(
        `insert into operators (email, display_name) values ('support-a@kakiagent.test', 'Support A') returning id`,
      )
    ).rows[0]!.id;
    opB = (
      await q<{ id: string }>(
        `insert into operators (email, display_name) values ('support-b@kakiagent.test', 'Support B') returning id`,
      )
    ).rows[0]!.id;
    opSessA = await opSession(opA);
    opSessB = await opSession(opB);
    ownerA = (
      await q<{ user_id: string }>(
        `select user_id from memberships where tenant_id = $1 and role = 'owner' limit 1`,
        [TENANT_A],
      )
    ).rows[0]!.user_id;
    await seedContent(TENANT_A);
    await seedContent(TENANT_B);
  });

  afterAll(async () => {
    await q(`delete from support_sessions`);
    await q(`delete from support_grants`);
  });

  it('tenant B cannot read or write tenant A support rows', async () => {
    const g = await grant(TENANT_A, ['conversations']);
    await session(TENANT_A, g);
    for (const role of ['app_dashboard', 'app_operator'] as const) {
      const rows = await asRole(role, TENANT_B, async (c) => ({
        g: (await c.query(`select id from support_grants`)).rowCount,
        s: (await c.query(`select id from support_sessions`)).rowCount,
      }));
      expect(rows, role).toEqual({ g: 0, s: 0 });
    }
    await expect(
      asRole('app_dashboard', TENANT_B, (c) =>
        c.query(
          `insert into support_grants (tenant_id, areas, hours, expires_at) values ($1, '{knowledge}', 1, now() + interval '1 hour')`,
          [TENANT_A],
        ),
      ),
    ).rejects.toThrow(/row-level security/);
    await q(`delete from support_sessions`);
    await q(`delete from support_grants`);
  });

  it('every content table returns 0 rows without an open support session', async () => {
    expect(await counts(TENANT_A, CONTENT)).toEqual(zeros(CONTENT));
    expect(await counts(TENANT_A, CONTENT, { operator: opA })).toEqual(zeros(CONTENT));
    expect(await counts(TENANT_A, CONTENT, { operator: opA, session: randomUUID() })).toEqual(
      zeros(CONTENT),
    );
    // A malformed setting is false, not an error.
    expect(await counts(TENANT_A, CONTENT, { operator: 'x', session: 'y' })).toEqual(
      zeros(CONTENT),
    );
  });

  it('with a live grant and an open session in place, reads still need that session named', async () => {
    const g = await grant(TENANT_A, ['conversations', 'knowledge']);
    const s = await session(TENANT_A, g);
    try {
      // The tenant context alone, or the operator alone, reads nothing.
      expect(await counts(TENANT_A, CONTENT)).toEqual(zeros(CONTENT));
      expect(await counts(TENANT_A, CONTENT, { operator: opA })).toEqual(zeros(CONTENT));
      // The session without its operator, or with another session ID, reads nothing.
      expect(await counts(TENANT_A, CONTENT, { session: s })).toEqual(zeros(CONTENT));
      expect(await counts(TENANT_A, CONTENT, { operator: opA, session: randomUUID() })).toEqual(
        zeros(CONTENT),
      );
      // No tenant context: nothing, even with both settings.
      expect(await counts(null, CONTENT, { operator: opA, session: s })).toEqual(zeros(CONTENT));
      // Named properly, it reads (the control for the cases above).
      const ok = await counts(TENANT_A, CONTENT, { operator: opA, session: s });
      for (const t of CONTENT) expect(ok[t], t).toBeGreaterThan(0);
    } finally {
      await q(`delete from support_sessions`);
      await q(`delete from support_grants`);
    }
  });

  it('an open session reads only the granted area, of its tenant only', async () => {
    const g = await grant(TENANT_A, ['conversations']);
    const s = await session(TENANT_A, g);
    try {
      const conv = await counts(TENANT_A, CONTENT, { operator: opA, session: s });
      for (const t of CONVERSATION_TABLES) expect(conv[t], t).toBeGreaterThan(0);
      for (const t of KNOWLEDGE_TABLES) expect(conv[t], t).toBe(0);
      // Tenant A's rows only, even with a hand-written filter on another tenant.
      const other = await asRole('app_operator', TENANT_A, async (c) => {
        await c.query(`select set_config('app.operator_id', $1, true)`, [opA]);
        await c.query(`select set_config('app.support_session_id', $1, true)`, [s]);
        return (await c.query(`select tenant_id from messages where tenant_id = $1`, [TENANT_B]))
          .rowCount;
      });
      expect(other).toBe(0);
      // The same session under tenant B's context reads nothing.
      expect(await counts(TENANT_B, CONTENT, { operator: opA, session: s })).toEqual(
        zeros(CONTENT),
      );
      // Another operator presenting this session reads nothing.
      expect(await counts(TENANT_A, CONTENT, { operator: opB, session: s })).toEqual(
        zeros(CONTENT),
      );
      // Knowledge, once granted.
      await q(`update support_grants set areas = '{conversations,knowledge}' where id = $1`, [g]);
      const both = await counts(TENANT_A, CONTENT, { operator: opA, session: s });
      for (const t of CONTENT) expect(both[t], t).toBeGreaterThan(0);
      await q(`update support_grants set areas = '{knowledge}' where id = $1`, [g]);
      const kb = await counts(TENANT_A, CONTENT, { operator: opA, session: s });
      for (const t of CONVERSATION_TABLES) expect(kb[t], t).toBe(0);
      for (const t of KNOWLEDGE_TABLES) expect(kb[t], t).toBeGreaterThan(0);
    } finally {
      await q(`delete from support_sessions`);
      await q(`delete from support_grants`);
    }
  });

  it.each([
    ['ended', `update support_sessions set ended_at = now(), end_reason = 'operator'`],
    ['idle', `update support_sessions set last_seen_at = now() - interval '31 minutes'`],
    ['revoked', `update support_grants set revoked_at = now()`],
    [
      'expired',
      `update support_grants set granted_at = now() - interval '2 hours', expires_at = now() - interval '1 minute'`,
    ],
    [
      'a revoked operator session',
      `update operator_sessions set revoked_at = now() where id = '$OPSESS'`,
    ],
    [
      'an expired operator session',
      `update operator_sessions set expires_at = now() - interval '1 minute' where id = '$OPSESS'`,
    ],
    ['bound to another operator', `update support_grants set operator_id = '$OPB'`],
  ])('a session that is %s reads nothing', async (_label, change) => {
    const opSess = await opSession(opA);
    const g = await grant(TENANT_A, ['conversations', 'knowledge']);
    const s = await session(TENANT_A, g, opA, opSess);
    try {
      const before = await counts(TENANT_A, ['messages', 'facts'], { operator: opA, session: s });
      expect(before.messages).toBeGreaterThan(0);
      await q(change.replace('$OPSESS', opSess).replace('$OPB', opB));
      expect(await counts(TENANT_A, CONTENT, { operator: opA, session: s })).toEqual(
        zeros(CONTENT),
      );
    } finally {
      await q(`delete from support_sessions`);
      await q(`delete from support_grants`);
    }
  });

  it('app_operator cannot write any content table, even inside a session', async () => {
    const g = await grant(TENANT_A, ['conversations', 'knowledge']);
    const s = await session(TENANT_A, g);
    try {
      for (const t of CONTENT) {
        for (const stmt of [
          `insert into ${t} (tenant_id) values ('${TENANT_A}')`,
          `update ${t} set tenant_id = tenant_id`,
          `delete from ${t}`,
        ]) {
          await expect(
            asRole('app_operator', TENANT_A, async (c) => {
              await c.query(`select set_config('app.operator_id', $1, true)`, [opA]);
              await c.query(`select set_config('app.support_session_id', $1, true)`, [s]);
              return c.query(stmt);
            }),
            stmt,
          ).rejects.toThrow(/permission denied/);
        }
      }
    } finally {
      await q(`delete from support_sessions`);
      await q(`delete from support_grants`);
    }
  });

  it('only app_operator may call support_access_open and the support state functions', async () => {
    for (const role of [
      'app_dashboard',
      'app_agent_visitor',
      'app_outbox',
      'app_identity',
      'app_ingest',
      'app_export',
    ] as const) {
      for (const call of [
        `select support_access_open('${TENANT_A}', 'conversations')`,
        `select * from ops_support_state('${TENANT_A}', '${opA}')`,
        `select * from ops_open_support_sessions('${opA}')`,
      ])
        await expect(
          asRole(role, TENANT_A, (c) => c.query(call)),
          `${role} ${call}`,
        ).rejects.toThrow(/permission denied/);
    }
  });

  it('the dashboard grants and revokes; the operator binds and ends sessions, column by column', async () => {
    const g = await asRole('app_dashboard', TENANT_A, async (c) => {
      const id = (
        await c.query(
          `insert into support_grants (tenant_id, areas, hours, note, granted_by, expires_at)
           values ($1, '{knowledge}', 4, 'n', $2, now() + interval '4 hours') returning id`,
          [TENANT_A, ownerA],
        )
      ).rows[0].id;
      await c.query(`update support_grants set revoked_at = now(), revoked_by = $2 where id = $1`, [
        id,
        ownerA,
      ]);
      await expect(
        c.query(`update support_grants set operator_id = null where id = $1`, [id]),
      ).rejects.toThrow(/permission denied/);
      return id;
    });
    expect(g).toBeTruthy(); // rolled back
    await expect(
      asRole('app_dashboard', TENANT_A, (c) =>
        c.query(`update support_sessions set ended_at = now(), end_reason = 'operator'`),
      ),
    ).rejects.toThrow(/permission denied/);
    const live = await grant(TENANT_A, ['knowledge'], null);
    try {
      await asRole('app_operator', TENANT_A, async (c) => {
        await c.query(
          `update support_grants set operator_id = $2, operator_name = 'Support A' where id = $1`,
          [live, opA],
        );
        const s = (
          await c.query(
            `insert into support_sessions (tenant_id, grant_id, operator_id, operator_name, operator_session_id)
             values ($1, $2, $3, 'Support A', $4) returning id`,
            [TENANT_A, live, opA, opSessA],
          )
        ).rows[0].id;
        await c.query(
          `update support_sessions set last_seen_at = now(), ended_at = now(), end_reason = 'operator' where id = $1`,
          [s],
        );
        await expect(
          c.query(`update support_grants set revoked_at = now() where id = $1`, [live]),
        ).rejects.toThrow(/permission denied/);
      });
      // A second open session of the same operator under one grant is refused.
      await session(TENANT_A, live, opA);
      await expect(session(TENANT_A, live, opA)).rejects.toThrow(/support_sessions_open_uq/);
    } finally {
      await q(`delete from support_sessions`);
      await q(`delete from support_grants`);
    }
  });

  it('ops_support_state and ops_open_support_sessions report the live grant and open sessions', async () => {
    const g = await grant(TENANT_A, ['conversations']);
    const s = await session(TENANT_A, g);
    try {
      const [state] = await asRole(
        'app_operator',
        null,
        async (c) =>
          (await c.query(`select * from ops_support_state($1, $2)`, [TENANT_A, opA])).rows,
      );
      expect(state).toMatchObject({ grant_id: g, operator_id: opA, my_session_id: s });
      const name = (await q(`select display_name from users where id = $1`, [ownerA])).rows[0]!;
      expect(state.granted_by_name).toBe(name.display_name);
      const forB = await asRole(
        'app_operator',
        null,
        async (c) =>
          (await c.query(`select * from ops_support_state($1, $2)`, [TENANT_A, opB])).rows,
      );
      expect(forB[0]).toMatchObject({ grant_id: g, my_session_id: null });
      const open = await asRole(
        'app_operator',
        null,
        async (c) => (await c.query(`select * from ops_open_support_sessions($1)`, [opA])).rows,
      );
      expect(open).toEqual([
        { tenant_id: TENANT_A, session_id: s, grant_id: g, operator_session_id: opSessA },
      ]);
      await q(`update support_grants set revoked_at = now() where id = $1`, [g]);
      const none = await asRole(
        'app_operator',
        null,
        async (c) =>
          (await c.query(`select * from ops_support_state($1, $2)`, [TENANT_A, opA])).rows,
      );
      expect(none).toEqual([]);
    } finally {
      await q(`delete from support_sessions`);
      await q(`delete from support_grants`);
    }
  });

  it('the export zone reads both tables without operator IDs', async () => {
    const g = await grant(TENANT_A, ['conversations']);
    await session(TENANT_A, g);
    try {
      await asRole('app_export', TENANT_A, async (c) => {
        expect((await c.query(`select id, operator_name from support_grants`)).rowCount).toBe(1);
        expect((await c.query(`select id, end_reason from support_sessions`)).rowCount).toBe(1);
      });
      for (const stmt of [
        `select operator_id from support_grants`,
        `select operator_id from support_sessions`,
        `select operator_session_id from support_sessions`,
      ])
        await expect(
          asRole('app_export', TENANT_A, (c) => c.query(stmt)),
          stmt,
        ).rejects.toThrow(/permission denied/);
    } finally {
      await q(`delete from support_sessions`);
      await q(`delete from support_grants`);
    }
  });
});

describe('ownership and deletion (FEAT-010)', () => {
  const q = <T extends pg.QueryResultRow = Record<string, unknown>>(
    sql: string,
    args: unknown[] = [],
  ) => owner.query<T>(sql, args);

  async function newUser(role: 'owner' | 'admin' | 'agent' | null, t: string = TENANT_A) {
    const id = (
      await q<{ id: string }>(
        `insert into users (email, display_name) values ($1, 'Ownership RLS') returning id`,
        [`own-rls-${randomUUID()}@example.test`],
      )
    ).rows[0]!.id;
    if (role)
      await q(`insert into memberships (tenant_id, user_id, role) values ($1, $2, $3)`, [
        t,
        id,
        role,
      ]);
    return id;
  }

  async function newTenant(extra = '') {
    const slug = `del-${randomUUID().slice(0, 8)}`;
    return (
      await q<{ id: string }>(
        `insert into tenants (slug, name, widget_key${extra ? ', deletion_requested_at, delete_after' : ''})
         values ($1, 'Deleting Co', $2${extra ? `, ${extra}` : ''}) returning id`,
        [slug, `wk_${slug}`],
      )
    ).rows[0]!.id;
  }

  const ownerOf = async (t: string) =>
    (
      await q<{ user_id: string }>(
        `select user_id from memberships where tenant_id = $1 and role = 'owner'`,
        [t],
      )
    ).rows[0]!.user_id;

  async function transfer(
    t: string,
    from: string,
    to: string,
    extra: { status?: string; created?: string; expires?: string } = {},
  ) {
    return (
      await q<{ id: string }>(
        `insert into ownership_transfers (tenant_id, from_user, to_user, status, cancel_reason, created_at, expires_at)
         values ($1, $2, $3, $4, $5, ${extra.created ?? 'now()'}, ${extra.expires ?? "now() + interval '7 days'"}) returning id`,
        [t, from, to, extra.status ?? 'pending', extra.status === 'cancelled' ? 'owner' : null],
      )
    ).rows[0]!.id;
  }

  /** ownership_swap as app_dashboard in tenant t with app.user_id = user (rolled back). */
  const swap = (t: string, user: string, id: string) =>
    asRole('app_dashboard', t, async (c) => {
      await c.query(`select set_config('app.user_id', $1, true)`, [user]);
      const r = await c.query(`select * from ownership_swap($1)`, [id]);
      const roles = await c.query<{ user_id: string; role: string }>(
        `select user_id, role from memberships where tenant_id = $1 and role in ('owner', 'admin')`,
        [t],
      );
      const st = await c.query(`select status from ownership_transfers where id = $1`, [id]);
      return { swapped: r.rows[0], roles: roles.rows, status: st.rows[0]?.status };
    });

  it('ownership_transfers is tenant-isolated', async () => {
    const a = await transfer(TENANT_A, await ownerOf(TENANT_A), await newUser('admin'));
    const b = await transfer(TENANT_B, await ownerOf(TENANT_B), await newUser('admin', TENANT_B));
    try {
      for (const role of ['app_dashboard', 'app_export'] as const) {
        const rows = await asRole(
          role,
          TENANT_A,
          async (c) => (await c.query(`select id from ownership_transfers`)).rows,
        );
        expect(rows.map((r) => r.id)).toEqual([a]);
      }
      // Cross-tenant writes fail the policy's check.
      await expect(
        asRole('app_dashboard', TENANT_A, (c) =>
          c.query(
            `insert into ownership_transfers (tenant_id, from_user, to_user, expires_at)
             values ($1, gen_random_uuid(), gen_random_uuid(), now() + interval '1 day')`,
            [TENANT_B],
          ),
        ),
      ).rejects.toThrow(/row-level security/);
      const n = await asRole(
        'app_dashboard',
        TENANT_A,
        async (c) =>
          (await c.query(`update ownership_transfers set status = 'declined' where id = $1`, [b]))
            .rowCount,
      );
      expect(n).toBe(0);
    } finally {
      await q(`delete from ownership_transfers`);
    }
  });

  it('refuses a second Owner in a tenant', async () => {
    await expect(newUser('owner')).rejects.toThrow(/memberships_one_owner_uq/);
  });

  it('ownership_swap swaps the roles and raises KO001–KO005 for each bad case', async () => {
    const from = await ownerOf(TENANT_A);
    const to = await newUser('admin');
    const other = await newUser('admin');
    try {
      const ok = await transfer(TENANT_A, from, to);
      const r = await swap(TENANT_A, to, ok);
      expect(r.swapped).toEqual({ from_user: from, to_user: to });
      expect(r.status).toBe('accepted');
      expect(r.roles.find((m) => m.role === 'owner')!.user_id).toBe(to);
      expect(r.roles.find((m) => m.user_id === from)!.role).toBe('admin');
      // Rolled back: the seeded Owner is still the Owner.
      expect(await ownerOf(TENANT_A)).toBe(from);

      // KO005: not the target (and unknown IDs, and no user setting).
      await expect(swap(TENANT_A, other, ok)).rejects.toMatchObject({ code: 'KO005' });
      await expect(swap(TENANT_A, to, randomUUID())).rejects.toMatchObject({ code: 'KO005' });
      await expect(swap(TENANT_B, to, ok)).rejects.toMatchObject({ code: 'KO005' });
      await q(`delete from ownership_transfers`);

      // KO001: not pending.
      const declined = await transfer(TENANT_A, from, to, { status: 'declined' });
      await expect(swap(TENANT_A, to, declined)).rejects.toMatchObject({ code: 'KO001' });
      await q(`delete from ownership_transfers`);

      // KO002: expired.
      const old = await transfer(TENANT_A, from, to, {
        created: "now() - interval '8 days'",
        expires: "now() - interval '1 day'",
      });
      await expect(swap(TENANT_A, to, old)).rejects.toMatchObject({ code: 'KO002' });
      await q(`delete from ownership_transfers`);

      // KO003: the target is no longer an active Admin.
      const t3 = await transfer(TENANT_A, from, to);
      await q(`update memberships set role = 'agent' where user_id = $1`, [to]);
      await expect(swap(TENANT_A, to, t3)).rejects.toMatchObject({ code: 'KO003' });
      await q(`update memberships set role = 'admin', status = 'deactivated' where user_id = $1`, [
        to,
      ]);
      await expect(swap(TENANT_A, to, t3)).rejects.toMatchObject({ code: 'KO003' });
      await q(`update memberships set status = 'active' where user_id = $1`, [to]);
      await q(`delete from ownership_transfers`);

      // KO004: the sender is no longer the Owner.
      const t4 = await transfer(TENANT_A, other, to);
      await expect(swap(TENANT_A, to, t4)).rejects.toMatchObject({ code: 'KO004' });
    } finally {
      await q(`delete from ownership_transfers`);
    }
  });

  it('the dashboard cannot change roles to owner directly or call the purge functions', async () => {
    for (const stmt of [
      `select * from tenant_deletion_due()`,
      `select tenant_purge('${TENANT_A}', 0, '', 'k', '{}', true)`,
      `select * from tenant_purge_chain('${TENANT_A}', 0, 10)`,
      `delete from tenant_deletions`,
    ])
      await expect(
        asRole('app_dashboard', TENANT_A, (c) => c.query(stmt)),
        stmt,
      ).rejects.toThrow(/permission denied/);
    await expect(
      asRole('app_operator', TENANT_A, (c) =>
        c.query(`select * from ownership_swap($1)`, [randomUUID()]),
      ),
    ).rejects.toThrow(/permission denied/);
  });

  describe('the audit log stays append-only', () => {
    let t: string;
    beforeAll(async () => {
      t = await newTenant();
      await owner.query('begin');
      await owner.query(`select set_config('app.tenant_id', $1, true)`, [t]);
      const h = (await owner.query(`select * from audit_head_lock()`)).rows[0];
      await owner.query(
        `insert into audit_entries (tenant_id, seq, ts, actor_type, event_type, subject_refs, payload, prev_hash, hash)
         values ($1, $2, now(), 'system', 'test.entry', '{}', '{}', $3, $4)`,
        [t, Number(h.seq) + 1, h.hash, 'a'.repeat(64)],
      );
      await owner.query('commit');
    });

    it('refuses DELETE for every app role and for kaki_tenant_purge on an unclaimed tenant', async () => {
      for (const role of [
        'app_dashboard',
        'app_agent_visitor',
        'app_outbox',
        'app_identity',
        'app_ingest',
        'app_export',
        'app_operator',
      ] as const) {
        const n = await asRole(role, t, async (c) => {
          try {
            return (await c.query(`delete from audit_entries`)).rowCount;
          } catch (e) {
            return (e as { code: string }).code;
          }
        });
        expect(['42501', 0], role).toContain(n);
      }
      await owner.query('begin');
      try {
        await owner.query(`set local role kaki_tenant_purge`);
        await owner.query(`select set_config('app.tenant_id', $1, true)`, [t]);
        await expect(
          owner.query(`delete from audit_entries where tenant_id = $1`, [t]),
        ).rejects.toThrow(/append-only/);
      } finally {
        await owner.query('rollback');
      }
      for (const stmt of [`update audit_entries set payload = '{}'`, `truncate audit_entries`])
        await expect(owner.query(stmt), stmt).rejects.toThrow(/append-only/);
      expect(
        (await q(`select count(*)::int as n from audit_entries where tenant_id = $1`, [t])).rows[0],
      ).toEqual({ n: 1 });
    });

    it('tenant_purge_chain and tenant_purge refuse an unclaimed tenant (KT000)', async () => {
      await expect(
        asRole('app_ingest', null, (c) =>
          c.query(`select * from tenant_purge_chain($1, 0, 10)`, [t]),
        ),
      ).rejects.toMatchObject({ code: 'KT000' });
      await expect(
        asRole('app_ingest', null, (c) =>
          c.query(`select tenant_purge($1, 1, $2, 'k', '{}', true)`, [t, 'a'.repeat(64)]),
        ),
      ).rejects.toMatchObject({ code: 'KT000' });
    });

    it('a claimed tenant: the chain pages, a moved head refuses (KT001), then the purge deletes it', async () => {
      await q(
        `update tenants set deletion_requested_at = now() - interval '31 days',
                delete_after = now() - interval '1 minute', purge_started_at = now() where id = $1`,
        [t],
      );
      const chain = await asRole(
        'app_ingest',
        null,
        async (c) =>
          (await c.query(`select seq, hash from tenant_purge_chain($1, 0, 10)`, [t])).rows,
      );
      expect(chain).toEqual([{ seq: '1', hash: 'a'.repeat(64) }]);
      await expect(
        asRole('app_ingest', null, (c) =>
          c.query(`select tenant_purge($1, 1, $2, 'k', '{}', true)`, [t, 'b'.repeat(64)]),
        ),
      ).rejects.toMatchObject({ code: 'KT001' });
      const c = new pg.Client({ connectionString: tdb.urlFor('app_ingest') });
      await c.connect();
      try {
        const counts = (
          await c.query(
            `select tenant_purge($1, 1, $2, 'archive/x', '{"sources": 0}', true) as c`,
            [t, 'a'.repeat(64)],
          )
        ).rows[0].c;
        expect(counts).toMatchObject({ audit_entries: 1, audit_heads: 1, tenants: 1 });
        // A rerun returns the recorded counts; the chain answers KT002.
        expect(
          (await c.query(`select tenant_purge($1, 1, $2, 'archive/x', '{}', true) as c`, [t, 'x']))
            .rows[0].c,
        ).toEqual(counts);
        await expect(
          c.query(`select * from tenant_purge_chain($1, 0, 10)`, [t]),
        ).rejects.toMatchObject({ code: 'KT002' });
      } finally {
        await c.end();
      }
      expect(
        (await q(`select count(*)::int as n from tenants where id = $1`, [t])).rows[0],
      ).toEqual({
        n: 0,
      });
      expect(
        (await q(`select count(*)::int as n from audit_entries where tenant_id = $1`, [t])).rows[0],
      ).toEqual({
        n: 0,
      });
      const rec = (await q(`select * from tenant_deletions where deleted_tenant_id = $1`, [t]))
        .rows[0]!;
      expect(rec).toMatchObject({
        chain_seq: '1',
        chain_hash: 'a'.repeat(64),
        chain_ok: true,
        archive_key: 'archive/x',
      });
      expect(Object.keys(rec)).not.toContain('name');
    });
  });

  it('tenant_deletion_due claims a due tenant once, queues its purge and marks the reminder once', async () => {
    const due = await newTenant(`now() - interval '30 days', now() - interval '1 minute'`);
    const soon = await newTenant(`now() - interval '25 days', now() + interval '5 days'`);
    const soonOwner = await newUser('owner', soon);
    const later = await newTenant(`now(), now() + interval '30 days'`);
    const sweep = () =>
      asRole('app_outbox', null, async (c) => {
        await c.query('commit');
        const r = await c.query<{ tenant_id: string; action: string; owner_id: string | null }>(
          `select tenant_id, action, owner_id from tenant_deletion_due()`,
        );
        await c.query('begin');
        return r.rows.filter((x) => [due, soon, later].includes(x.tenant_id));
      });
    expect(await sweep()).toEqual(
      expect.arrayContaining([
        { tenant_id: due, action: 'claimed', owner_id: null },
        { tenant_id: soon, action: 'remind', owner_id: soonOwner },
      ]),
    );
    expect(await sweep()).toEqual([]);
    const job = (
      await q<{ payload: unknown; topic: string; group_key: string }>(
        `select payload, topic, group_key from outbox where tenant_id = $1`,
        [due],
      )
    ).rows;
    expect(job).toEqual([
      {
        payload: { kind: 'tenant_purge', tenantId: due },
        topic: 'ingest',
        group_key: `purge:${due}`,
      },
    ]);
    const states = (
      await q(
        `select id, purge_started_at is not null as claimed, deletion_reminded_at is not null as reminded
               from tenants where id = any($1) order by delete_after`,
        [[due, soon, later]],
      )
    ).rows;
    expect(states).toEqual([
      { id: due, claimed: true, reminded: false },
      { id: soon, claimed: false, reminded: true },
      { id: later, claimed: false, reminded: false },
    ]);
  });

  it('visitor_tenant_state().deleting is true while scheduled, and inbound routes resolve nothing', async () => {
    const t = await newTenant();
    const conn = async (kind: string) =>
      (
        await q<{ id: string }>(
          `insert into channel_connections (tenant_id, kind, state) values ($1, $2, 'live') returning id`,
          [t, kind],
        )
      ).rows[0]!.id;
    const tg = await conn('telegram');
    const em = await conn('email');
    const local = `own-rls-${randomUUID().slice(0, 8)}`;
    await q(
      `insert into telegram_settings (tenant_id, connection_id, bot_id, bot_username, bot_name, webhook_secret_hash)
       values ($1, $2, $3, 'own_rls_bot', 'Own RLS', decode(repeat('00', 32), 'hex'))`,
      [t, tg, Math.floor(Math.random() * 1e9) + 1e9],
    );
    await q(
      `insert into email_settings (tenant_id, connection_id, forwarding_local) values ($1, $2, $3)`,
      [t, em, local],
    );
    const read = () =>
      asRole('app_agent_visitor', t, async (c) => {
        return (await c.query(`select deleting, suspended from visitor_tenant_state()`)).rows[0];
      });
    const routes = () =>
      asRole('app_agent_visitor', null, async (c) => ({
        email: (await c.query(`select tenant_id from email_route($1)`, [local])).rows,
        hook: (await c.query(`select tenant_id from channel_hook_route($1, 'telegram')`, [tg]))
          .rows,
      }));
    expect(await read()).toEqual({ deleting: false, suspended: false });
    expect(await routes()).toEqual({ email: [{ tenant_id: t }], hook: [{ tenant_id: t }] });
    await q(
      `update tenants set deletion_requested_at = now(), delete_after = now() + interval '30 days' where id = $1`,
      [t],
    );
    expect(await read()).toEqual({ deleting: true, suspended: false });
    expect(await routes()).toEqual({ email: [], hook: [] });
    await q(`update tenants set deletion_requested_at = null, delete_after = null where id = $1`, [
      t,
    ]);
    expect(await routes()).toEqual({ email: [{ tenant_id: t }], hook: [{ tenant_id: t }] });
  });

  it('the operator list and detail report state deleting with the dates', async () => {
    const t = await newTenant(`now(), now() + interval '30 days'`);
    const rows = await asRole('app_operator', null, async (c) => ({
      list: (
        await c.query(
          `select id, status from ops_tenants(null, null, 'deleting', null, null, null, 1)`,
        )
      ).rows,
      one: (await c.query(`select status, delete_after is not null as d from ops_tenant($1)`, [t]))
        .rows[0],
    }));
    expect(rows.list).toContainEqual({ id: t, status: 'deleting' });
    expect(rows.list.every((r) => r.status === 'deleting')).toBe(true);
    expect(rows.one).toEqual({ status: 'deleting', d: true });
  });
});

describe('plans, limits and downgrades (FEAT-067)', () => {
  const q = <T extends pg.QueryResultRow = Record<string, unknown>>(
    sql: string,
    args: unknown[] = [],
  ) => owner.query<T>(sql, args);

  async function newTenant(plan = 'growth') {
    const slug = `plan-${randomUUID().slice(0, 8)}`;
    const t = (
      await q<{ id: string }>(
        `insert into tenants (slug, name, widget_key, plan) values ($1, 'Plan Co', $2, $3) returning id`,
        [slug, `wk_${slug}`, plan],
      )
    ).rows[0]!.id;
    const u = (
      await q<{ id: string }>(
        `insert into users (email, display_name) values ($1, 'Plan Owner') returning id`,
        [`plan-${randomUUID()}@example.test`],
      )
    ).rows[0]!.id;
    await q(`insert into memberships (tenant_id, user_id, role) values ($1, $2, 'owner')`, [t, u]);
    return { t, owner: u };
  }

  async function website(
    t: string,
    o: { included?: number; limit?: number; status?: string; created?: string } = {},
  ) {
    const d = `s${randomUUID().slice(0, 8)}.test`;
    return (
      await q<{ id: string }>(
        `insert into kb_sources (tenant_id, kind, name, url, domain, page_limit, attested_by, attested_at,
                                 created_by, status, failure, pages_included, created_at)
         values ($1, 'website', $2, $3, $2, $4, 'u', now(), 'u', $5, $6, $7, ${o.created ?? 'now()'}) returning id`,
        [
          t,
          d,
          `https://${d}/`,
          o.limit ?? 100,
          o.status ?? 'ready',
          o.status === 'failed' ? 'site_unreachable' : null,
          o.included ?? 0,
        ],
      )
    ).rows[0]!.id;
  }

  async function file(t: string, created = 'now()', kind = 'file') {
    return (
      await q<{ id: string }>(
        `insert into kb_sources (tenant_id, kind, name, upload_key, file_size, created_by, status, created_at)
         values ($1, $2, 'f.pdf', $3, 10, 'u', 'ready', ${created}) returning id`,
        [t, kind, `up/${randomUUID()}`],
      )
    ).rows[0]!.id;
  }

  async function channel(t: string, kind: string, state: string, changed = 'now()') {
    return (
      await q<{ id: string }>(
        `insert into channel_connections (tenant_id, kind, state, state_changed_at, offline_mode)
         values ($1, $2, $3, ${changed}, $4)
         on conflict (tenant_id, kind) do update set state = excluded.state, state_changed_at = excluded.state_changed_at
         returning id`,
        [t, kind, state, kind === 'widget' ? 'hidden' : 'message'],
      )
    ).rows[0]!.id;
  }

  async function pending(t: string, from: string, to: string) {
    return (
      await q<{ id: string }>(
        `insert into plan_downgrades (tenant_id, from_plan, to_plan, effective_at)
         values ($1, $2, $3, now() + interval '7 days') returning id`,
        [t, from, to],
      )
    ).rows[0]!.id;
  }

  const usage = (
    t: string,
    role: 'app_dashboard' | 'app_operator' | 'app_outbox' = 'app_dashboard',
  ) =>
    asRole(role, t, async (c) => {
      const { rows } = await c.query<{ metric: string; used: number }>(
        `select metric, used from plan_usage_of($1)`,
        [t],
      );
      return Object.fromEntries(rows.map((r) => [r.metric, r.used]));
    });

  it('plan_limit() holds the SRS D2 and D6 numbers', async () => {
    const { rows } = await q<{ plan: string; metric: string; v: number | null }>(
      `select p as plan, m as metric, plan_limit(p, m) as v
         from unnest(array['starter','growth','pro']) p, unnest(array['conversations','pages','files','channels']) m`,
    );
    const got = Object.fromEntries(rows.map((r) => [`${r.plan}.${r.metric}`, r.v]));
    expect(got).toEqual({
      'starter.conversations': 1000,
      'starter.pages': 100,
      'starter.files': 50,
      'starter.channels': 1,
      'growth.conversations': 3000,
      'growth.pages': 500,
      'growth.files': 200,
      'growth.channels': null,
      'pro.conversations': 10000,
      'pro.pages': 2000,
      'pro.files': 1000,
      'pro.channels': null,
    });
  });

  it('both tables are tenant-isolated', async () => {
    const a = await newTenant();
    const b = await newTenant();
    const pa = await pending(a.t, 'growth', 'starter');
    await pending(b.t, 'growth', 'starter');
    await q(
      `insert into plan_usage_alerts (tenant_id, metric, level, period) values ($1, 'files', 80, 'stock'), ($2, 'files', 80, 'stock')`,
      [a.t, b.t],
    );
    for (const role of ['app_dashboard', 'app_operator', 'app_outbox', 'app_export'] as const) {
      const rows = await asRole(
        role,
        a.t,
        async (c) => (await c.query(`select id, tenant_id from plan_downgrades`)).rows,
      );
      expect(rows, role).toEqual([{ id: pa, tenant_id: a.t }]);
    }
    const alerts = await asRole(
      'app_dashboard',
      a.t,
      async (c) => (await c.query(`select tenant_id from plan_usage_alerts`)).rows,
    );
    expect(alerts).toEqual([{ tenant_id: a.t }]);
    // Writes into another tenant fail; the dashboard can't write alerts or apply by hand.
    await expect(
      asRole('app_operator', a.t, (c) =>
        c.query(
          `insert into plan_downgrades (tenant_id, from_plan, to_plan, effective_at) values ($1, 'growth', 'starter', now())`,
          [b.t],
        ),
      ),
    ).rejects.toThrow(/row-level security/);
    await expect(
      asRole('app_dashboard', a.t, (c) => c.query(`update plan_downgrades set state = 'applied'`)),
    ).rejects.toThrow(/permission denied/);
    await expect(
      asRole('app_dashboard', a.t, (c) =>
        c.query(
          `insert into plan_usage_alerts (tenant_id, metric, level, period) values ($1, 'pages', 80, 'stock')`,
          [a.t],
        ),
      ),
    ).rejects.toThrow(/permission denied/);
    // One pending row per tenant.
    await expect(pending(a.t, 'pro', 'starter')).rejects.toThrow(/plan_downgrades_pending_uq/);
  });

  it('plan_usage_of counts what enforcement counts, in the caller tenant only', async () => {
    const { t } = await newTenant();
    const other = await newTenant();
    await website(t, { included: 30 });
    await website(t, { included: 5, status: 'failed' });
    await website(t, { included: 3, limit: 40, status: 'processing' }); // reserves its 40
    const paused = await website(t, { included: 70 });
    await q(`update kb_sources set paused_at = now() where id = $1`, [paused]);
    await file(t);
    await file(t, 'now()', 'spreadsheet');
    await file(t, 'now()', 'chat');
    const pf = await file(t);
    await q(`update kb_sources set paused_at = now() where id = $1`, [pf]);
    await channel(t, 'widget', 'live');
    await channel(t, 'email', 'live');
    await channel(t, 'telegram', 'offline');
    // Conversations: this SGT month only (one just before the month started does not count).
    await q(
      `insert into conversations (tenant_id, channel, visitor_id, created_at) values
         ($1, 'widget', gen_random_uuid(), now()),
         ($1, 'widget', gen_random_uuid(), (date_trunc('month', now() at time zone 'Asia/Singapore') at time zone 'Asia/Singapore')),
         ($1, 'widget', gen_random_uuid(), (date_trunc('month', now() at time zone 'Asia/Singapore') at time zone 'Asia/Singapore') - interval '1 second')`,
      [t],
    );
    const expected = { conversations: 2, pages: 75, files: 3, channels: 1 };
    expect(await usage(t)).toEqual(expected);
    expect(await usage(t, 'app_operator')).toEqual(expected);
    // Another tenant's ID from this tenant's context returns nothing.
    const leak = await asRole(
      'app_dashboard',
      other.t,
      async (c) => (await c.query(`select * from plan_usage_of($1)`, [t])).rows,
    );
    expect(leak).toEqual([]);
  });

  it("a paused source's facts leave visitor_facts and visitor_chunks; resuming brings them back", async () => {
    const { t } = await newTenant();
    const s = await website(t, { included: 1 });
    const f = (
      await q<{ id: string }>(
        `insert into facts (tenant_id, type, status, value, source_id, provenance, confidence)
         values ($1, 'faq', 'approved', '{}', $2, '{}', 0.9) returning id`,
        [t, s],
      )
    ).rows[0]!.id;
    const visible = () =>
      asRole(
        'app_agent_visitor',
        t,
        async (c) => (await c.query(`select id from visitor_facts where id = $1`, [f])).rowCount,
      );
    expect(await visible()).toBe(1);
    await q(`update kb_sources set paused_at = now() where id = $1`, [s]);
    expect(await visible()).toBe(0);
    // Staff still see it.
    expect(
      await asRole(
        'app_dashboard',
        t,
        async (c) => (await c.query(`select id from facts where id = $1`, [f])).rowCount,
      ),
    ).toBe(1);
    await q(`update kb_sources set paused_at = null where id = $1`, [s]);
    expect(await visible()).toBe(1);
  });

  it('a paused channel must be offline and never the widget', async () => {
    const { t } = await newTenant();
    const w = await channel(t, 'widget', 'live');
    const e = await channel(t, 'email', 'offline');
    await expect(
      q(`update channel_connections set plan_paused_at = now() where id = $1`, [w]),
    ).rejects.toThrow(/plan_paused_ck/);
    await q(`update channel_connections set plan_paused_at = now() where id = $1`, [e]);
    await expect(
      asRole('app_dashboard', t, (c) =>
        c.query(`update channel_connections set state = 'live' where id = $1`, [e]),
      ),
    ).rejects.toThrow(/plan_paused_ck/);
  });

  it('plan_downgrade_apply pauses the default selection, sets the plan, deletes nothing and refuses twice', async () => {
    const { t } = await newTenant('growth');
    const s1 = await website(t, { included: 80, created: "now() - interval '3 days'" });
    const s2 = await website(t, { included: 30, created: "now() - interval '2 days'" }); // 110 > 100
    const s3 = await website(t, { included: 15, created: "now() - interval '1 day'" }); // 95 fits
    const files = [];
    for (let i = 0; i < 52; i++) files.push(await file(t, `now() - interval '${100 - i} minutes'`));
    await channel(t, 'widget', 'live');
    const c1 = await channel(t, 'email', 'live', "now() - interval '5 days'");
    const c2 = await channel(t, 'telegram', 'live', "now() - interval '1 day'");
    const id = await pending(t, 'growth', 'starter');
    const counts = async () =>
      (
        await q<{ s: number; c: number }>(
          `select (select count(*)::int from kb_sources where tenant_id = $1) s,
                  (select count(*)::int from channel_connections where tenant_id = $1) c`,
          [t],
        )
      ).rows[0];
    const before = await counts();
    const def = await asRole(
      'app_dashboard',
      t,
      async (c) =>
        (
          await c.query<{ kind: string; id: string; keep: boolean }>(
            `select * from plan_downgrade_default($1, 'starter')`,
            [t],
          )
        ).rows,
    );
    expect(
      def
        .filter((r) => !r.keep)
        .map((r) => r.id)
        .sort(),
    ).toEqual([s2, files[50], files[51], c2].sort());
    const out = await asRole('app_outbox', t, async (c) => {
      const r = (await c.query(`select * from plan_downgrade_apply($1, $2, 'scheduler')`, [t, id]))
        .rows[0];
      await c.query('commit');
      await c.query('begin');
      return r;
    });
    expect(out).toEqual({
      from_plan: 'growth',
      to_plan: 'starter',
      paused_sources: 3,
      paused_channels: 1,
    });
    expect(await counts()).toEqual(before);
    const st = await q<{ id: string }>(
      `select id from kb_sources where tenant_id = $1 and paused_at is not null`,
      [t],
    );
    expect(st.rows.map((r) => r.id).sort()).toEqual([s2, files[50], files[51]].sort());
    const ch = await q(
      `select id, state, plan_paused_at is not null as paused from channel_connections where id in ($1, $2) order by state`,
      [c1, c2],
    );
    expect(ch.rows).toEqual([
      { id: c1, state: 'live', paused: false },
      { id: c2, state: 'offline', paused: true },
    ]);
    const tn = await q(
      `select plan, plan_assigned_at is not null as assigned from tenants where id = $1`,
      [t],
    );
    expect(tn.rows[0]).toEqual({ plan: 'starter', assigned: true });
    const row = await q(`select state, applied_by from plan_downgrades where id = $1`, [id]);
    expect(row.rows[0]).toEqual({ state: 'applied', applied_by: 'scheduler' });
    expect(await usage(t)).toMatchObject({ pages: 95, files: 50, channels: 1 });
    await expect(
      asRole('app_dashboard', t, (c) =>
        c.query(`select * from plan_downgrade_apply($1, $2, 'owner')`, [t, id]),
      ),
    ).rejects.toMatchObject({ code: 'KP001' });
    // From another tenant's context: refused.
    const other = await newTenant();
    await expect(
      asRole('app_dashboard', other.t, (c) =>
        c.query(`select * from plan_downgrade_apply($1, $2, 'owner')`, [t, id]),
      ),
    ).rejects.toMatchObject({ code: 'KP002' });
    void s1;
    void s3;
  });

  it("plan_downgrade_apply follows the Owner's saved selection", async () => {
    const { t, owner: u } = await newTenant('growth');
    const old = await website(t, { included: 90, created: "now() - interval '2 days'" });
    const keep = await website(t, { included: 60, created: "now() - interval '1 day'" });
    const id = await pending(t, 'growth', 'starter');
    await asRole('app_dashboard', t, async (c) => {
      await c.query(
        `update plan_downgrades set keep_source_ids = $2, keep_channel_ids = '{}', chosen_by = $3, chosen_at = now(), version = version + 1 where id = $1`,
        [id, [keep], u],
      );
      const r = (await c.query(`select * from plan_downgrade_apply($1, $2, 'owner')`, [t, id]))
        .rows[0];
      expect(r).toMatchObject({ paused_sources: 1, paused_channels: 0 });
      const p = await c.query(`select id from kb_sources where paused_at is not null`);
      expect(p.rows).toEqual([{ id: old }]);
    });
  });

  it('plan_downgrades_due lists due rows of tenants not being deleted, with the Owner', async () => {
    const a = await newTenant();
    const da = await pending(a.t, 'growth', 'starter');
    await q(
      `update plan_downgrades set requested_at = now() - interval '8 days', effective_at = now() - interval '1 minute' where id = $1`,
      [da],
    );
    const b = await newTenant();
    const db = await pending(b.t, 'growth', 'starter');
    await q(
      `update plan_downgrades set requested_at = now() - interval '8 days', effective_at = now() - interval '1 minute' where id = $1`,
      [db],
    );
    await q(
      `update tenants set deletion_requested_at = now(), delete_after = now() + interval '30 days' where id = $1`,
      [b.t],
    );
    const rows = await asRole(
      'app_outbox',
      null,
      async (c) => (await c.query(`select * from plan_downgrades_due()`)).rows,
    );
    expect(rows).toContainEqual({ tenant_id: a.t, id: da, owner_id: a.owner });
    expect(rows.find((r) => r.tenant_id === b.t)).toBeUndefined();
    await expect(
      asRole('app_dashboard', a.t, (c) => c.query(`select * from plan_downgrades_due()`)),
    ).rejects.toThrow(/permission denied/);
  });

  it('plan_usage_sweep alerts once per level, re-arms stock rows and skips deleting tenants', async () => {
    const { t, owner: u } = await newTenant('starter');
    for (let i = 0; i < 40; i++) await file(t); // 80 % of 50
    const del = await newTenant('starter');
    for (let i = 0; i < 45; i++) await file(del.t);
    await q(
      `update tenants set deletion_requested_at = now(), delete_after = now() + interval '30 days' where id = $1`,
      [del.t],
    );
    const sweep = () =>
      asRole('app_outbox', null, async (c) => {
        const r = (await c.query(`select * from plan_usage_sweep()`)).rows;
        await c.query('commit');
        await c.query('begin');
        return r;
      });
    const first = (await sweep()).filter((r) => r.tenant_id === t || r.tenant_id === del.t);
    expect(first).toEqual([
      {
        tenant_id: t,
        metric: 'files',
        level: 80,
        used: 40,
        limit: 50,
        period: 'stock',
        owner_id: u,
      },
    ]);
    expect((await sweep()).filter((r) => r.tenant_id === t)).toEqual([]);
    // Falling below re-arms the stock row; reaching it again alerts again.
    await q(
      `delete from kb_sources where id in (select id from kb_sources where tenant_id = $1 limit 2)`,
      [t],
    );
    expect((await sweep()).filter((r) => r.tenant_id === t)).toEqual([]);
    expect(
      (await q(`select count(*)::int n from plan_usage_alerts where tenant_id = $1`, [t])).rows[0],
    ).toEqual({ n: 0 });
    for (let i = 0; i < 12; i++) await file(t); // 50 / 50
    const again = (await sweep()).filter((r) => r.tenant_id === t).map((r) => r.level);
    expect(again.sort((x, y) => x - y)).toEqual([80, 100]);
    // Conversations use the SGT month as the period.
    await q(
      `insert into conversations (tenant_id, channel, visitor_id) select $1, 'widget', gen_random_uuid() from generate_series(1, 800)`,
      [t],
    );
    const conv = (await sweep()).filter((r) => r.tenant_id === t);
    expect(conv).toHaveLength(1);
    expect(conv[0]).toMatchObject({ metric: 'conversations', level: 80, limit: 1000 });
    expect(conv[0].period).toMatch(/^\d{4}-\d{2}$/);
  });
});

describe('operator alerts (FEAT-071 §4, AC-8)', () => {
  const key = (kind: string, t: string) => `${kind}:${t}:2026-12-23T10`;

  it('tenant zones cannot read or write operator_alerts; only app_operator reads it', async () => {
    for (const role of [
      'app_dashboard',
      'app_agent_visitor',
      'app_outbox',
      'app_identity',
    ] as const)
      for (const stmt of [
        `select * from operator_alerts`,
        `insert into operator_alerts (kind, target_tenant_id, dedupe_key, detail) values ('message_limit', '${TENANT_A}', 'x', '{}')`,
      ])
        await expect(
          asRole(role, TENANT_A, (c) => c.query(stmt)),
          `${role}: ${stmt}`,
        ).rejects.toThrow(/permission denied/);
    await asRole('app_operator', null, (c) => c.query(`select count(*) from operator_alerts`));
    for (const stmt of [
      `insert into operator_alerts (kind, target_tenant_id, dedupe_key, detail) values ('message_limit', '${TENANT_A}', 'x', '{}')`,
      `update operator_alerts set detail = '{}'`,
      `delete from operator_alerts`,
    ])
      await expect(
        asRole('app_operator', null, (c) => c.query(stmt)),
        stmt,
      ).rejects.toThrow(/permission denied/);
  });

  it('ops_raise_alert takes abuse kinds for the transaction tenant and updates counts until emailed', async () => {
    const k = key('message_limit', TENANT_A);
    /** Like asRole, but commits. */
    const commit = async (
      role: 'app_agent_visitor' | 'app_outbox',
      t: string | null,
      fn: (c: pg.Client) => Promise<unknown>,
    ) => {
      const c = new pg.Client({ connectionString: tdb.urlFor(role) });
      await c.connect();
      try {
        await c.query('begin');
        if (t) await c.query(`select set_config('app.tenant_id', $1, true)`, [t]);
        await fn(c);
        await c.query('commit');
      } finally {
        await c.end();
      }
    };
    const raise = (c: pg.Client, kind: string, t: string, dedupe: string, n: number) =>
      c.query(`select ops_raise_alert($1, $2, $3, $4::jsonb)`, [kind, t, dedupe, { refused: n }]);
    await expect(
      asRole('app_agent_visitor', TENANT_A, (c) =>
        raise(c, 'spend_spike', TENANT_A, key('spend_spike', TENANT_A), 1),
      ),
    ).rejects.toThrow(/not allowed/);
    await expect(
      asRole('app_agent_visitor', TENANT_A, (c) =>
        raise(c, 'message_limit', TENANT_B, key('message_limit', TENANT_B), 1),
      ),
    ).rejects.toThrow(/tenant mismatch/);
    await expect(
      asRole('app_agent_visitor', TENANT_A, (c) =>
        raise(c, 'message_limit', TENANT_A, key('conversation_limit', TENANT_A), 1),
      ),
    ).rejects.toThrow(/bad dedupe key/);
    await expect(
      asRole('app_dashboard', TENANT_A, (c) => raise(c, 'message_limit', TENANT_A, k, 1)),
    ).rejects.toThrow(/permission denied/);

    await commit('app_agent_visitor', TENANT_A, (c) => raise(c, 'message_limit', TENANT_A, k, 10));
    await commit('app_outbox', null, (c) => raise(c, 'message_limit', TENANT_A, k, 12));
    const detail = async () =>
      (
        await owner.query(
          `select kind, target_tenant_id, detail from operator_alerts where dedupe_key = $1`,
          [k],
        )
      ).rows;
    expect(await detail()).toEqual([
      { kind: 'message_limit', target_tenant_id: TENANT_A, detail: { refused: 12 } },
    ]);
    // Emailed: later counts no longer change it.
    await owner.query(`update operator_alerts set emailed_at = now() where dedupe_key = $1`, [k]);
    await commit('app_agent_visitor', TENANT_A, (c) => raise(c, 'message_limit', TENANT_A, k, 99));
    expect((await detail())[0].detail).toEqual({ refused: 12 });
    await owner.query(`delete from operator_alerts`);
  });
});

describe('security incidents (FEAT-072 §4, AC-9)', () => {
  const TABLES = ['incidents', 'incident_tenants', 'incident_notices', 'incident_events'];
  let seq = 100;

  async function seedIncident() {
    const op = await owner.query(
      `insert into operators (email, display_name) values ($1, 'Incident Op') returning id`,
      [`inc-${randomUUID()}@kakiagent.test`],
    );
    const opId = op.rows[0].id as string;
    const inc = await owner.query(
      `insert into incidents (ref, title, source, detected_at, summary, created_by)
       values ($1, 'Test', 'staff', now(), 'Something', $2) returning id`,
      [`INC-2099-${seq++}`, opId],
    );
    const incId = inc.rows[0].id as string;
    await owner.query(
      `insert into incident_tenants (incident_id, target_tenant_id, added_by) values ($1, $2, $3)`,
      [incId, TENANT_A, opId],
    );
    const n = await owner.query(
      `insert into incident_notices (incident_id, target_tenant_id, kind, subject, body, queued_by)
       values ($1, $2, 'initial', 's', 'b', $3) returning id`,
      [incId, TENANT_A, opId],
    );
    await owner.query(
      `insert into incident_events (incident_id, kind, operator_id) values ($1, 'recorded', $2)`,
      [incId, opId],
    );
    return { opId, incId, noticeId: n.rows[0].id as string };
  }

  it('tenant zones cannot read the register; app_operator cannot rewrite the record', async () => {
    const { incId } = await seedIncident();
    for (const role of [
      'app_dashboard',
      'app_agent_visitor',
      'app_outbox',
      'app_identity',
      'app_ingest',
      'app_export',
    ] as const)
      for (const t of TABLES)
        await expect(
          asRole(role, TENANT_A, (c) => c.query(`select * from ${t}`)),
          `${role}: ${t}`,
        ).rejects.toThrow(/permission denied/);
    for (const t of TABLES)
      await asRole('app_operator', null, (c) => c.query(`select count(*) from ${t}`));
    for (const stmt of [
      `update incident_events set note = 'x'`,
      `delete from incident_events`,
      `update incident_notices set body = 'x'`,
      `delete from incident_notices`,
      `delete from incidents`,
      `delete from incident_tenants`,
      `update incidents set ref = 'INC-2099-999' where id = '${incId}'`,
      `update incidents set created_by = null`,
      `select * from incident_ref_counters`,
    ])
      await expect(
        asRole('app_operator', null, (c) => c.query(stmt)),
        stmt,
      ).rejects.toThrow(/permission denied/);
    // Assessment columns are writable.
    await asRole('app_operator', null, (c) =>
      c.query(`update incidents set cause = 'c', version = version + 1 where id = $1`, [incId]),
    );
  });

  it('the timeline refuses UPDATE and DELETE for the table owner too', async () => {
    const { incId } = await seedIncident();
    await expect(
      owner.query(`update incident_events set note = 'x' where incident_id = $1`, [incId]),
    ).rejects.toThrow(/append-only/);
    await expect(
      owner.query(`delete from incident_events where incident_id = $1`, [incId]),
    ).rejects.toThrow(/append-only/);
  });

  it('incident_next_ref counts per SGT year; app_outbox reaches notices only through functions', async () => {
    const ref = async (at: string) =>
      asRole('app_operator', null, async (c) => {
        const a = await c.query(`select incident_next_ref($1::timestamptz) as r`, [at]);
        const b = await c.query(`select incident_next_ref($1::timestamptz) as r`, [at]);
        return [a.rows[0].r, b.rows[0].r] as string[];
      });
    // 2031-12-31 16:30 UTC is 2032-01-01 00:30 in Singapore.
    expect(await ref('2031-12-31T16:30:00Z')).toEqual(['INC-2032-001', 'INC-2032-002']);
    await expect(
      asRole('app_dashboard', TENANT_A, (c) => c.query(`select incident_next_ref(now())`)),
    ).rejects.toThrow(/permission denied/);
    const { noticeId } = await seedIncident();
    const due = await asRole('app_outbox', null, (c) =>
      c.query(`select id from incident_notices_due(now() + interval '1 minute', 100)`),
    );
    expect(due.rows.map((r) => r.id)).toContain(noticeId);
    await expect(
      asRole('app_operator', null, (c) => c.query(`select * from incident_notices_due(now(), 1)`)),
    ).rejects.toThrow(/permission denied/);
  });
});

describe('legal documents (FEAT-073 §4, AC-2)', () => {
  async function scheduled(document = 'tos') {
    const label = `t${randomUUID().slice(0, 8)}`;
    const seq = await owner.query(
      `select coalesce(max(seq), 0) + 1 as n from legal_documents where document = $1`,
      [document],
    );
    const r = await owner.query(
      `insert into legal_documents (document, seq, version, title, summary, material, needs_notice,
                                    notice_subject, notice_body, withdrawal_body, effective_at)
       values ($1, $2, $3, 'Terms of Service', 'Change.', true, true, 's', 'b', 'w',
               now() + interval '40 days') returning id`,
      [document, seq.rows[0].n, label],
    );
    return r.rows[0].id as string;
  }

  it('seeds the three terms at 2026-10-20 and the sub-processor list', async () => {
    const { rows } = await owner.query(
      `select document, version, material, snapshot is not null as snap from legal_documents
        where seq = 1 order by document`,
    );
    expect(rows).toEqual([
      { document: 'aup', version: '2026-10-20', material: true, snap: false },
      { document: 'dpa', version: '2026-10-20', material: true, snap: false },
      { document: 'subprocessors', version: '2026-10-27', material: false, snap: true },
      { document: 'tos', version: '2026-10-20', material: true, snap: false },
    ]);
  });

  it('every zone reads versions; only app_operator writes, and only withdrawal', async () => {
    for (const role of [
      'app_dashboard',
      'app_agent_visitor',
      'app_outbox',
      'app_identity',
    ] as const)
      await asRole(role, TENANT_A, (c) => c.query(`select count(*) from legal_documents`));
    for (const role of [
      'app_dashboard',
      'app_agent_visitor',
      'app_outbox',
      'app_identity',
    ] as const)
      for (const stmt of [
        `select * from legal_notices`,
        `update legal_documents set withdrawn_at = now()`,
        `delete from legal_documents`,
      ])
        await expect(
          asRole(role, TENANT_A, (c) => c.query(stmt)),
          `${role}: ${stmt}`,
        ).rejects.toThrow(/permission denied/);
    for (const stmt of [
      `update legal_documents set summary = 'x'`,
      `insert into legal_notices (version_id, target_tenant_id, kind, roles)
       select id, '${TENANT_A}', 'notice', '{owner}' from legal_documents limit 1`,
    ])
      await expect(
        asRole('app_operator', null, (c) => c.query(stmt)),
        stmt,
      ).rejects.toThrow(/permission denied/);
  });

  it('versions are immutable: one withdrawal before they take effect, never a delete', async () => {
    const id = await scheduled();
    await expect(owner.query(`delete from legal_documents where id = $1`, [id])).rejects.toThrow(
      /never deleted/,
    );
    const [seeded] = (
      await owner.query(`select id from legal_documents where document = 'tos' and seq = 1`)
    ).rows;
    const op = await owner.query(
      `insert into operators (email, display_name) values ($1, 'Legal Op') returning id`,
      [`legal-${randomUUID()}@kakiagent.test`],
    );
    const opId = op.rows[0].id as string;
    // In effect already: no withdrawal.
    await expect(
      asRole('app_operator', null, (c) =>
        c.query(
          `update legal_documents set withdrawn_at = now(), withdrawn_by = $2 where id = $1`,
          [seeded.id, opId],
        ),
      ),
    ).rejects.toThrow(/only be withdrawn/);
    await asRole('app_operator', null, async (c) => {
      await c.query(
        `update legal_documents set withdrawn_at = now(), withdrawn_by = $2 where id = $1`,
        [id, opId],
      );
      await expect(
        c.query(`update legal_documents set withdrawn_at = now() where id = $1`, [id]),
      ).rejects.toThrow(/only be withdrawn/);
    });
    await expect(owner.query(`truncate legal_documents cascade`)).rejects.toThrow(/never deleted/);
  });

  it('the notice functions are reachable only from their zones', async () => {
    const id = await scheduled('aup');
    await asRole('app_operator', null, (c) =>
      c.query(`select legal_notice_fanout($1, 'notice', now()) as n`, [id]),
    );
    // Committed for the outbox zone's claim below.
    const n = await owner.query(`select legal_notice_fanout($1, 'notice', now()) as n`, [id]);
    expect(n.rows[0].n).toBeGreaterThanOrEqual(2);
    await expect(
      asRole('app_dashboard', TENANT_A, (c) =>
        c.query(`select legal_notice_fanout($1, 'notice', now())`, [id]),
      ),
    ).rejects.toThrow(/permission denied/);
    await expect(
      asRole('app_operator', null, (c) => c.query(`select * from legal_notices_due(now(), 1)`)),
    ).rejects.toThrow(/permission denied/);
    const due = await asRole('app_outbox', null, (c) =>
      c.query(
        `select kind, roles from legal_notices_due(now() + interval '1 minute', 1000)
                where version_id = $1`,
        [id],
      ),
    );
    expect(due.rows.length).toBe(n.rows[0].n);
    expect(due.rows[0]).toEqual({ kind: 'notice', roles: ['owner'] });
    // Re-acceptance: the dashboard inserts its own tenant's acceptance only.
    await asRole('app_dashboard', TENANT_A, async (c) => {
      const u = await c.query(`select user_id from memberships limit 1`);
      if (!u.rows[0]) return;
      await expect(
        c.query(
          `insert into terms_acceptances (tenant_id, user_id, document, version)
           values ($1, $2, 'tos', 'x')`,
          [TENANT_B, u.rows[0].user_id],
        ),
      ).rejects.toThrow(/row-level security/);
    });
  });
});
