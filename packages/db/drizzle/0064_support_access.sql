CREATE TABLE "support_grants" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"areas" text[] NOT NULL,
	"hours" integer NOT NULL,
	"note" text,
	"granted_by" uuid,
	"granted_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"revoked_by" uuid,
	"operator_id" uuid,
	"operator_name" text,
	CONSTRAINT "support_grants_areas_ck" CHECK (cardinality("support_grants"."areas") between 1 and 2 and "support_grants"."areas" <@ array['conversations', 'knowledge']::text[]),
	CONSTRAINT "support_grants_hours_ck" CHECK ("support_grants"."hours" in (1, 4, 24)),
	CONSTRAINT "support_grants_note_ck" CHECK ("support_grants"."note" is null or length("support_grants"."note") <= 500),
	CONSTRAINT "support_grants_expiry_ck" CHECK ("support_grants"."expires_at" > "support_grants"."granted_at"),
	CONSTRAINT "support_grants_revoked_ck" CHECK ("support_grants"."revoked_by" is null or "support_grants"."revoked_at" is not null)
);
--> statement-breakpoint
CREATE TABLE "support_sessions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"grant_id" uuid NOT NULL,
	"operator_id" uuid NOT NULL,
	"operator_name" text NOT NULL,
	"operator_session_id" uuid NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ended_at" timestamp with time zone,
	"end_reason" text,
	CONSTRAINT "support_sessions_end_ck" CHECK (("support_sessions"."ended_at" is null) = ("support_sessions"."end_reason" is null) and ("support_sessions"."end_reason" is null or "support_sessions"."end_reason" in ('operator', 'signed_out', 'expired', 'revoked', 'idle')))
);
--> statement-breakpoint
ALTER TABLE "operator_audit" DROP CONSTRAINT "operator_audit_action_ck";--> statement-breakpoint
ALTER TABLE "support_grants" ADD CONSTRAINT "support_grants_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_grants" ADD CONSTRAINT "support_grants_granted_by_users_id_fk" FOREIGN KEY ("granted_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_grants" ADD CONSTRAINT "support_grants_revoked_by_users_id_fk" FOREIGN KEY ("revoked_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_grants" ADD CONSTRAINT "support_grants_operator_id_operators_id_fk" FOREIGN KEY ("operator_id") REFERENCES "public"."operators"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_sessions" ADD CONSTRAINT "support_sessions_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_sessions" ADD CONSTRAINT "support_sessions_grant_id_support_grants_id_fk" FOREIGN KEY ("grant_id") REFERENCES "public"."support_grants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_sessions" ADD CONSTRAINT "support_sessions_operator_id_operators_id_fk" FOREIGN KEY ("operator_id") REFERENCES "public"."operators"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_sessions" ADD CONSTRAINT "support_sessions_operator_session_id_operator_sessions_id_fk" FOREIGN KEY ("operator_session_id") REFERENCES "public"."operator_sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "support_grants_tenant_granted_idx" ON "support_grants" USING btree ("tenant_id","granted_at" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "support_sessions_open_uq" ON "support_sessions" USING btree ("grant_id","operator_id") WHERE ended_at is null;--> statement-breakpoint
CREATE INDEX "support_sessions_grant_idx" ON "support_sessions" USING btree ("tenant_id","grant_id");--> statement-breakpoint
CREATE INDEX "support_sessions_operator_open_idx" ON "support_sessions" USING btree ("operator_id") WHERE ended_at is null;--> statement-breakpoint
ALTER TABLE "operator_audit" ADD CONSTRAINT "operator_audit_action_ck" CHECK ("operator_audit"."action" in ('operator.signed_in', 'operator.code_failed', 'operator.locked', 'operator.enrolled', 'operator.recovery_code_used', 'operator.recovery_codes_regenerated', 'operator.step_up', 'operator.signed_out', 'operator.signed_out_everywhere', 'operator.added', 'operator.disabled', 'operator.two_step_reset', 'tenant.viewed', 'tenant.plan_changed', 'tenant.suspended', 'tenant.unsuspended', 'support.session_started', 'support.session_ended', 'support.viewed'));--> statement-breakpoint
-- FEAT-063 §4, hand-written: tenant isolation, the dashboard and operator grants, the
-- support check behind the restrictive read policies, and the operator console's state read.

ALTER TABLE support_grants ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE support_grants FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation ON support_grants USING (tenant_id = app_current_tenant()) WITH CHECK (tenant_id = app_current_tenant());--> statement-breakpoint
ALTER TABLE support_sessions ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE support_sessions FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation ON support_sessions USING (tenant_id = app_current_tenant()) WITH CHECK (tenant_id = app_current_tenant());--> statement-breakpoint

-- Dashboard zone (§4, D1, D13): the Owner grants and revokes; members read both tables (the
-- banner, the Support access page). Sessions are ended by the operator zone only.
GRANT SELECT ON support_grants, support_sessions TO app_dashboard;--> statement-breakpoint
GRANT INSERT (tenant_id, areas, hours, note, granted_by, expires_at) ON support_grants TO app_dashboard;--> statement-breakpoint
GRANT UPDATE (revoked_at, revoked_by) ON support_grants TO app_dashboard;--> statement-breakpoint

-- Operator zone (§4, D2, D4): binds the grant, opens, refreshes and ends its sessions.
GRANT SELECT ON support_grants TO app_operator;--> statement-breakpoint
GRANT UPDATE (operator_id, operator_name) ON support_grants TO app_operator;--> statement-breakpoint
GRANT SELECT ON support_sessions TO app_operator;--> statement-breakpoint
GRANT INSERT (tenant_id, grant_id, operator_id, operator_name, operator_session_id) ON support_sessions TO app_operator;--> statement-breakpoint
GRANT UPDATE (last_seen_at, ended_at, end_reason) ON support_sessions TO app_operator;--> statement-breakpoint

-- The support check (D3): owned by NOLOGIN kaki_support_check, which reads only the session,
-- its grant and its operator session. True iff the session named by app.support_session_id
-- belongs to app.operator_id and this tenant, is open and not idle (30 min), its operator
-- session is live and its grant is live, bound to that operator and covers the area. Both
-- settings are set only by withSupport (@kaki/db) from the verified operator session and the
-- server-side session row; anything missing or malformed is false.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'kaki_support_check') THEN
    CREATE ROLE kaki_support_check NOLOGIN;
  END IF;
END $$;--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO kaki_support_check;--> statement-breakpoint
GRANT SELECT (id, tenant_id, areas, expires_at, revoked_at, operator_id) ON support_grants TO kaki_support_check;--> statement-breakpoint
GRANT SELECT (id, tenant_id, grant_id, operator_id, operator_session_id, last_seen_at, ended_at) ON support_sessions TO kaki_support_check;--> statement-breakpoint
GRANT SELECT (id, operator_id, expires_at, revoked_at) ON operator_sessions TO kaki_support_check;--> statement-breakpoint
CREATE POLICY support_check_read ON support_grants FOR SELECT TO kaki_support_check USING (true);--> statement-breakpoint
CREATE POLICY support_check_read ON support_sessions FOR SELECT TO kaki_support_check USING (true);--> statement-breakpoint
CREATE FUNCTION support_access_open(p_tenant uuid, p_area text) RETURNS boolean
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
  DECLARE
    v_op text := current_setting('app.operator_id', true);
    v_sess text := current_setting('app.support_session_id', true);
    uuid_re constant text := '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$';
  BEGIN
    IF p_tenant IS NULL OR p_area IS NULL OR v_op IS NULL OR v_sess IS NULL
       OR v_op !~ uuid_re OR v_sess !~ uuid_re THEN
      RETURN false;
    END IF;
    RETURN EXISTS (
      SELECT 1
        FROM support_sessions s
        JOIN support_grants g ON g.id = s.grant_id AND g.tenant_id = s.tenant_id
        JOIN operator_sessions os ON os.id = s.operator_session_id
       WHERE s.id = v_sess::uuid
         AND s.tenant_id = p_tenant
         AND s.operator_id = v_op::uuid
         AND s.ended_at IS NULL
         AND s.last_seen_at > now() - interval '30 minutes'
         AND os.operator_id = v_op::uuid
         AND os.revoked_at IS NULL
         AND os.expires_at > now()
         AND g.revoked_at IS NULL
         AND g.expires_at > now()
         AND g.operator_id = v_op::uuid
         AND p_area = ANY (g.areas));
  END $$;--> statement-breakpoint
ALTER FUNCTION support_access_open(uuid, text) OWNER TO kaki_support_check;--> statement-breakpoint
REVOKE ALL ON FUNCTION support_access_open(uuid, text) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION support_access_open(uuid, text) TO app_operator;--> statement-breakpoint

-- Read-only content grants (§4, D3, D5), each behind a RESTRICTIVE policy for app_operator:
-- the PUBLIC permissive tenant_isolation policy alone would let any operator read a tenant
-- once app.tenant_id is set. The check runs once per statement (scalar subquery, an
-- InitPlan) on the current tenant; tenant_id = app_current_tenant() keeps it row-exact.
-- A table added to a support area needs both the grant and the policy, never the grant alone.
GRANT SELECT ON conversations, messages, email_threads, conversation_owners, escalations,
  message_deliveries, email_attachments, facts, kb_sources TO app_operator;--> statement-breakpoint
CREATE POLICY support_read ON conversations AS RESTRICTIVE FOR SELECT TO app_operator
  USING (tenant_id = app_current_tenant() AND (SELECT support_access_open(app_current_tenant(), 'conversations')));--> statement-breakpoint
CREATE POLICY support_read ON messages AS RESTRICTIVE FOR SELECT TO app_operator
  USING (tenant_id = app_current_tenant() AND (SELECT support_access_open(app_current_tenant(), 'conversations')));--> statement-breakpoint
CREATE POLICY support_read ON email_threads AS RESTRICTIVE FOR SELECT TO app_operator
  USING (tenant_id = app_current_tenant() AND (SELECT support_access_open(app_current_tenant(), 'conversations')));--> statement-breakpoint
CREATE POLICY support_read ON conversation_owners AS RESTRICTIVE FOR SELECT TO app_operator
  USING (tenant_id = app_current_tenant() AND (SELECT support_access_open(app_current_tenant(), 'conversations')));--> statement-breakpoint
CREATE POLICY support_read ON escalations AS RESTRICTIVE FOR SELECT TO app_operator
  USING (tenant_id = app_current_tenant() AND (SELECT support_access_open(app_current_tenant(), 'conversations')));--> statement-breakpoint
CREATE POLICY support_read ON message_deliveries AS RESTRICTIVE FOR SELECT TO app_operator
  USING (tenant_id = app_current_tenant() AND (SELECT support_access_open(app_current_tenant(), 'conversations')));--> statement-breakpoint
CREATE POLICY support_read ON email_attachments AS RESTRICTIVE FOR SELECT TO app_operator
  USING (tenant_id = app_current_tenant() AND (SELECT support_access_open(app_current_tenant(), 'conversations')));--> statement-breakpoint
CREATE POLICY support_read ON facts AS RESTRICTIVE FOR SELECT TO app_operator
  USING (tenant_id = app_current_tenant() AND (SELECT support_access_open(app_current_tenant(), 'knowledge')));--> statement-breakpoint
CREATE POLICY support_read ON kb_sources AS RESTRICTIVE FOR SELECT TO app_operator
  USING (tenant_id = app_current_tenant() AND (SELECT support_access_open(app_current_tenant(), 'knowledge')));--> statement-breakpoint

-- The operator console's view of a tenant's support access (§3 OpsTenantDetail.support): the
-- live grant with its granter's name and bound operator, and the calling operator's open,
-- non-idle session under it (p_operator comes from the verified operator session).
GRANT SELECT ON support_grants, support_sessions TO kaki_ops_read;--> statement-breakpoint
CREATE POLICY ops_read ON support_grants FOR SELECT TO kaki_ops_read USING (true);--> statement-breakpoint
CREATE POLICY ops_read ON support_sessions FOR SELECT TO kaki_ops_read USING (true);--> statement-breakpoint
CREATE FUNCTION ops_support_state(p_tenant uuid, p_operator uuid)
  RETURNS TABLE (grant_id uuid, areas text[], granted_at timestamptz, expires_at timestamptz,
                 granted_by_name text, operator_id uuid, operator_name text,
                 my_session_id uuid, my_session_started_at timestamptz)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT g.id, g.areas, g.granted_at, g.expires_at, u.display_name, g.operator_id, g.operator_name,
           s.id, s.started_at
      FROM support_grants g
      LEFT JOIN users u ON u.id = g.granted_by
      LEFT JOIN support_sessions s ON s.grant_id = g.id AND s.tenant_id = g.tenant_id
            AND s.operator_id = p_operator AND s.ended_at IS NULL
            AND s.last_seen_at > now() - interval '30 minutes'
     WHERE g.tenant_id = p_tenant AND g.revoked_at IS NULL AND g.expires_at > now()
     ORDER BY g.granted_at DESC
     LIMIT 1
  $$;--> statement-breakpoint
ALTER FUNCTION ops_support_state(uuid, uuid) OWNER TO kaki_ops_read;--> statement-breakpoint
REVOKE ALL ON FUNCTION ops_support_state(uuid, uuid) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION ops_support_state(uuid, uuid) TO app_operator;--> statement-breakpoint

-- Sign-out closes the operator's open support sessions in every tenant (§5.1): which tenants
-- and sessions, through kaki_ops_read; the close itself runs per tenant under withTenant.
CREATE FUNCTION ops_open_support_sessions(p_operator uuid)
  RETURNS TABLE (tenant_id uuid, session_id uuid, grant_id uuid, operator_session_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT s.tenant_id, s.id, s.grant_id, s.operator_session_id FROM support_sessions s
     WHERE s.operator_id = p_operator AND s.ended_at IS NULL
     ORDER BY s.tenant_id, s.id
  $$;--> statement-breakpoint
ALTER FUNCTION ops_open_support_sessions(uuid) OWNER TO kaki_ops_read;--> statement-breakpoint
REVOKE ALL ON FUNCTION ops_open_support_sessions(uuid) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION ops_open_support_sessions(uuid) TO app_operator;--> statement-breakpoint

-- The tenant data export (D9): both tables, without operator IDs.
GRANT SELECT (tenant_id, id, areas, hours, note, granted_by, granted_at, expires_at, revoked_at,
  revoked_by, operator_name) ON support_grants TO app_export;--> statement-breakpoint
GRANT SELECT (tenant_id, id, grant_id, operator_name, started_at, last_seen_at, ended_at,
  end_reason) ON support_sessions TO app_export;
