CREATE TABLE "plan_downgrades" (
	"tenant_id" uuid NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"from_plan" text NOT NULL,
	"to_plan" text NOT NULL,
	"state" text DEFAULT 'pending' NOT NULL,
	"requested_by" uuid,
	"requested_at" timestamp with time zone DEFAULT now() NOT NULL,
	"effective_at" timestamp with time zone NOT NULL,
	"keep_source_ids" uuid[],
	"keep_channel_ids" uuid[],
	"chosen_by" uuid,
	"chosen_at" timestamp with time zone,
	"applied_at" timestamp with time zone,
	"applied_by" text,
	"paused_sources" integer,
	"paused_channels" integer,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "plan_downgrades_state_ck" CHECK ("plan_downgrades"."state" in ('pending', 'applied', 'cancelled')),
	CONSTRAINT "plan_downgrades_plans_ck" CHECK ("plan_downgrades"."from_plan" in ('starter', 'growth', 'pro') and "plan_downgrades"."to_plan" in ('starter', 'growth', 'pro') and "plan_downgrades"."from_plan" <> "plan_downgrades"."to_plan"),
	CONSTRAINT "plan_downgrades_applied_ck" CHECK (("plan_downgrades"."state" = 'applied') = ("plan_downgrades"."applied_at" is not null and "plan_downgrades"."applied_by" is not null and "plan_downgrades"."paused_sources" is not null and "plan_downgrades"."paused_channels" is not null) and ("plan_downgrades"."applied_by" is null or "plan_downgrades"."applied_by" in ('owner', 'scheduler'))),
	CONSTRAINT "plan_downgrades_chosen_ck" CHECK (("plan_downgrades"."chosen_at" is null) = ("plan_downgrades"."keep_source_ids" is null) and ("plan_downgrades"."keep_source_ids" is null) = ("plan_downgrades"."keep_channel_ids" is null)),
	CONSTRAINT "plan_downgrades_effective_ck" CHECK ("plan_downgrades"."effective_at" >= "plan_downgrades"."requested_at")
);
--> statement-breakpoint
CREATE TABLE "plan_usage_alerts" (
	"tenant_id" uuid NOT NULL,
	"metric" text NOT NULL,
	"level" smallint NOT NULL,
	"period" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "plan_usage_alerts_tenant_id_metric_level_period_pk" PRIMARY KEY("tenant_id","metric","level","period"),
	CONSTRAINT "plan_usage_alerts_metric_ck" CHECK ("plan_usage_alerts"."metric" in ('conversations', 'pages', 'files', 'channels')),
	CONSTRAINT "plan_usage_alerts_level_ck" CHECK ("plan_usage_alerts"."level" in (80, 100)),
	CONSTRAINT "plan_usage_alerts_period_ck" CHECK ("plan_usage_alerts"."period" = 'stock' or "plan_usage_alerts"."period" ~ '^[0-9]{4}-[0-9]{2}$')
);
--> statement-breakpoint
ALTER TABLE "notifications" DROP CONSTRAINT "notifications_kind_ck";--> statement-breakpoint
ALTER TABLE "notifications" DROP CONSTRAINT "notifications_subject_ck";--> statement-breakpoint
ALTER TABLE "channel_connections" ADD COLUMN "plan_paused_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "kb_sources" ADD COLUMN "paused_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "plan_downgrades" ADD CONSTRAINT "plan_downgrades_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plan_downgrades" ADD CONSTRAINT "plan_downgrades_requested_by_operators_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."operators"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plan_downgrades" ADD CONSTRAINT "plan_downgrades_chosen_by_users_id_fk" FOREIGN KEY ("chosen_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plan_usage_alerts" ADD CONSTRAINT "plan_usage_alerts_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "plan_downgrades_pending_uq" ON "plan_downgrades" USING btree ("tenant_id") WHERE state = 'pending';--> statement-breakpoint
CREATE UNIQUE INDEX "plan_downgrades_tenant_id_uq" ON "plan_downgrades" USING btree ("tenant_id","id");--> statement-breakpoint
CREATE INDEX "plan_downgrades_due_idx" ON "plan_downgrades" USING btree ("effective_at") WHERE state = 'pending';--> statement-breakpoint
ALTER TABLE "channel_connections" ADD CONSTRAINT "channel_connections_plan_paused_ck" CHECK ("channel_connections"."plan_paused_at" is null or ("channel_connections"."state" = 'offline' and "channel_connections"."kind" <> 'widget'));--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_kind_ck" CHECK ("notifications"."kind" in ('escalation', 'approval_pending', 'hot_lead', 'consent_withdrawn', 'channel_degraded', 'escalation_reminder', 'approval_undeliverable', 'test', 'dsr_due_soon', 'export_ready', 'export_failed', 'ownership_transfer_requested', 'ownership_transfer_answered', 'tenant_deletion_scheduled', 'tenant_deletion_reminder', 'plan_usage', 'plan_downgrade_scheduled', 'plan_downgrade_applied'));--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_subject_ck" CHECK ("notifications"."subject_type" in ('conversation', 'approval', 'lead', 'user', 'channel', 'data_request', 'export', 'ownership_transfer', 'tenant', 'plan'));--> statement-breakpoint
-- FEAT-067 §4, hand-written: plan limits and usage, pending downgrades, paused sources and
-- channels, usage alerts. Cross-tenant work only in NOLOGIN-owned functions (ADR-005).

-- plan_downgrades: the operator zone schedules and cancels; the dashboard (Owner) saves the
-- selection; applying goes through plan_downgrade_apply() only.
ALTER TABLE plan_downgrades ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE plan_downgrades FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation ON plan_downgrades USING (tenant_id = app_current_tenant()) WITH CHECK (tenant_id = app_current_tenant());--> statement-breakpoint
GRANT SELECT ON plan_downgrades TO app_dashboard, app_operator, app_outbox;--> statement-breakpoint
-- The export (EXPORT_STORES) leaves out the operator's ID.
GRANT SELECT (tenant_id, id, from_plan, to_plan, state, requested_at, effective_at, keep_source_ids,
  keep_channel_ids, chosen_by, chosen_at, applied_at, applied_by, paused_sources, paused_channels,
  version) ON plan_downgrades TO app_export;--> statement-breakpoint
GRANT UPDATE (keep_source_ids, keep_channel_ids, chosen_by, chosen_at, version) ON plan_downgrades TO app_dashboard;--> statement-breakpoint
GRANT INSERT (tenant_id, from_plan, to_plan, requested_by, effective_at) ON plan_downgrades TO app_operator;--> statement-breakpoint
GRANT UPDATE (state, version) ON plan_downgrades TO app_operator;--> statement-breakpoint

-- plan_usage_alerts: written only by plan_usage_sweep().
ALTER TABLE plan_usage_alerts ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE plan_usage_alerts FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation ON plan_usage_alerts USING (tenant_id = app_current_tenant()) WITH CHECK (tenant_id = app_current_tenant());--> statement-breakpoint
GRANT SELECT ON plan_usage_alerts TO app_dashboard;--> statement-breakpoint

-- Paused items: the dashboard already updates kb_sources; it reads and clears a channel's
-- pause (resume). The export and the console's support reads see the pause.
GRANT SELECT (plan_paused_at), UPDATE (plan_paused_at) ON channel_connections TO app_dashboard;--> statement-breakpoint
GRANT SELECT (paused_at) ON kb_sources TO app_export;--> statement-breakpoint

-- The operator zone writes the Owner's plan_downgrade_scheduled alert (§5.2).
GRANT SELECT (tenant_id, user_id, role, status) ON memberships TO app_operator;--> statement-breakpoint
GRANT SELECT (tenant_id, user_id, channel, dedupe_key), INSERT ON notifications TO app_operator;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION alert_channels() TO app_operator;--> statement-breakpoint

-- Visitors never see a paused source's facts (D2, ADR-010): same columns, one more filter.
-- CREATE OR REPLACE keeps the owner (kaki_visitor_views) and visitor_chunks on top.
GRANT SELECT (tenant_id, id, paused_at) ON kb_sources TO kaki_visitor_views;--> statement-breakpoint
CREATE OR REPLACE VIEW visitor_facts WITH (security_barrier = true) AS
  SELECT f.tenant_id, f.id, f.type, f.version, f.value, f.gst_treatment, f.valid_from, f.valid_until
  FROM facts f
  WHERE f.tenant_id = app_current_tenant()
    AND f.status = 'approved'
    AND (f.valid_from IS NULL OR f.valid_from <= now())
    AND (f.valid_until IS NULL OR f.valid_until > now())
    AND NOT (
      f.gst_treatment IS NOT NULL AND f.gst_treatment = 'unknown'
      AND coalesce((SELECT bp.gst_registered FROM business_profiles bp WHERE bp.tenant_id = f.tenant_id), true)
    )
    AND NOT EXISTS (
      SELECT 1 FROM kb_sources s
       WHERE s.tenant_id = f.tenant_id AND s.id = f.source_id AND s.paused_at IS NOT NULL
    );--> statement-breakpoint
ALTER VIEW visitor_facts OWNER TO kaki_visitor_views;--> statement-breakpoint

-- Limits per plan (SRS D2, D6): PLAN_LIMITS and PLAN_FAIR_USE in @kaki/tenancy mirror these
-- numbers (their test reads this file). Null = unlimited. 'conversations' is the fair-use
-- level, never a cut-off.
CREATE FUNCTION plan_limit(p_plan text, p_metric text) RETURNS integer
  LANGUAGE sql IMMUTABLE
  SET search_path = public, pg_temp
  AS $$ SELECT CASE p_metric
    WHEN 'conversations' THEN CASE p_plan WHEN 'starter' THEN 1000 WHEN 'growth' THEN 3000 WHEN 'pro' THEN 10000 END
    WHEN 'pages' THEN CASE p_plan WHEN 'starter' THEN 100 WHEN 'growth' THEN 500 WHEN 'pro' THEN 2000 END
    WHEN 'files' THEN CASE p_plan WHEN 'starter' THEN 50 WHEN 'growth' THEN 200 WHEN 'pro' THEN 1000 END
    WHEN 'channels' THEN CASE p_plan WHEN 'starter' THEN 1 ELSE NULL END
  END $$;--> statement-breakpoint

-- The pages a website source counts for (§5.1, D3): its included pages once finished, its
-- ceiling while a crawl is queued or running.
CREATE FUNCTION plan_source_pages(p_kind text, p_status text, p_included integer, p_limit integer)
  RETURNS integer
  LANGUAGE sql IMMUTABLE
  SET search_path = public, pg_temp
  AS $$ SELECT CASE WHEN p_kind <> 'website' THEN 0
                    WHEN p_status IN ('queued', 'processing') THEN coalesce(p_limit, p_included)
                    ELSE p_included END $$;--> statement-breakpoint

-- Usage (§5.1): one function feeds enforcement and the meter (DSH-08 "figures match"). It runs
-- in the caller's tenant context: tenant_isolation binds kaki_plan_usage too, and another
-- tenant's ID is refused. "This month" is the calendar month in Asia/Singapore.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'kaki_plan_usage') THEN
    CREATE ROLE kaki_plan_usage NOLOGIN;
  END IF;
END $$;--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO kaki_plan_usage;--> statement-breakpoint
GRANT SELECT (tenant_id, created_at) ON conversations TO kaki_plan_usage;--> statement-breakpoint
GRANT SELECT (tenant_id, id, kind, status, pages_included, page_limit, paused_at, created_at) ON kb_sources TO kaki_plan_usage;--> statement-breakpoint
GRANT SELECT (tenant_id, id, kind, state, state_changed_at) ON channel_connections TO kaki_plan_usage;--> statement-breakpoint
CREATE FUNCTION plan_usage_of(p_tenant uuid)
  RETURNS TABLE (metric text, used integer)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    WITH ctx AS (SELECT p_tenant AS t WHERE p_tenant = app_current_tenant())
    SELECT 'conversations'::text, (SELECT count(*)::int FROM conversations c, ctx
       WHERE c.tenant_id = ctx.t
         AND c.created_at >= (date_trunc('month', now() AT TIME ZONE 'Asia/Singapore') AT TIME ZONE 'Asia/Singapore'))
      FROM ctx
    UNION ALL
    SELECT 'pages', (SELECT coalesce(sum(plan_source_pages(s.kind, s.status, s.pages_included, s.page_limit)), 0)::int
       FROM kb_sources s, ctx WHERE s.tenant_id = ctx.t AND s.kind = 'website' AND s.paused_at IS NULL)
      FROM ctx
    UNION ALL
    SELECT 'files', (SELECT count(*)::int FROM kb_sources s, ctx
       WHERE s.tenant_id = ctx.t AND s.kind IN ('file', 'spreadsheet', 'chat') AND s.paused_at IS NULL)
      FROM ctx
    UNION ALL
    SELECT 'channels', (SELECT count(*)::int FROM channel_connections cc, ctx
       WHERE cc.tenant_id = ctx.t AND cc.kind <> 'widget' AND cc.state = 'live')
      FROM ctx
  $$;--> statement-breakpoint
ALTER FUNCTION plan_usage_of(uuid) OWNER TO kaki_plan_usage;--> statement-breakpoint
REVOKE ALL ON FUNCTION plan_usage_of(uuid) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION plan_usage_of(uuid) TO app_dashboard, app_operator, app_outbox;--> statement-breakpoint

-- The default selection (§5.2, D5) for a downgrade to p_to: sources oldest first, each kept
-- while the page and file totals still fit (a source that doesn't fit is skipped); then live
-- non-widget channels by the earliest go-live, up to the limit. Offline channels and the
-- widget are never paused, so they are never listed. Caller's tenant context, as above.
CREATE FUNCTION plan_downgrade_default(p_tenant uuid, p_to text)
  RETURNS TABLE (kind text, id uuid, keep boolean)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
  DECLARE
    page_cap integer := plan_limit(p_to, 'pages');
    file_cap integer := plan_limit(p_to, 'files');
    chan_cap integer := plan_limit(p_to, 'channels');
    pages integer := 0;
    files integer := 0;
    chans integer := 0;
    r record;
    n integer;
  BEGIN
    IF p_tenant IS DISTINCT FROM app_current_tenant() THEN
      RETURN;
    END IF;
    FOR r IN
      SELECT s.id, s.kind, plan_source_pages(s.kind, s.status, s.pages_included, s.page_limit) AS p
        FROM kb_sources s
       WHERE s.tenant_id = p_tenant AND s.paused_at IS NULL
         AND s.kind IN ('website', 'file', 'spreadsheet', 'chat')
       ORDER BY s.created_at, s.id
    LOOP
      IF r.kind = 'website' THEN
        n := pages + r.p;
        IF page_cap IS NULL OR n <= page_cap THEN
          pages := n; kind := 'source'; id := r.id; keep := true;
        ELSE
          kind := 'source'; id := r.id; keep := false;
        END IF;
      ELSE
        IF file_cap IS NULL OR files + 1 <= file_cap THEN
          files := files + 1; kind := 'source'; id := r.id; keep := true;
        ELSE
          kind := 'source'; id := r.id; keep := false;
        END IF;
      END IF;
      RETURN NEXT;
    END LOOP;
    FOR r IN
      SELECT cc.id FROM channel_connections cc
       WHERE cc.tenant_id = p_tenant AND cc.kind <> 'widget' AND cc.state = 'live'
       ORDER BY cc.state_changed_at NULLS LAST, cc.created_at, cc.id
    LOOP
      kind := 'channel'; id := r.id;
      keep := chan_cap IS NULL OR chans < chan_cap;
      IF keep THEN chans := chans + 1; END IF;
      RETURN NEXT;
    END LOOP;
  END $$;--> statement-breakpoint
GRANT SELECT (created_at) ON channel_connections TO kaki_plan_usage;--> statement-breakpoint
ALTER FUNCTION plan_downgrade_default(uuid, text) OWNER TO kaki_plan_usage;--> statement-breakpoint
REVOKE ALL ON FUNCTION plan_downgrade_default(uuid, text) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION plan_downgrade_default(uuid, text) TO app_dashboard, app_operator, app_outbox;--> statement-breakpoint

-- Applying a downgrade (§4, §5.2): in the caller's tenant context (the Owner's dashboard
-- transaction or the scheduler's). Locks the row; KP001 unless pending, KP002 for another
-- tenant. The saved selection (or the default) decides: website and file sources not kept get
-- paused_at, non-widget live channels not kept go offline and get plan_paused_at; an item
-- added or taken live after the Owner chose is kept (new additions were held to the lower
-- limits). Nothing is deleted (D2). Then the plan changes and the row is marked applied.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'kaki_plan_apply') THEN
    CREATE ROLE kaki_plan_apply NOLOGIN;
  END IF;
END $$;--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO kaki_plan_apply;--> statement-breakpoint
GRANT SELECT, UPDATE (state, applied_at, applied_by, paused_sources, paused_channels, version) ON plan_downgrades TO kaki_plan_apply;--> statement-breakpoint
GRANT SELECT (tenant_id, id, kind, created_at, paused_at), UPDATE (paused_at, updated_at) ON kb_sources TO kaki_plan_apply;--> statement-breakpoint
GRANT SELECT (tenant_id, id, kind, state, state_changed_at, plan_paused_at, version),
  UPDATE (state, state_changed_at, state_changed_by, plan_paused_at, version, updated_at) ON channel_connections TO kaki_plan_apply;--> statement-breakpoint
GRANT SELECT (id, plan), UPDATE (plan, plan_assigned_at, plan_assigned_by) ON tenants TO kaki_plan_apply;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION plan_downgrade_default(uuid, text) TO kaki_plan_apply;--> statement-breakpoint
CREATE FUNCTION plan_downgrade_apply(p_tenant uuid, p_id uuid, p_by text)
  RETURNS TABLE (from_plan text, to_plan text, paused_sources integer, paused_channels integer)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
  DECLARE
    d record;
    keep_s uuid[];
    keep_c uuid[];
    ns integer;
    nc integer;
  BEGIN
    IF p_tenant IS DISTINCT FROM app_current_tenant() THEN
      RAISE EXCEPTION 'plan_downgrade_apply: not this tenant' USING ERRCODE = 'KP002';
    END IF;
    SELECT * INTO d FROM plan_downgrades pd
     WHERE pd.tenant_id = p_tenant AND pd.id = p_id FOR UPDATE;
    IF NOT FOUND OR d.state <> 'pending' THEN
      RAISE EXCEPTION 'plan_downgrade_apply: not pending' USING ERRCODE = 'KP001';
    END IF;
    PERFORM 1 FROM tenants t WHERE t.id = p_tenant FOR UPDATE;
    IF d.chosen_at IS NULL THEN
      SELECT coalesce(array_agg(x.id) FILTER (WHERE x.kind = 'source' AND x.keep), '{}'),
             coalesce(array_agg(x.id) FILTER (WHERE x.kind = 'channel' AND x.keep), '{}')
        INTO keep_s, keep_c
        FROM plan_downgrade_default(p_tenant, d.to_plan) x;
    ELSE
      keep_s := d.keep_source_ids;
      keep_c := d.keep_channel_ids;
    END IF;

    UPDATE kb_sources s SET paused_at = now(), updated_at = now()
     WHERE s.tenant_id = p_tenant AND s.paused_at IS NULL
       AND s.kind IN ('website', 'file', 'spreadsheet', 'chat')
       AND NOT (s.id = ANY (keep_s))
       AND (d.chosen_at IS NULL OR s.created_at <= d.chosen_at);
    GET DIAGNOSTICS ns = ROW_COUNT;
    UPDATE channel_connections cc
       SET state = 'offline', state_changed_at = now(), state_changed_by = NULL,
           plan_paused_at = now(), version = cc.version + 1, updated_at = now()
     WHERE cc.tenant_id = p_tenant AND cc.kind <> 'widget' AND cc.state = 'live'
       AND NOT (cc.id = ANY (keep_c))
       AND (d.chosen_at IS NULL OR cc.state_changed_at IS NULL OR cc.state_changed_at <= d.chosen_at);
    GET DIAGNOSTICS nc = ROW_COUNT;

    UPDATE tenants t SET plan = d.to_plan, plan_assigned_at = now(), plan_assigned_by = d.requested_by
     WHERE t.id = p_tenant;
    UPDATE plan_downgrades pd
       SET state = 'applied', applied_at = now(), applied_by = p_by,
           paused_sources = ns, paused_channels = nc, version = pd.version + 1
     WHERE pd.tenant_id = p_tenant AND pd.id = p_id;
    from_plan := d.from_plan; to_plan := d.to_plan; paused_sources := ns; paused_channels := nc;
    RETURN NEXT;
  END $$;--> statement-breakpoint
ALTER FUNCTION plan_downgrade_apply(uuid, uuid, text) OWNER TO kaki_plan_apply;--> statement-breakpoint
REVOKE ALL ON FUNCTION plan_downgrade_apply(uuid, uuid, text) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION plan_downgrade_apply(uuid, uuid, text) TO app_dashboard, app_outbox;--> statement-breakpoint

-- The plan timer (§5.3), across tenants, owned by NOLOGIN kaki_plan_timer and run by
-- app_outbox. plan_downgrades_due() lists pending downgrades past their date for tenants not
-- being deleted (a suspended tenant's still applies: limits are not a service), with the
-- Owner to alert. plan_usage_sweep() computes each tenant's usage through plan_usage_of() in
-- that tenant's context, against the effective limits (the lower of the current and the
-- pending plan's), records the 80 % and 100 % levels newly reached and returns them, and
-- deletes stock rows whose metric fell back below the level (re-arming them).
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'kaki_plan_timer') THEN
    CREATE ROLE kaki_plan_timer NOLOGIN;
  END IF;
END $$;--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO kaki_plan_timer;--> statement-breakpoint
GRANT SELECT (id, plan, delete_after) ON tenants TO kaki_plan_timer;--> statement-breakpoint
CREATE POLICY plan_timer_read ON tenants FOR SELECT TO kaki_plan_timer USING (true);--> statement-breakpoint
GRANT SELECT (tenant_id, id, to_plan, state, effective_at) ON plan_downgrades TO kaki_plan_timer;--> statement-breakpoint
CREATE POLICY plan_timer_read ON plan_downgrades FOR SELECT TO kaki_plan_timer USING (true);--> statement-breakpoint
GRANT SELECT (tenant_id, user_id, role, status) ON memberships TO kaki_plan_timer;--> statement-breakpoint
CREATE POLICY plan_timer_read ON memberships FOR SELECT TO kaki_plan_timer USING (true);--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON plan_usage_alerts TO kaki_plan_timer;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION plan_usage_of(uuid) TO kaki_plan_timer;--> statement-breakpoint
CREATE FUNCTION plan_downgrades_due()
  RETURNS TABLE (tenant_id uuid, id uuid, owner_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT d.tenant_id, d.id,
           (SELECT m.user_id FROM memberships m
             WHERE m.tenant_id = d.tenant_id AND m.role = 'owner' AND m.status = 'active')
      FROM plan_downgrades d JOIN tenants t ON t.id = d.tenant_id
     WHERE d.state = 'pending' AND d.effective_at <= now() AND t.delete_after IS NULL
     ORDER BY d.effective_at
     LIMIT 100
  $$;--> statement-breakpoint
ALTER FUNCTION plan_downgrades_due() OWNER TO kaki_plan_timer;--> statement-breakpoint
REVOKE ALL ON FUNCTION plan_downgrades_due() FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION plan_downgrades_due() TO app_outbox;--> statement-breakpoint
CREATE FUNCTION plan_usage_sweep()
  RETURNS TABLE (tenant_id uuid, metric text, level smallint, used integer, "limit" integer,
                 period text, owner_id uuid)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
  DECLARE
    t record;
    u record;
    lim integer;
    lvl smallint;
    per text;
    month text := to_char(now() AT TIME ZONE 'Asia/Singapore', 'YYYY-MM');
    own uuid;
    prev text := current_setting('app.tenant_id', true);
  BEGIN
    FOR t IN
      SELECT tt.id, tt.plan,
             (SELECT d.to_plan FROM plan_downgrades d
               WHERE d.tenant_id = tt.id AND d.state = 'pending') AS pending
        FROM tenants tt WHERE tt.delete_after IS NULL ORDER BY tt.id
    LOOP
      PERFORM set_config('app.tenant_id', t.id::text, true);
      own := (SELECT m.user_id FROM memberships m
               WHERE m.tenant_id = t.id AND m.role = 'owner' AND m.status = 'active');
      FOR u IN SELECT x.metric, x.used FROM plan_usage_of(t.id) x LOOP
        lim := plan_limit(t.plan, u.metric);
        IF t.pending IS NOT NULL AND plan_limit(t.pending, u.metric) IS NOT NULL
           AND (lim IS NULL OR plan_limit(t.pending, u.metric) < lim) THEN
          lim := plan_limit(t.pending, u.metric);
        END IF;
        per := CASE WHEN u.metric = 'conversations' THEN month ELSE 'stock' END;
        IF lim IS NULL OR lim = 0 THEN
          DELETE FROM plan_usage_alerts a
           WHERE a.tenant_id = t.id AND a.metric = u.metric AND a.period = 'stock';
          CONTINUE;
        END IF;
        FOREACH lvl IN ARRAY ARRAY[80, 100]::smallint[] LOOP
          IF u.used * 100 >= lvl * lim THEN
            INSERT INTO plan_usage_alerts AS a (tenant_id, metric, level, period)
              VALUES (t.id, u.metric, lvl, per)
              ON CONFLICT DO NOTHING;
            IF FOUND THEN
              tenant_id := t.id; metric := u.metric; level := lvl; used := u.used;
              "limit" := lim; period := per; owner_id := own;
              RETURN NEXT;
            END IF;
          ELSIF per = 'stock' THEN
            DELETE FROM plan_usage_alerts a
             WHERE a.tenant_id = t.id AND a.metric = u.metric AND a.level = lvl AND a.period = 'stock';
          END IF;
        END LOOP;
      END LOOP;
    END LOOP;
    PERFORM set_config('app.tenant_id', coalesce(prev, ''), true);
  END $$;--> statement-breakpoint
ALTER FUNCTION plan_usage_sweep() OWNER TO kaki_plan_timer;--> statement-breakpoint
REVOKE ALL ON FUNCTION plan_usage_sweep() FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION plan_usage_sweep() TO app_outbox;--> statement-breakpoint

-- The tenant purge (FEAT-010 D14): both tables are deleted with the tenant.
GRANT SELECT, DELETE ON plan_downgrades, plan_usage_alerts TO kaki_tenant_purge;--> statement-breakpoint
-- tenant_purge() as in 0065, with plan_downgrades and plan_usage_alerts in its list.
CREATE OR REPLACE FUNCTION tenant_purge(p_tenant uuid, p_expect_seq bigint, p_expect_hash text,
                             p_archive_key text, p_objects jsonb, p_chain_ok boolean)
  RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
  DECLARE
    -- Children before parents (FK order); tenants last. Every table with a tenant_id column.
    tables constant text[] := array[
      'used_link_nonces', 'approvals', 'assistant_settings', 'audit_entries', 'audit_heads',
      'audit_pii', 'boundary_rules', 'business_profiles', 'email_settings', 'telegram_settings',
      'channel_connections', 'coaching_messages', 'coaching_sessions', 'leads', 'consents',
      'contact_identities', 'contact_merges', 'conversation_owners', 'conversation_summaries',
      'email_messages', 'email_threads', 'escalations', 'handoff_links', 'email_attachments',
      'message_deliveries', 'suggestions', 'messages', 'conversations', 'telegram_chats',
      'contacts', 'corrections', 'dsr_requests', 'escalation_routing', 'fact_versions',
      'kb_chunks', 'facts', 'holidays', 'inbound_events', 'invitations', 'kb_staged_facts',
      'kb_source_pages', 'kb_sources', 'lead_settings', 'notification_prefs', 'notifications',
      'telegram_alert_links', 'memberships', 'onboarding_progress', 'outbox',
      'ownership_transfers', 'plan_downgrades', 'plan_usage_alerts', 'privacy_settings', 'retention_settings', 'support_sessions',
      'support_grants', 'tenant_exports', 'terms_acceptances', 'usage_events', 'visitor_events',
      'visitor_tracking_choices', 'widget_settings', 'wording_versions'];
    tbl text;
    r record;
    h record;
    n bigint;
    counts jsonb := '{}'::jsonb;
  BEGIN
    -- A rerun after a completed purge returns the recorded counts.
    SELECT d.rows INTO counts FROM tenant_deletions d WHERE d.deleted_tenant_id = p_tenant;
    IF FOUND THEN
      RETURN counts;
    END IF;
    counts := '{}'::jsonb;
    -- The tenant's context from here on: the locks and every DELETE are tenant_isolation-bound.
    PERFORM set_config('app.tenant_id', p_tenant::text, true);
    SELECT t.deletion_requested_at, t.delete_after, t.purge_started_at INTO r
      FROM tenants t WHERE t.id = p_tenant FOR UPDATE;
    IF NOT FOUND OR r.purge_started_at IS NULL THEN
      RAISE EXCEPTION 'tenant_purge: tenant not claimed' USING ERRCODE = 'KT000';
    END IF;
    -- The head row lock waits for any append in flight (audit_head_lock) and blocks new ones.
    SELECT a.seq, a.hash INTO h FROM audit_heads a WHERE a.tenant_id = p_tenant FOR UPDATE;
    -- An empty chain (no head, or a head at seq 0) matches an empty archive.
    IF coalesce(h.seq, 0) <> p_expect_seq OR (p_expect_seq > 0 AND h.hash IS DISTINCT FROM p_expect_hash) THEN
      RAISE EXCEPTION 'tenant_purge: the chain moved since the archive' USING ERRCODE = 'KT001';
    END IF;

    FOREACH tbl IN ARRAY tables LOOP
      EXECUTE format('DELETE FROM %I WHERE tenant_id = $1', tbl) USING p_tenant;
      GET DIAGNOSTICS n = ROW_COUNT;
      counts := counts || jsonb_build_object(tbl, n);
    END LOOP;
    UPDATE sessions s SET active_tenant_id = NULL WHERE s.active_tenant_id = p_tenant;
    DELETE FROM tenants t WHERE t.id = p_tenant;
    GET DIAGNOSTICS n = ROW_COUNT;
    counts := counts || jsonb_build_object('tenants', n);
    PERFORM set_config('app.tenant_id', '', true);

    INSERT INTO tenant_deletions (deleted_tenant_id, requested_at, delete_after, purge_started_at,
                                  chain_seq, chain_hash, chain_ok, archive_key, rows, objects)
      VALUES (p_tenant, r.deletion_requested_at, r.delete_after, r.purge_started_at,
              coalesce(h.seq, 0), coalesce(h.hash, ''), p_chain_ok, p_archive_key, counts,
              coalesce(p_objects, '{}'::jsonb));
    RETURN counts;
  END $$;--> statement-breakpoint
ALTER FUNCTION tenant_purge(uuid, bigint, text, text, jsonb, boolean) OWNER TO kaki_tenant_purge;--> statement-breakpoint
REVOKE ALL ON FUNCTION tenant_purge(uuid, bigint, text, text, jsonb, boolean) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION tenant_purge(uuid, bigint, text, text, jsonb, boolean) TO app_ingest;--> statement-breakpoint
