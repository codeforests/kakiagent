CREATE TABLE "ownership_transfers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"from_user" uuid NOT NULL,
	"to_user" uuid NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"answered_at" timestamp with time zone,
	"cancel_reason" text,
	CONSTRAINT "ownership_transfers_status_ck" CHECK ("ownership_transfers"."status" in ('pending', 'accepted', 'declined', 'cancelled')),
	CONSTRAINT "ownership_transfers_cancel_ck" CHECK (("ownership_transfers"."status" = 'cancelled') = ("ownership_transfers"."cancel_reason" is not null) and ("ownership_transfers"."cancel_reason" is null or "ownership_transfers"."cancel_reason" in ('owner', 'member_changed', 'deletion', 'expired'))),
	CONSTRAINT "ownership_transfers_users_ck" CHECK ("ownership_transfers"."from_user" <> "ownership_transfers"."to_user"),
	CONSTRAINT "ownership_transfers_expiry_ck" CHECK ("ownership_transfers"."expires_at" > "ownership_transfers"."created_at")
);
--> statement-breakpoint
CREATE TABLE "tenant_deletions" (
	"deleted_tenant_id" uuid PRIMARY KEY NOT NULL,
	"requested_at" timestamp with time zone NOT NULL,
	"delete_after" timestamp with time zone NOT NULL,
	"purge_started_at" timestamp with time zone NOT NULL,
	"purged_at" timestamp with time zone DEFAULT now() NOT NULL,
	"chain_seq" bigint NOT NULL,
	"chain_hash" text NOT NULL,
	"chain_ok" boolean NOT NULL,
	"archive_key" text NOT NULL,
	"rows" jsonb NOT NULL,
	"objects" jsonb NOT NULL
);
--> statement-breakpoint
ALTER TABLE "notifications" DROP CONSTRAINT "notifications_kind_ck";--> statement-breakpoint
ALTER TABLE "notifications" DROP CONSTRAINT "notifications_subject_ck";--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN "deletion_requested_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN "deletion_requested_by" uuid;--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN "delete_after" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN "deletion_reminded_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN "purge_started_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "ownership_transfers" ADD CONSTRAINT "ownership_transfers_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ownership_transfers" ADD CONSTRAINT "ownership_transfers_from_user_users_id_fk" FOREIGN KEY ("from_user") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ownership_transfers" ADD CONSTRAINT "ownership_transfers_to_user_users_id_fk" FOREIGN KEY ("to_user") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ownership_transfers_pending_uq" ON "ownership_transfers" USING btree ("tenant_id") WHERE status = 'pending';--> statement-breakpoint
CREATE INDEX "ownership_transfers_tenant_created_idx" ON "ownership_transfers" USING btree ("tenant_id","created_at" DESC NULLS LAST);--> statement-breakpoint
ALTER TABLE "tenants" ADD CONSTRAINT "tenants_deletion_requested_by_users_id_fk" FOREIGN KEY ("deletion_requested_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
-- FEAT-010 §4: abort rather than pick an Owner if any tenant already has two.
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM memberships WHERE role = 'owner' GROUP BY tenant_id HAVING count(*) > 1) THEN
    RAISE EXCEPTION 'FEAT-010: a tenant has more than one Owner; fix it by hand before this migration';
  END IF;
END $$;--> statement-breakpoint
CREATE UNIQUE INDEX "memberships_one_owner_uq" ON "memberships" USING btree ("tenant_id") WHERE role = 'owner';--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_kind_ck" CHECK ("notifications"."kind" in ('escalation', 'approval_pending', 'hot_lead', 'consent_withdrawn', 'channel_degraded', 'escalation_reminder', 'approval_undeliverable', 'test', 'dsr_due_soon', 'export_ready', 'export_failed', 'ownership_transfer_requested', 'ownership_transfer_answered', 'tenant_deletion_scheduled', 'tenant_deletion_reminder'));--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_subject_ck" CHECK ("notifications"."subject_type" in ('conversation', 'approval', 'lead', 'user', 'channel', 'data_request', 'export', 'ownership_transfer', 'tenant'));--> statement-breakpoint
ALTER TABLE "tenants" ADD CONSTRAINT "tenants_deletion_ck" CHECK (("tenants"."deletion_requested_at" is null) = ("tenants"."delete_after" is null) and ("tenants"."delete_after" is not null or ("tenants"."deletion_requested_by" is null and "tenants"."deletion_reminded_at" is null and "tenants"."purge_started_at" is null)));--> statement-breakpoint
-- FEAT-010 §4, hand-written: ownership transfers and the swap, the deletion schedule's grants
-- and gates, the deletion timer, the purge and its one audit exception.

-- ownership_transfers: tenant isolation; the Owner requests and cancels, the target declines
-- (the dashboard zone); acceptance goes through ownership_swap() only.
ALTER TABLE ownership_transfers ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE ownership_transfers FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation ON ownership_transfers USING (tenant_id = app_current_tenant()) WITH CHECK (tenant_id = app_current_tenant());--> statement-breakpoint
GRANT SELECT ON ownership_transfers TO app_dashboard;--> statement-breakpoint
GRANT INSERT (tenant_id, from_user, to_user, expires_at) ON ownership_transfers TO app_dashboard;--> statement-breakpoint
GRANT UPDATE (status, answered_at, cancel_reason) ON ownership_transfers TO app_dashboard;--> statement-breakpoint
-- A role change or deactivation of the target cancels its pending transfer (identity's
-- updateMember, §5.1).
GRANT SELECT (tenant_id, id, to_user, status), UPDATE (status, answered_at, cancel_reason) ON ownership_transfers TO app_identity;--> statement-breakpoint
-- The tenant data export (EXPORT_STORES): user IDs are replaced by emails in the file.
GRANT SELECT ON ownership_transfers TO app_export;--> statement-breakpoint

-- ownership_swap (§4, D3): the only way a role becomes or stops being 'owner'. It runs under
-- the caller's tenant context (tenant_isolation applies to kaki_ownership too) and reads the
-- caller from app.user_id (set by withMember from the verified session). It locks the
-- transfer, then both memberships, checks, then demotes the Owner before promoting the target
-- so memberships_one_owner_uq holds at every step.
-- SQLSTATE KO001 not pending, KO002 expired, KO003 target not an active Admin, KO004 sender no
-- longer the Owner, KO005 not found or the caller is not the target.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'kaki_ownership') THEN
    CREATE ROLE kaki_ownership NOLOGIN;
  END IF;
END $$;--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO kaki_ownership;--> statement-breakpoint
GRANT SELECT (tenant_id, user_id, role, status), UPDATE (role) ON memberships TO kaki_ownership;--> statement-breakpoint
GRANT SELECT (tenant_id, id, from_user, to_user, status, expires_at), UPDATE (status, answered_at) ON ownership_transfers TO kaki_ownership;--> statement-breakpoint
CREATE FUNCTION ownership_swap(p_transfer uuid)
  RETURNS TABLE (from_user uuid, to_user uuid)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
  DECLARE
    t uuid := app_current_tenant();
    v_user text := current_setting('app.user_id', true);
    r record;
    fm record;
    tm record;
  BEGIN
    SELECT x.from_user, x.to_user, x.status, x.expires_at INTO r
      FROM ownership_transfers x WHERE x.tenant_id = t AND x.id = p_transfer FOR UPDATE;
    IF t IS NULL OR NOT FOUND OR v_user IS NULL OR r.to_user::text <> v_user THEN
      RAISE EXCEPTION 'ownership_swap: transfer not found' USING ERRCODE = 'KO005';
    END IF;
    IF r.status <> 'pending' THEN
      RAISE EXCEPTION 'ownership_swap: transfer is %', r.status USING ERRCODE = 'KO001';
    END IF;
    IF r.expires_at <= now() THEN
      RAISE EXCEPTION 'ownership_swap: transfer expired' USING ERRCODE = 'KO002';
    END IF;
    -- Both memberships, in a fixed order (user ID) so two swaps can't deadlock.
    PERFORM 1 FROM memberships m WHERE m.tenant_id = t AND m.user_id IN (r.from_user, r.to_user)
      ORDER BY m.user_id FOR UPDATE;
    SELECT m.role, m.status INTO tm FROM memberships m WHERE m.tenant_id = t AND m.user_id = r.to_user;
    IF NOT FOUND OR tm.role <> 'admin' OR tm.status <> 'active' THEN
      RAISE EXCEPTION 'ownership_swap: target is not an active Admin' USING ERRCODE = 'KO003';
    END IF;
    SELECT m.role, m.status INTO fm FROM memberships m WHERE m.tenant_id = t AND m.user_id = r.from_user;
    IF NOT FOUND OR fm.role <> 'owner' OR fm.status <> 'active' THEN
      RAISE EXCEPTION 'ownership_swap: sender is no longer the Owner' USING ERRCODE = 'KO004';
    END IF;
    UPDATE memberships m SET role = 'admin' WHERE m.tenant_id = t AND m.user_id = r.from_user;
    UPDATE memberships m SET role = 'owner' WHERE m.tenant_id = t AND m.user_id = r.to_user;
    UPDATE ownership_transfers x SET status = 'accepted', answered_at = now()
      WHERE x.tenant_id = t AND x.id = p_transfer;
    from_user := r.from_user;
    to_user := r.to_user;
    RETURN NEXT;
  END $$;--> statement-breakpoint
ALTER FUNCTION ownership_swap(uuid) OWNER TO kaki_ownership;--> statement-breakpoint
REVOKE ALL ON FUNCTION ownership_swap(uuid) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION ownership_swap(uuid) TO app_dashboard;--> statement-breakpoint

-- The deletion schedule (§4, §5.2): the Owner sets and a restore clears it (dashboard zone);
-- identity's authenticate reports 'deleting'; the operator's writes refuse while it is set;
-- the export shows the schedule without the requester's ID.
GRANT UPDATE (deletion_requested_at, deletion_requested_by, delete_after, deletion_reminded_at) ON tenants TO app_dashboard;--> statement-breakpoint
GRANT SELECT (delete_after) ON tenants TO app_identity, app_operator;--> statement-breakpoint
GRANT SELECT (deletion_requested_at, delete_after) ON tenants TO app_export;--> statement-breakpoint

-- The send gate (§4, D7): visitor_tenant_state() gains `deleting`. Same body as 0063
-- otherwise; same grants.
GRANT SELECT (delete_after) ON tenants TO kaki_tenant_state;--> statement-breakpoint
DROP FUNCTION visitor_tenant_state();--> statement-breakpoint
CREATE FUNCTION visitor_tenant_state()
  RETURNS TABLE (
    ai_paused boolean, business_name text, gst_registered boolean,
    route_complexity_threshold real, route_min_confidence real, cost_governor_step smallint,
    hours jsonb, open_on_public_holidays boolean,
    bot_name text, tone text, emoji boolean,
    greeting_en text, greeting_zh text, disclosure_note_en text, disclosure_note_zh text,
    after_hours_en text, after_hours_zh text, fallback_en text, fallback_zh text,
    holidays jsonb, suspended boolean, deleting boolean
  )
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT t.ai_paused, t.name, coalesce(bp.gst_registered, false),
           t.route_complexity_threshold, t.route_min_confidence, t.cost_governor_step,
           bp.hours, coalesce(bp.open_on_public_holidays, false),
           a.bot_name, coalesce(a.tone, 'friendly'), coalesce(a.emoji, false),
           a.greeting_en, a.greeting_zh, a.disclosure_note_en, a.disclosure_note_zh,
           a.after_hours_en, a.after_hours_zh, a.fallback_en, a.fallback_zh,
           -- Only the days openStatus can look at (its horizon is 14 days either side).
           coalesce(
             (SELECT jsonb_object_agg(to_char(h.day, 'YYYY-MM-DD'), h.kind ORDER BY h.day)
                FROM holidays h
               WHERE h.tenant_id = t.id
                 AND h.day BETWEEN (now() AT TIME ZONE 'Asia/Singapore')::date - 15
                               AND (now() AT TIME ZONE 'Asia/Singapore')::date + 15),
             '{}'::jsonb),
           t.status = 'suspended',
           t.delete_after IS NOT NULL
    FROM tenants t
      LEFT JOIN business_profiles bp ON bp.tenant_id = t.id
      LEFT JOIN assistant_settings a ON a.tenant_id = t.id
    WHERE t.id = app_current_tenant()
  $$;--> statement-breakpoint
ALTER FUNCTION visitor_tenant_state() OWNER TO kaki_tenant_state;--> statement-breakpoint
REVOKE ALL ON FUNCTION visitor_tenant_state() FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION visitor_tenant_state() TO app_agent_visitor, app_dashboard;--> statement-breakpoint

-- Inbound routing (§4, D7): a deleting tenant has no route, so the inbound message is
-- acknowledged and not stored. Same bodies as 0053/0054 otherwise; same grants.
GRANT SELECT (id, delete_after) ON tenants TO kaki_email_route, kaki_channel_hooks;--> statement-breakpoint
CREATE POLICY email_route_read ON tenants FOR SELECT TO kaki_email_route USING (true);--> statement-breakpoint
CREATE POLICY channel_hooks_read ON tenants FOR SELECT TO kaki_channel_hooks USING (true);--> statement-breakpoint
CREATE OR REPLACE FUNCTION email_route(p_local text)
  RETURNS TABLE (tenant_id uuid, connection_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT s.tenant_id, s.connection_id FROM email_settings s
    JOIN tenants t ON t.id = s.tenant_id AND t.delete_after IS NULL
    WHERE s.forwarding_local = lower(p_local)
  $$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION channel_hook_route(p_connection uuid, p_kind text)
  RETURNS TABLE (tenant_id uuid, secret_hash bytea)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT c.tenant_id, s.webhook_secret_hash FROM channel_connections c
    JOIN telegram_settings s ON s.tenant_id = c.tenant_id AND s.connection_id = c.id
    JOIN tenants t ON t.id = c.tenant_id AND t.delete_after IS NULL
    WHERE c.id = p_connection AND c.kind = p_kind AND p_kind = 'telegram'
  $$;--> statement-breakpoint

-- The widget (§4, AC-5, D7; found in verification): resolve_widget_key reports 'deleting' for
-- an active tenant with a schedule, so the config, logo and hosted privacy page refuse it as
-- they refuse a suspended one. Same body as 0001 otherwise; CREATE OR REPLACE keeps the owner
-- and grants.
GRANT SELECT (delete_after) ON tenants TO kaki_widget_resolver;--> statement-breakpoint
CREATE OR REPLACE FUNCTION resolve_widget_key(p_key text)
  RETURNS TABLE (tenant_id uuid, allowed_origins text[], status text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT t.id, t.allowed_origins,
           CASE WHEN t.status = 'active' AND t.delete_after IS NOT NULL THEN 'deleting' ELSE t.status END
      FROM tenants t WHERE t.widget_key = p_key
  $$;--> statement-breakpoint

-- The operator console (§3 Operator, D12): state 'deleting' while scheduled (suspension and
-- deletion never overlap, D18), the dates on the detail, and the filter. Re-created with the
-- same owner and grants; status keeps its column name.
GRANT SELECT (deletion_requested_at, delete_after) ON tenants TO kaki_ops_read;--> statement-breakpoint
DROP FUNCTION ops_tenants(text, text, text, text, boolean, text, integer);--> statement-breakpoint
CREATE FUNCTION ops_tenants(p_q text, p_plan text, p_state text, p_health text,
                            p_over_fair_use boolean, p_sort text, p_page integer)
  RETURNS TABLE (id uuid, name text, slug text, status text, plan text, plan_assigned_at timestamptz,
                 created_at timestamptz, conversations_this_month bigint, fair_use integer,
                 spend_usd_7d numeric, channels_live integer, channels_offline integer,
                 channels_degraded integer, last_active_at timestamptz, total bigint)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    WITH bounds AS (
      SELECT (date_trunc('month', now() AT TIME ZONE 'Asia/Singapore') AT TIME ZONE 'Asia/Singapore') AS month_start
    ), base AS (
      SELECT t.id, t.name, t.slug,
             CASE WHEN t.status = 'active' AND t.delete_after IS NOT NULL THEN 'deleting' ELSE t.status END AS status,
             t.plan, t.plan_assigned_at, t.created_at,
             (SELECT count(*) FROM conversations c, bounds b
               WHERE c.tenant_id = t.id AND c.created_at >= b.month_start) AS conversations_this_month,
             ops_fair_use(t.plan) AS fair_use,
             (SELECT coalesce(sum(u.cost_usd), 0) FROM usage_events u
               WHERE u.tenant_id = t.id AND u.created_at >= now() - interval '7 days') AS spend_usd_7d,
             ch.live, ch.offline, ch.degraded,
             (SELECT max(c.last_message_at) FROM conversations c WHERE c.tenant_id = t.id) AS last_active_at
        FROM tenants t
        CROSS JOIN LATERAL (
          SELECT count(*) FILTER (WHERE cc.state = 'live')::int AS live,
                 count(*) FILTER (WHERE cc.state = 'offline')::int AS offline,
                 count(*) FILTER (WHERE cc.health NOT IN ('ok', 'unknown'))::int AS degraded
            FROM channel_connections cc WHERE cc.tenant_id = t.id
        ) ch
       WHERE (p_q IS NULL OR p_q = '' OR position(lower(p_q) IN lower(t.name)) > 0
                                      OR position(lower(p_q) IN lower(t.slug)) > 0)
         AND (p_plan IS NULL
              OR (p_plan = 'trial' AND t.plan_assigned_at IS NULL)
              OR (t.plan_assigned_at IS NOT NULL AND t.plan = p_plan))
    ), filtered AS (
      SELECT r.* FROM base r
       WHERE (p_state IS NULL OR r.status = p_state)
         AND (p_health IS NULL OR (p_health = 'degraded' AND r.degraded > 0))
         AND (NOT coalesce(p_over_fair_use, false) OR r.conversations_this_month > r.fair_use)
    )
    SELECT f.id, f.name, f.slug, f.status, f.plan, f.plan_assigned_at, f.created_at,
           f.conversations_this_month, f.fair_use, f.spend_usd_7d, f.live, f.offline, f.degraded,
           f.last_active_at, count(*) OVER () AS total
      FROM filtered f
     ORDER BY CASE WHEN p_sort = 'created' THEN f.created_at END DESC NULLS LAST,
              CASE WHEN p_sort = 'conversations' THEN f.conversations_this_month END DESC NULLS LAST,
              CASE WHEN p_sort = 'spend' THEN f.spend_usd_7d END DESC NULLS LAST,
              lower(f.name), f.id
     LIMIT 50 OFFSET (greatest(coalesce(p_page, 1), 1) - 1) * 50
  $$;--> statement-breakpoint
ALTER FUNCTION ops_tenants(text, text, text, text, boolean, text, integer) OWNER TO kaki_ops_read;--> statement-breakpoint
REVOKE ALL ON FUNCTION ops_tenants(text, text, text, text, boolean, text, integer) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION ops_tenants(text, text, text, text, boolean, text, integer) TO app_operator;--> statement-breakpoint
DROP FUNCTION ops_tenant(uuid);--> statement-breakpoint
CREATE FUNCTION ops_tenant(p_tenant uuid)
  RETURNS TABLE (id uuid, name text, slug text, status text, plan text, plan_assigned_at timestamptz,
                 plan_assigned_by_id uuid, plan_assigned_by_name text, created_at timestamptz,
                 mfa_required boolean, ai_paused boolean, suspended_at timestamptz,
                 suspended_by_id uuid, suspended_by_name text, suspend_reason text,
                 conversations_this_month bigint, conversations_last_month bigint, fair_use integer,
                 spend_usd_7d numeric, spend_usd_this_month numeric, spend_usd_30d numeric,
                 last_active_at timestamptz, members integer, owners jsonb, channel_list jsonb,
                 deletion_requested_at timestamptz, delete_after timestamptz)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    WITH bounds AS (
      SELECT (date_trunc('month', now() AT TIME ZONE 'Asia/Singapore') AT TIME ZONE 'Asia/Singapore') AS month_start,
             (date_trunc('month', (now() AT TIME ZONE 'Asia/Singapore') - interval '1 month') AT TIME ZONE 'Asia/Singapore') AS last_month_start
    )
    SELECT t.id, t.name, t.slug,
           CASE WHEN t.status = 'active' AND t.delete_after IS NOT NULL THEN 'deleting' ELSE t.status END,
           t.plan, t.plan_assigned_at,
           pa.id, pa.display_name, t.created_at, t.mfa_required, t.ai_paused, t.suspended_at,
           sb.id, sb.display_name, t.suspend_reason,
           (SELECT count(*) FROM conversations c WHERE c.tenant_id = t.id AND c.created_at >= b.month_start),
           (SELECT count(*) FROM conversations c WHERE c.tenant_id = t.id
               AND c.created_at >= b.last_month_start AND c.created_at < b.month_start),
           ops_fair_use(t.plan),
           (SELECT coalesce(sum(u.cost_usd), 0) FROM usage_events u
             WHERE u.tenant_id = t.id AND u.created_at >= now() - interval '7 days'),
           (SELECT coalesce(sum(u.cost_usd), 0) FROM usage_events u
             WHERE u.tenant_id = t.id AND u.created_at >= b.month_start),
           (SELECT coalesce(sum(u.cost_usd), 0) FROM usage_events u
             WHERE u.tenant_id = t.id AND u.created_at >= now() - interval '30 days'),
           (SELECT max(c.last_message_at) FROM conversations c WHERE c.tenant_id = t.id),
           (SELECT count(*)::int FROM memberships m WHERE m.tenant_id = t.id AND m.status = 'active'),
           coalesce((SELECT jsonb_agg(jsonb_build_object('name', u.display_name, 'email', u.email)
                                      ORDER BY u.email)
                       FROM memberships m JOIN users u ON u.id = m.user_id
                      WHERE m.tenant_id = t.id AND m.role = 'owner' AND m.status = 'active'), '[]'::jsonb),
           coalesce((SELECT jsonb_agg(jsonb_build_object('kind', cc.kind, 'state', cc.state,
                                        'health', cc.health, 'healthReason', cc.health_reason,
                                        'degradedSince', cc.degraded_since) ORDER BY cc.kind)
                       FROM channel_connections cc WHERE cc.tenant_id = t.id), '[]'::jsonb),
           t.deletion_requested_at, t.delete_after
      FROM tenants t
      CROSS JOIN bounds b
      LEFT JOIN operators pa ON pa.id = t.plan_assigned_by
      LEFT JOIN operators sb ON sb.id = t.suspended_by
     WHERE t.id = p_tenant
  $$;--> statement-breakpoint
ALTER FUNCTION ops_tenant(uuid) OWNER TO kaki_ops_read;--> statement-breakpoint
REVOKE ALL ON FUNCTION ops_tenant(uuid) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION ops_tenant(uuid) TO app_operator;--> statement-breakpoint

-- The deletion timer (§4, D11): across tenants, claims due tenants (restore is impossible
-- from then on) and queues one tenant_purge job each; and marks the 7-day reminders, whose
-- notification the caller writes under withTenant. At most 5 claims a call.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'kaki_tenant_timer') THEN
    CREATE ROLE kaki_tenant_timer NOLOGIN;
  END IF;
END $$;--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO kaki_tenant_timer;--> statement-breakpoint
GRANT SELECT (id, delete_after, deletion_reminded_at, purge_started_at),
  UPDATE (deletion_reminded_at, purge_started_at) ON tenants TO kaki_tenant_timer;--> statement-breakpoint
CREATE POLICY tenant_timer_read ON tenants FOR SELECT TO kaki_tenant_timer USING (true);--> statement-breakpoint
CREATE POLICY tenant_timer_update ON tenants FOR UPDATE TO kaki_tenant_timer USING (true) WITH CHECK (true);--> statement-breakpoint
GRANT SELECT (tenant_id, user_id, role, status) ON memberships TO kaki_tenant_timer;--> statement-breakpoint
CREATE POLICY tenant_timer_read ON memberships FOR SELECT TO kaki_tenant_timer USING (true);--> statement-breakpoint
GRANT INSERT ON outbox TO kaki_tenant_timer;--> statement-breakpoint
CREATE POLICY tenant_timer_insert ON outbox FOR INSERT TO kaki_tenant_timer WITH CHECK (true);--> statement-breakpoint
CREATE FUNCTION tenant_deletion_due()
  RETURNS TABLE (tenant_id uuid, action text, owner_id uuid, delete_after timestamptz)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
  BEGIN
    RETURN QUERY
    WITH due AS (
      SELECT t.id FROM tenants t
       WHERE t.delete_after IS NOT NULL AND t.delete_after <= now() AND t.purge_started_at IS NULL
       ORDER BY t.delete_after
       LIMIT 5
       FOR UPDATE SKIP LOCKED
    ), claimed AS (
      UPDATE tenants t SET purge_started_at = now()
        FROM due d WHERE t.id = d.id
        RETURNING t.id, t.delete_after
    ), queued AS (
      INSERT INTO outbox (tenant_id, topic, group_key, payload)
      SELECT c.id, 'ingest', 'purge:' || c.id::text,
             jsonb_build_object('kind', 'tenant_purge', 'tenantId', c.id)
        FROM claimed c
    )
    SELECT c.id, 'claimed'::text, NULL::uuid, c.delete_after FROM claimed c;

    RETURN QUERY
    WITH remind AS (
      UPDATE tenants t SET deletion_reminded_at = now()
       WHERE t.delete_after IS NOT NULL AND t.purge_started_at IS NULL
         AND t.deletion_reminded_at IS NULL
         AND t.delete_after > now() AND t.delete_after <= now() + interval '7 days'
       RETURNING t.id, t.delete_after
    )
    SELECT r.id, 'remind'::text,
           (SELECT m.user_id FROM memberships m
             WHERE m.tenant_id = r.id AND m.role = 'owner' AND m.status = 'active'),
           r.delete_after
      FROM remind r;
  END $$;--> statement-breakpoint
ALTER FUNCTION tenant_deletion_due() OWNER TO kaki_tenant_timer;--> statement-breakpoint
REVOKE ALL ON FUNCTION tenant_deletion_due() FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION tenant_deletion_due() TO app_outbox;--> statement-breakpoint

-- The purge (§4, D11, D13, D16): NOLOGIN kaki_tenant_purge reads the claimed tenant's chain
-- for the archive (tenant_purge_chain) and then deletes every row of the tenant in one
-- transaction (tenant_purge), children before parents and tenants last, under the tenant's
-- own context so tenant_isolation keeps each DELETE to that tenant. Both refuse (KT000)
-- unless the tenant was claimed (purge_started_at set). tenant_purge refuses (KT001) if the
-- chain head moved since the archive, so the job archives again; tenant_purge_chain answers
-- KT002 once the tenant is purged, and tenant_purge then returns the recorded counts.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'kaki_tenant_purge') THEN
    CREATE ROLE kaki_tenant_purge NOLOGIN;
  END IF;
END $$;--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO kaki_tenant_purge;--> statement-breakpoint
-- Read the claim and the chain without a tenant context (the archive pages run before any
-- context is set); every DELETE runs under tenant_isolation.
CREATE POLICY tenant_purge_read ON tenants FOR SELECT TO kaki_tenant_purge USING (true);--> statement-breakpoint
CREATE POLICY tenant_purge_read ON audit_entries FOR SELECT TO kaki_tenant_purge USING (true);--> statement-breakpoint
CREATE POLICY tenant_purge_read ON audit_heads FOR SELECT TO kaki_tenant_purge USING (true);--> statement-breakpoint
-- SELECT and DELETE on every table with a tenant_id column, and on tenants. A table added
-- later needs the same grant and an entry in tenant_purge()'s list; the catalogue test
-- (governance tenant-purge.int.test.ts, D14) fails until it has both.
DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public' AND c.relkind = 'r'
       AND (c.relname = 'tenants' OR EXISTS (
             SELECT 1 FROM information_schema.columns col
              WHERE col.table_schema = 'public' AND col.table_name = c.relname
                AND col.column_name = 'tenant_id'))
  LOOP
    EXECUTE format('GRANT SELECT, DELETE ON %I TO kaki_tenant_purge', r.relname);
  END LOOP;
END $$;--> statement-breakpoint
-- Row locks (FOR UPDATE) on the claimed tenant and its chain head need an UPDATE grant.
GRANT UPDATE (purge_started_at) ON tenants TO kaki_tenant_purge;--> statement-breakpoint
GRANT UPDATE (updated_at) ON audit_heads TO kaki_tenant_purge;--> statement-breakpoint
-- Members' sessions keep the user (D15) but lose the deleted workspace.
GRANT SELECT (active_tenant_id), UPDATE (active_tenant_id) ON sessions TO kaki_tenant_purge;--> statement-breakpoint
CREATE POLICY tenant_purge_sessions ON sessions FOR ALL TO kaki_tenant_purge USING (true) WITH CHECK (true);--> statement-breakpoint
-- The PII-free deletion record (D16): written here, read by operators later (§8).
GRANT SELECT, INSERT ON tenant_deletions TO kaki_tenant_purge;--> statement-breakpoint
GRANT SELECT ON tenant_deletions TO kaki_ops_read;--> statement-breakpoint

CREATE FUNCTION tenant_purge_chain(p_tenant uuid, p_after_seq bigint, p_limit integer)
  RETURNS TABLE (seq bigint, ts timestamptz, actor_type text, actor_ref text, event_type text,
                 subject_refs text[], payload jsonb, pii_ref uuid, pii_commitment text,
                 prev_hash text, hash text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
  BEGIN
    IF EXISTS (SELECT 1 FROM tenant_deletions d WHERE d.deleted_tenant_id = p_tenant) THEN
      RAISE EXCEPTION 'tenant_purge: already purged' USING ERRCODE = 'KT002';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM tenants t WHERE t.id = p_tenant AND t.purge_started_at IS NOT NULL) THEN
      RAISE EXCEPTION 'tenant_purge: tenant not claimed' USING ERRCODE = 'KT000';
    END IF;
    RETURN QUERY
      SELECT a.seq, a.ts, a.actor_type, a.actor_ref, a.event_type, a.subject_refs, a.payload,
             a.pii_ref, a.pii_commitment, a.prev_hash, a.hash
        FROM audit_entries a
       WHERE a.tenant_id = p_tenant AND a.seq > p_after_seq
       ORDER BY a.seq
       LIMIT least(greatest(p_limit, 1), 5000);
  END $$;--> statement-breakpoint
ALTER FUNCTION tenant_purge_chain(uuid, bigint, integer) OWNER TO kaki_tenant_purge;--> statement-breakpoint
REVOKE ALL ON FUNCTION tenant_purge_chain(uuid, bigint, integer) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION tenant_purge_chain(uuid, bigint, integer) TO app_ingest;--> statement-breakpoint

CREATE FUNCTION tenant_purge(p_tenant uuid, p_expect_seq bigint, p_expect_hash text,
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
      'ownership_transfers', 'privacy_settings', 'retention_settings', 'support_sessions',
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

-- The audit log stays append-only (ADR-014 decision 4) with one exception (AC-9): DELETE by
-- kaki_tenant_purge (inside tenant_purge) of a tenant the timer has claimed. UPDATE and
-- TRUNCATE are refused for everyone, as before. Same triggers.
CREATE OR REPLACE FUNCTION audit_entries_immutable() RETURNS trigger
  LANGUAGE plpgsql
  AS $$ BEGIN
    IF TG_OP = 'DELETE' AND current_user = 'kaki_tenant_purge' THEN
      IF EXISTS (SELECT 1 FROM tenants t WHERE t.id = OLD.tenant_id AND t.purge_started_at IS NOT NULL) THEN
        RETURN OLD;
      END IF;
    END IF;
    RAISE EXCEPTION 'audit: entries are append-only (%)', TG_OP USING ERRCODE = '42501';
  END $$;
--> statement-breakpoint

-- authenticate() (identity zone) reports a deleting tenant (§4, AC-6): user_workspaces()
-- reads 'deleting' for an active tenant with a schedule. Same columns and grants as 0040.
GRANT SELECT (delete_after) ON tenants TO kaki_workspaces;--> statement-breakpoint
CREATE OR REPLACE FUNCTION user_workspaces(p_user uuid)
  RETURNS TABLE (tenant_id uuid, name text, status text, role text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT t.id, t.name,
           CASE WHEN t.status = 'active' AND t.delete_after IS NOT NULL THEN 'deleting' ELSE t.status END,
           m.role
    FROM memberships m JOIN tenants t ON t.id = m.tenant_id
    WHERE m.user_id = p_user AND m.status = 'active'
    ORDER BY t.name, t.id
  $$;
