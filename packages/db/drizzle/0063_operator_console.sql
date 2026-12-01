CREATE TABLE "operator_audit" (
	"seq" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "operator_audit_seq_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"actor" text NOT NULL,
	"operator_id" uuid,
	"action" text NOT NULL,
	"target_tenant_id" uuid,
	"detail" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"ip" "inet",
	CONSTRAINT "operator_audit_actor_ck" CHECK ("operator_audit"."actor" in ('operator', 'cli')),
	CONSTRAINT "operator_audit_action_ck" CHECK ("operator_audit"."action" in ('operator.signed_in', 'operator.code_failed', 'operator.locked', 'operator.enrolled', 'operator.recovery_code_used', 'operator.recovery_codes_regenerated', 'operator.step_up', 'operator.signed_out', 'operator.signed_out_everywhere', 'operator.added', 'operator.disabled', 'operator.two_step_reset', 'tenant.viewed', 'tenant.plan_changed', 'tenant.suspended', 'tenant.unsuspended'))
);
--> statement-breakpoint
CREATE TABLE "operator_links" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"operator_id" uuid NOT NULL,
	"token_hash" "bytea" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"consumed_at" timestamp with time zone,
	CONSTRAINT "operator_links_token_hash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
CREATE TABLE "operator_recovery_codes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"operator_id" uuid NOT NULL,
	"code_hash" "bytea" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"used_at" timestamp with time zone,
	CONSTRAINT "operator_recovery_codes_code_hash_unique" UNIQUE("code_hash")
);
--> statement-breakpoint
CREATE TABLE "operator_sessions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"operator_id" uuid NOT NULL,
	"token_hash" "bytea" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"two_step_at" timestamp with time zone,
	"step_up_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"ip" "inet",
	"user_agent" text,
	CONSTRAINT "operator_sessions_token_hash_unique" UNIQUE("token_hash"),
	CONSTRAINT "operator_sessions_user_agent_ck" CHECK ("operator_sessions"."user_agent" is null or length("operator_sessions"."user_agent") <= 256)
);
--> statement-breakpoint
CREATE TABLE "operators" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"email" text NOT NULL,
	"display_name" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"totp_secret_ciphertext" "bytea",
	"totp_key_ref" text,
	"totp_confirmed_at" timestamp with time zone,
	"last_used_step" bigint,
	"failed_attempts" integer DEFAULT 0 NOT NULL,
	"locked_until" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_sign_in_at" timestamp with time zone,
	CONSTRAINT "operators_email_unique" UNIQUE("email"),
	CONSTRAINT "operators_status_ck" CHECK ("operators"."status" in ('active', 'disabled')),
	CONSTRAINT "operators_email_ck" CHECK ("operators"."email" = lower(btrim("operators"."email")) and length("operators"."email") between 3 and 254),
	CONSTRAINT "operators_name_ck" CHECK (length(btrim("operators"."display_name")) between 1 and 60),
	CONSTRAINT "operators_totp_ck" CHECK (("operators"."totp_secret_ciphertext" is null) = ("operators"."totp_key_ref" is null) and ("operators"."totp_confirmed_at" is null or "operators"."totp_secret_ciphertext" is not null))
);
--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN "plan" text DEFAULT 'growth' NOT NULL;--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN "plan_assigned_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN "plan_assigned_by" uuid;--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN "suspended_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN "suspended_by" uuid;--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN "suspend_reason" text;--> statement-breakpoint
ALTER TABLE "operator_audit" ADD CONSTRAINT "operator_audit_operator_id_operators_id_fk" FOREIGN KEY ("operator_id") REFERENCES "public"."operators"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "operator_links" ADD CONSTRAINT "operator_links_operator_id_operators_id_fk" FOREIGN KEY ("operator_id") REFERENCES "public"."operators"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "operator_recovery_codes" ADD CONSTRAINT "operator_recovery_codes_operator_id_operators_id_fk" FOREIGN KEY ("operator_id") REFERENCES "public"."operators"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "operator_sessions" ADD CONSTRAINT "operator_sessions_operator_id_operators_id_fk" FOREIGN KEY ("operator_id") REFERENCES "public"."operators"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "operator_audit_operator_idx" ON "operator_audit" USING btree ("operator_id","seq");--> statement-breakpoint
CREATE INDEX "operator_audit_tenant_idx" ON "operator_audit" USING btree ("target_tenant_id","seq");--> statement-breakpoint
CREATE INDEX "operator_audit_action_idx" ON "operator_audit" USING btree ("action","seq");--> statement-breakpoint
CREATE INDEX "operator_links_operator_idx" ON "operator_links" USING btree ("operator_id");--> statement-breakpoint
CREATE INDEX "operator_recovery_codes_unused_idx" ON "operator_recovery_codes" USING btree ("operator_id") WHERE "operator_recovery_codes"."used_at" is null;--> statement-breakpoint
CREATE INDEX "operator_sessions_live_idx" ON "operator_sessions" USING btree ("operator_id") WHERE "operator_sessions"."revoked_at" is null;--> statement-breakpoint
ALTER TABLE "tenants" ADD CONSTRAINT "tenants_plan_assigned_by_operators_id_fk" FOREIGN KEY ("plan_assigned_by") REFERENCES "public"."operators"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tenants" ADD CONSTRAINT "tenants_suspended_by_operators_id_fk" FOREIGN KEY ("suspended_by") REFERENCES "public"."operators"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "conversations_tenant_created_idx" ON "conversations" USING btree ("tenant_id","created_at");--> statement-breakpoint
-- FEAT-070 §4: a tenant suspended before this migration keeps its status with a reason.
UPDATE tenants SET suspended_at = now(), suspend_reason = 'other' WHERE status = 'suspended';--> statement-breakpoint
ALTER TABLE "tenants" ADD CONSTRAINT "tenants_plan_ck" CHECK ("tenants"."plan" in ('starter', 'growth', 'pro'));--> statement-breakpoint
ALTER TABLE "tenants" ADD CONSTRAINT "tenants_suspend_reason_ck" CHECK ("tenants"."suspend_reason" is null or "tenants"."suspend_reason" in ('aup_breach', 'security', 'abuse_spend', 'owner_request', 'other'));--> statement-breakpoint
ALTER TABLE "tenants" ADD CONSTRAINT "tenants_suspension_ck" CHECK (("tenants"."status" = 'suspended' and "tenants"."suspended_at" is not null and "tenants"."suspend_reason" is not null) or ("tenants"."status" = 'active' and "tenants"."suspended_at" is null and "tenants"."suspend_reason" is null and "tenants"."suspended_by" is null));--> statement-breakpoint
-- FEAT-070 §4, hand-written: the operator zone, the append-only operator audit, the
-- cross-tenant read functions and the send gate's suspension flag.

-- operator_audit is append-only (D9): no UPDATE or DELETE grant, and this trigger refuses
-- both even to the table owner.
CREATE FUNCTION operator_audit_append_only() RETURNS trigger
  LANGUAGE plpgsql AS $$
  BEGIN
    RAISE EXCEPTION 'operator_audit is append-only' USING ERRCODE = 'insufficient_privilege';
  END $$;--> statement-breakpoint
CREATE TRIGGER operator_audit_append_only BEFORE UPDATE OR DELETE ON operator_audit
  FOR EACH ROW EXECUTE FUNCTION operator_audit_append_only();--> statement-breakpoint
CREATE TRIGGER operator_audit_no_truncate BEFORE TRUNCATE ON operator_audit
  FOR EACH STATEMENT EXECUTE FUNCTION operator_audit_append_only();--> statement-breakpoint

-- The operator zone (D1, D6): app_operator (LOGIN, created by db:setup) owns nothing and has
-- no BYPASSRLS. It manages its own platform tables, appends to the operator audit, and on
-- tenants reads and writes only the plan and suspension columns, under tenant_isolation
-- (withTenant). No grant on any other tenant table.
GRANT USAGE ON SCHEMA public TO app_operator;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON operators TO app_operator;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON operator_links, operator_sessions, operator_recovery_codes TO app_operator;--> statement-breakpoint
GRANT SELECT, INSERT ON operator_audit TO app_operator;--> statement-breakpoint
GRANT SELECT (id, status, plan, plan_assigned_at) ON tenants TO app_operator;--> statement-breakpoint
GRANT UPDATE (plan, plan_assigned_at, plan_assigned_by, status, suspended_at, suspended_by, suspend_reason) ON tenants TO app_operator;--> statement-breakpoint
-- audit.append on the tenant's chain (as app_export in 0062).
GRANT INSERT ON audit_entries TO app_operator;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION audit_head_lock() TO app_operator;--> statement-breakpoint

-- The tenant data export writes the plan and suspension, not the operator IDs (FEAT-062's
-- EXPORT_STORES omits plan_assigned_by and suspended_by).
GRANT SELECT (plan, plan_assigned_at, suspended_at, suspend_reason) ON tenants TO app_export;--> statement-breakpoint

-- Cross-tenant reads (D6): two SECURITY DEFINER functions owned by NOLOGIN kaki_ops_read,
-- returning metadata, counts and sums only. Only app_operator may call them.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'kaki_ops_read') THEN
    CREATE ROLE kaki_ops_read NOLOGIN;
  END IF;
END $$;--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO kaki_ops_read;--> statement-breakpoint
GRANT SELECT (id, slug, name, status, plan, plan_assigned_at, plan_assigned_by, suspended_at, suspended_by,
  suspend_reason, ai_paused, mfa_required, created_at) ON tenants TO kaki_ops_read;--> statement-breakpoint
GRANT SELECT (tenant_id, created_at, last_message_at) ON conversations TO kaki_ops_read;--> statement-breakpoint
GRANT SELECT (tenant_id, created_at, cost_usd) ON usage_events TO kaki_ops_read;--> statement-breakpoint
GRANT SELECT (tenant_id, kind, state, health, health_reason, degraded_since) ON channel_connections TO kaki_ops_read;--> statement-breakpoint
GRANT SELECT (tenant_id, user_id, role, status) ON memberships TO kaki_ops_read;--> statement-breakpoint
GRANT SELECT (id, email, display_name) ON users TO kaki_ops_read;--> statement-breakpoint
GRANT SELECT (id, display_name) ON operators TO kaki_ops_read;--> statement-breakpoint
CREATE POLICY ops_read ON tenants FOR SELECT TO kaki_ops_read USING (true);--> statement-breakpoint
CREATE POLICY ops_read ON conversations FOR SELECT TO kaki_ops_read USING (true);--> statement-breakpoint
CREATE POLICY ops_read ON usage_events FOR SELECT TO kaki_ops_read USING (true);--> statement-breakpoint
CREATE POLICY ops_read ON channel_connections FOR SELECT TO kaki_ops_read USING (true);--> statement-breakpoint
CREATE POLICY ops_read ON memberships FOR SELECT TO kaki_ops_read USING (true);--> statement-breakpoint
CREATE POLICY ops_read ON users FOR SELECT TO kaki_ops_read USING (true);--> statement-breakpoint

-- Fair use per plan (SRS D6); PLAN_FAIR_USE in @kaki/tenancy mirrors these numbers (its test
-- reads this file).
CREATE FUNCTION ops_fair_use(plan text) RETURNS integer
  LANGUAGE sql IMMUTABLE
  SET search_path = public, pg_temp
  AS $$ SELECT CASE plan WHEN 'starter' THEN 1000 WHEN 'growth' THEN 3000 WHEN 'pro' THEN 10000 END $$;--> statement-breakpoint
ALTER FUNCTION ops_fair_use(text) OWNER TO kaki_ops_read;--> statement-breakpoint
REVOKE ALL ON FUNCTION ops_fair_use(text) FROM PUBLIC;--> statement-breakpoint

-- The tenant list (§3, D12): q matches name or slug (case-insensitive substring); plan is a
-- tier (assigned) or 'trial' (unassigned); state active | suspended; health 'degraded'
-- (any connection not ok/unknown); sort name | created | conversations | spend; 50 a page.
-- "This month" is the calendar month in Asia/Singapore.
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
      SELECT t.id, t.name, t.slug, t.status, t.plan, t.plan_assigned_at, t.created_at,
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
         AND (p_state IS NULL OR t.status = p_state)
    ), filtered AS (
      SELECT r.* FROM base r
       WHERE (p_health IS NULL OR (p_health = 'degraded' AND r.degraded > 0))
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

-- One tenant (§3): the row fields plus Owners (name and email, D6), member count, usage this
-- and last month, 30-day spend and the channel list. No content columns.
CREATE FUNCTION ops_tenant(p_tenant uuid)
  RETURNS TABLE (id uuid, name text, slug text, status text, plan text, plan_assigned_at timestamptz,
                 plan_assigned_by_id uuid, plan_assigned_by_name text, created_at timestamptz,
                 mfa_required boolean, ai_paused boolean, suspended_at timestamptz,
                 suspended_by_id uuid, suspended_by_name text, suspend_reason text,
                 conversations_this_month bigint, conversations_last_month bigint, fair_use integer,
                 spend_usd_7d numeric, spend_usd_this_month numeric, spend_usd_30d numeric,
                 last_active_at timestamptz, members integer, owners jsonb, channel_list jsonb)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    WITH bounds AS (
      SELECT (date_trunc('month', now() AT TIME ZONE 'Asia/Singapore') AT TIME ZONE 'Asia/Singapore') AS month_start,
             (date_trunc('month', (now() AT TIME ZONE 'Asia/Singapore') - interval '1 month') AT TIME ZONE 'Asia/Singapore') AS last_month_start
    )
    SELECT t.id, t.name, t.slug, t.status, t.plan, t.plan_assigned_at,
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
                       FROM channel_connections cc WHERE cc.tenant_id = t.id), '[]'::jsonb)
      FROM tenants t
      CROSS JOIN bounds b
      LEFT JOIN operators pa ON pa.id = t.plan_assigned_by
      LEFT JOIN operators sb ON sb.id = t.suspended_by
     WHERE t.id = p_tenant
  $$;--> statement-breakpoint
ALTER FUNCTION ops_tenant(uuid) OWNER TO kaki_ops_read;--> statement-breakpoint
REVOKE ALL ON FUNCTION ops_tenant(uuid) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION ops_tenant(uuid) TO app_operator;--> statement-breakpoint

-- Tenant names for the operator audit page (§3 OpsAuditEntry.tenant): id and name only, for
-- the given IDs. A deleted tenant simply has no row.
CREATE FUNCTION ops_tenant_names(p_ids uuid[])
  RETURNS TABLE (id uuid, name text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$ SELECT t.id, t.name FROM tenants t WHERE t.id = ANY(p_ids) $$;--> statement-breakpoint
ALTER FUNCTION ops_tenant_names(uuid[]) OWNER TO kaki_ops_read;--> statement-breakpoint
REVOKE ALL ON FUNCTION ops_tenant_names(uuid[]) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION ops_tenant_names(uuid[]) TO app_operator;--> statement-breakpoint

-- The send gate (D8): visitor_tenant_state() gains `suspended`, so aiAllowed closes for a
-- suspended tenant as for the kill switch. Same body as 0019 otherwise; same grants.
GRANT SELECT (status) ON tenants TO kaki_tenant_state;--> statement-breakpoint
DROP FUNCTION visitor_tenant_state();--> statement-breakpoint
CREATE FUNCTION visitor_tenant_state()
  RETURNS TABLE (
    ai_paused boolean, business_name text, gst_registered boolean,
    route_complexity_threshold real, route_min_confidence real, cost_governor_step smallint,
    hours jsonb, open_on_public_holidays boolean,
    bot_name text, tone text, emoji boolean,
    greeting_en text, greeting_zh text, disclosure_note_en text, disclosure_note_zh text,
    after_hours_en text, after_hours_zh text, fallback_en text, fallback_zh text,
    holidays jsonb, suspended boolean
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
           t.status = 'suspended'
    FROM tenants t
      LEFT JOIN business_profiles bp ON bp.tenant_id = t.id
      LEFT JOIN assistant_settings a ON a.tenant_id = t.id
    WHERE t.id = app_current_tenant()
  $$;--> statement-breakpoint
ALTER FUNCTION visitor_tenant_state() OWNER TO kaki_tenant_state;--> statement-breakpoint
REVOKE ALL ON FUNCTION visitor_tenant_state() FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION visitor_tenant_state() TO app_agent_visitor, app_dashboard;
