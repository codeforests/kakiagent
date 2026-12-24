CREATE TABLE "operator_alerts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" text NOT NULL,
	"target_tenant_id" uuid NOT NULL,
	"dedupe_key" text NOT NULL,
	"detail" jsonb NOT NULL,
	"raised_at" timestamp with time zone DEFAULT now() NOT NULL,
	"emailed_at" timestamp with time zone,
	"acknowledged_at" timestamp with time zone,
	"acknowledged_by" uuid,
	CONSTRAINT "operator_alerts_dedupe_key_unique" UNIQUE("dedupe_key"),
	CONSTRAINT "operator_alerts_kind_ck" CHECK ("operator_alerts"."kind" in ('spend_spike', 'conversation_limit', 'message_limit', 'automation_suspect')),
	CONSTRAINT "operator_alerts_ack_ck" CHECK (("operator_alerts"."acknowledged_at" is null) = ("operator_alerts"."acknowledged_by" is null))
);
--> statement-breakpoint
ALTER TABLE "messages" DROP CONSTRAINT "messages_notice_ck";--> statement-breakpoint
ALTER TABLE "operator_audit" DROP CONSTRAINT "operator_audit_action_ck";--> statement-breakpoint
ALTER TABLE "operator_alerts" ADD CONSTRAINT "operator_alerts_acknowledged_by_operators_id_fk" FOREIGN KEY ("acknowledged_by") REFERENCES "public"."operators"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "operator_alerts_open_idx" ON "operator_alerts" USING btree ("acknowledged_at" NULLS FIRST,"raised_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "operator_alerts_tenant_idx" ON "operator_alerts" USING btree ("target_tenant_id","raised_at" DESC NULLS LAST);--> statement-breakpoint
ALTER TABLE "messages" ADD CONSTRAINT "messages_notice_ck" CHECK (("messages"."notice" is null) = ("messages"."notice_kind" is null) and ("messages"."notice_kind" is null or "messages"."notice_kind" in ('after_hours', 'chat_ended', 'staff_joined', 'staff_left', 'escalated', 'lead_captured', 'approval_waiting', 'approval_rejected', 'approval_expired', 'consent_withdrawn', 'text_only', 'handoff_recap', 'handoff_moved', 'rate_limited')));--> statement-breakpoint
ALTER TABLE "operator_audit" ADD CONSTRAINT "operator_audit_action_ck" CHECK ("operator_audit"."action" in ('operator.signed_in', 'operator.code_failed', 'operator.locked', 'operator.enrolled', 'operator.recovery_code_used', 'operator.recovery_codes_regenerated', 'operator.step_up', 'operator.signed_out', 'operator.signed_out_everywhere', 'operator.added', 'operator.disabled', 'operator.two_step_reset', 'tenant.viewed', 'tenant.plan_changed', 'tenant.suspended', 'tenant.unsuspended', 'support.session_started', 'support.session_ended', 'support.viewed', 'alert.acknowledged'));--> statement-breakpoint

-- FEAT-071 §4. operator_alerts is a platform table (like operator_audit): no RLS, no tenant
-- zone grant. app_operator reads it and sets the acknowledgement; every write else goes through
-- the SECURITY DEFINER functions below, owned by NOLOGIN kaki_ops_alerts.
GRANT SELECT ON operator_alerts TO app_operator;--> statement-breakpoint
GRANT UPDATE (acknowledged_at, acknowledged_by) ON operator_alerts TO app_operator;--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'kaki_ops_alerts') THEN
    CREATE ROLE kaki_ops_alerts NOLOGIN;
  END IF;
END $$;--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO kaki_ops_alerts;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON operator_alerts TO kaki_ops_alerts;--> statement-breakpoint
GRANT SELECT (id, name, created_at, delete_after) ON tenants TO kaki_ops_alerts;--> statement-breakpoint
CREATE POLICY ops_alerts_read ON tenants FOR SELECT TO kaki_ops_alerts USING (true);--> statement-breakpoint
GRANT SELECT (tenant_id, created_at, cost_usd) ON usage_events TO kaki_ops_alerts;--> statement-breakpoint
CREATE POLICY ops_alerts_read ON usage_events FOR SELECT TO kaki_ops_alerts USING (true);--> statement-breakpoint
GRANT SELECT (email, status) ON operators TO kaki_ops_alerts;--> statement-breakpoint

-- Abuse flags from the api's widget routes (visitor zone) and workers (outbox zone), §5.1, D5.
-- Only the three abuse kinds (spend spikes come only from ops_spend_sweep); the dedupe key must
-- be the caller's kind and tenant; inside withTenant the tenant must be the transaction's.
-- A repeat updates the counts until the alert is emailed.
CREATE FUNCTION ops_raise_alert(p_kind text, p_tenant uuid, p_dedupe_key text, p_detail jsonb)
  RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
  BEGIN
    IF p_kind NOT IN ('conversation_limit', 'message_limit', 'automation_suspect') THEN
      RAISE EXCEPTION 'ops_raise_alert: kind % not allowed', p_kind USING ERRCODE = 'check_violation';
    END IF;
    IF p_dedupe_key IS NULL OR left(p_dedupe_key, length(p_kind || ':' || p_tenant || ':')) <> p_kind || ':' || p_tenant || ':' THEN
      RAISE EXCEPTION 'ops_raise_alert: bad dedupe key' USING ERRCODE = 'check_violation';
    END IF;
    IF app_current_tenant() IS NOT NULL AND app_current_tenant() <> p_tenant THEN
      RAISE EXCEPTION 'ops_raise_alert: tenant mismatch' USING ERRCODE = 'insufficient_privilege';
    END IF;
    INSERT INTO operator_alerts (kind, target_tenant_id, dedupe_key, detail)
         VALUES (p_kind, p_tenant, p_dedupe_key, p_detail)
    ON CONFLICT (dedupe_key) DO UPDATE SET detail = excluded.detail
      WHERE operator_alerts.emailed_at IS NULL;
  END
  $$;--> statement-breakpoint
ALTER FUNCTION ops_raise_alert(text, uuid, text, jsonb) OWNER TO kaki_ops_alerts;--> statement-breakpoint
REVOKE ALL ON FUNCTION ops_raise_alert(text, uuid, text, jsonb) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION ops_raise_alert(text, uuid, text, jsonb) TO app_agent_visitor, app_outbox;--> statement-breakpoint

-- Spend spike (§5.4, D4): today's SGT spend up to p_now against the mean of the previous n SGT
-- days, n = min(30, whole SGT days since the tenant was created). n >= 7: today > 3 × mean and
-- today >= US$1; n < 7: today >= US$5. One per tenant per SGT day; a later run updates the
-- numbers until emailed. Deleting tenants are skipped. Returns the number of new alerts.
CREATE FUNCTION ops_spend_sweep(p_now timestamptz)
  RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
  DECLARE
    v_day date := (p_now AT TIME ZONE 'Asia/Singapore')::date;
    v_start timestamptz := (v_day::timestamp AT TIME ZONE 'Asia/Singapore');
    v_new integer;
  BEGIN
    WITH base AS (
      SELECT t.id,
             LEAST(30, GREATEST(0, v_day - (t.created_at AT TIME ZONE 'Asia/Singapore')::date)) AS n
        FROM tenants t
       WHERE t.delete_after IS NULL
    ), spend AS (
      SELECT b.id, b.n,
             coalesce((SELECT sum(u.cost_usd) FROM usage_events u
                        WHERE u.tenant_id = b.id AND u.created_at >= v_start
                          AND u.created_at <= p_now), 0) AS today,
             coalesce((SELECT sum(u.cost_usd) FROM usage_events u
                        WHERE u.tenant_id = b.id AND b.n > 0
                          AND u.created_at >= v_start - make_interval(days => b.n)
                          AND u.created_at < v_start), 0) AS baseline
        FROM base b
    ), hits AS (
      SELECT s.id, s.n, s.today,
             CASE WHEN s.n > 0 THEN s.baseline / s.n ELSE 0 END AS avg
        FROM spend s
       WHERE (s.n >= 7 AND s.today >= 1 AND s.today > 3 * (s.baseline / s.n))
          OR (s.n < 7 AND s.today >= 5)
    ), up AS (
      INSERT INTO operator_alerts (kind, target_tenant_id, dedupe_key, detail)
      SELECT 'spend_spike', h.id, 'spend:' || h.id || ':' || v_day,
             jsonb_build_object(
               'day', to_char(v_day, 'YYYY-MM-DD'),
               'todayUsd', round(h.today, 4),
               'averageUsd', round(h.avg, 4),
               'ratio', CASE WHEN h.n >= 7 AND h.avg > 0 THEN round(h.today / h.avg, 2) END,
               'baselineDays', h.n)
        FROM hits h
      ON CONFLICT (dedupe_key) DO UPDATE SET detail = excluded.detail
        WHERE operator_alerts.emailed_at IS NULL
      RETURNING (xmax = 0) AS inserted
    )
    SELECT count(*) FILTER (WHERE inserted) INTO v_new FROM up;
    RETURN v_new;
  END
  $$;--> statement-breakpoint
ALTER FUNCTION ops_spend_sweep(timestamptz) OWNER TO kaki_ops_alerts;--> statement-breakpoint
REVOKE ALL ON FUNCTION ops_spend_sweep(timestamptz) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION ops_spend_sweep(timestamptz) TO app_outbox;--> statement-breakpoint

-- Alerts to email (§5.4, D7): claims up to p_limit unsent alerts, oldest first, and marks them
-- emailed in the same statement (one attempt per alert). The tenant's name only, no contact data.
CREATE FUNCTION ops_alerts_to_email(p_limit integer)
  RETURNS TABLE (id uuid, kind text, tenant_id uuid, tenant_name text, detail jsonb, raised_at timestamptz)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
  BEGIN
    RETURN QUERY
    WITH claimed AS (
      UPDATE operator_alerts a SET emailed_at = now()
       WHERE a.id IN (SELECT c.id FROM operator_alerts c WHERE c.emailed_at IS NULL
                       ORDER BY c.raised_at, c.id LIMIT p_limit FOR UPDATE SKIP LOCKED)
      RETURNING a.id, a.kind, a.target_tenant_id, a.detail, a.raised_at
    )
    SELECT c.id, c.kind, c.target_tenant_id, coalesce(t.name, ''), c.detail, c.raised_at
      FROM claimed c LEFT JOIN tenants t ON t.id = c.target_tenant_id
     ORDER BY c.raised_at, c.id;
  END
  $$;--> statement-breakpoint
ALTER FUNCTION ops_alerts_to_email(integer) OWNER TO kaki_ops_alerts;--> statement-breakpoint
REVOKE ALL ON FUNCTION ops_alerts_to_email(integer) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION ops_alerts_to_email(integer) TO app_outbox;--> statement-breakpoint
CREATE FUNCTION ops_alert_recipients()
  RETURNS TABLE (email text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$ SELECT o.email FROM operators o WHERE o.status = 'active' ORDER BY o.email $$;--> statement-breakpoint
ALTER FUNCTION ops_alert_recipients() OWNER TO kaki_ops_alerts;--> statement-breakpoint
REVOKE ALL ON FUNCTION ops_alert_recipients() FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION ops_alert_recipients() TO app_outbox;
