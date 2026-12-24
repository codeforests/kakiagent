CREATE TABLE "incident_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"incident_id" uuid NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"kind" text NOT NULL,
	"operator_id" uuid,
	"target_tenant_id" uuid,
	"notice_id" uuid,
	"note" text,
	CONSTRAINT "incident_events_kind_ck" CHECK ("incident_events"."kind" in ('recorded', 'updated', 'status_changed', 'tenant_added', 'tenant_affected', 'tenant_not_affected', 'notice_queued', 'notice_sent', 'notice_failed', 'note', 'closed')),
	CONSTRAINT "incident_events_note_ck" CHECK ("incident_events"."note" is null or char_length("incident_events"."note") between 1 and 4000)
);
--> statement-breakpoint
CREATE TABLE "incident_notices" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"incident_id" uuid NOT NULL,
	"target_tenant_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"subject" text NOT NULL,
	"body" text NOT NULL,
	"queued_at" timestamp with time zone DEFAULT now() NOT NULL,
	"queued_by" uuid NOT NULL,
	"next_attempt_at" timestamp with time zone DEFAULT now() NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"sent_at" timestamp with time zone,
	"recipients" integer,
	"failed_at" timestamp with time zone,
	CONSTRAINT "incident_notices_kind_ck" CHECK ("incident_notices"."kind" in ('initial', 'update')),
	CONSTRAINT "incident_notices_sent_ck" CHECK (("incident_notices"."sent_at" is null) = ("incident_notices"."recipients" is null) and not ("incident_notices"."sent_at" is not null and "incident_notices"."failed_at" is not null)),
	CONSTRAINT "incident_notices_attempts_ck" CHECK ("incident_notices"."attempts" >= 0)
);
--> statement-breakpoint
CREATE TABLE "incident_ref_counters" (
	"year" integer PRIMARY KEY NOT NULL,
	"last" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "incident_tenants" (
	"incident_id" uuid NOT NULL,
	"target_tenant_id" uuid NOT NULL,
	"state" text DEFAULT 'possible' NOT NULL,
	"added_at" timestamp with time zone DEFAULT now() NOT NULL,
	"added_by" uuid NOT NULL,
	"confirmed_at" timestamp with time zone,
	"assessed_by" uuid,
	"individuals" integer,
	CONSTRAINT "incident_tenants_incident_id_target_tenant_id_pk" PRIMARY KEY("incident_id","target_tenant_id"),
	CONSTRAINT "incident_tenants_state_ck" CHECK ("incident_tenants"."state" in ('possible', 'affected', 'not_affected')),
	CONSTRAINT "incident_tenants_individuals_ck" CHECK ("incident_tenants"."individuals" is null or "incident_tenants"."individuals" between 0 and 10000000),
	CONSTRAINT "incident_tenants_confirmed_ck" CHECK ("incident_tenants"."state" <> 'affected' or "incident_tenants"."confirmed_at" is not null)
);
--> statement-breakpoint
CREATE TABLE "incidents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"ref" text NOT NULL,
	"title" text NOT NULL,
	"status" text DEFAULT 'suspected' NOT NULL,
	"outcome" text,
	"source" text NOT NULL,
	"detected_at" timestamp with time zone NOT NULL,
	"occurred_from" timestamp with time zone,
	"occurred_to" timestamp with time zone,
	"summary" text NOT NULL,
	"cause" text,
	"data_categories" text[] DEFAULT '{}'::text[] NOT NULL,
	"harm" text,
	"containment" text,
	"tenant_steps" text,
	"closed_note" text,
	"closed_at" timestamp with time zone,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "incidents_ref_unique" UNIQUE("ref"),
	CONSTRAINT "incidents_status_ck" CHECK ("incidents"."status" in ('suspected', 'assessing', 'confirmed', 'closed')),
	CONSTRAINT "incidents_outcome_ck" CHECK ("incidents"."outcome" is null or "incidents"."outcome" in ('breach', 'not_breach')),
	CONSTRAINT "incidents_source_ck" CHECK ("incidents"."source" in ('operator_alert', 'tenant_report', 'sub_processor', 'staff', 'other')),
	CONSTRAINT "incidents_categories_ck" CHECK ("incidents"."data_categories" <@ array['contact_details', 'conversation_content', 'uploaded_files', 'lead_details', 'staff_accounts', 'other']::text[]),
	CONSTRAINT "incidents_occurred_ck" CHECK ("incidents"."occurred_from" is null or "incidents"."occurred_to" is null or "incidents"."occurred_from" <= "incidents"."occurred_to"),
	CONSTRAINT "incidents_closed_ck" CHECK (("incidents"."status" = 'closed') = ("incidents"."outcome" is not null and "incidents"."closed_at" is not null)),
	CONSTRAINT "incidents_ref_ck" CHECK ("incidents"."ref" ~ '^INC-[0-9]{4}-[0-9]{3,}$'),
	CONSTRAINT "incidents_text_ck" CHECK (char_length("incidents"."title") between 1 and 120 and char_length("incidents"."summary") between 1 and 4000),
	CONSTRAINT "incidents_version_ck" CHECK ("incidents"."version" > 0)
);
--> statement-breakpoint
ALTER TABLE "operator_alerts" DROP CONSTRAINT "operator_alerts_kind_ck";--> statement-breakpoint
ALTER TABLE "operator_audit" DROP CONSTRAINT "operator_audit_action_ck";--> statement-breakpoint
ALTER TABLE "incident_events" ADD CONSTRAINT "incident_events_incident_id_incidents_id_fk" FOREIGN KEY ("incident_id") REFERENCES "public"."incidents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "incident_events" ADD CONSTRAINT "incident_events_operator_id_operators_id_fk" FOREIGN KEY ("operator_id") REFERENCES "public"."operators"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "incident_events" ADD CONSTRAINT "incident_events_notice_id_incident_notices_id_fk" FOREIGN KEY ("notice_id") REFERENCES "public"."incident_notices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "incident_notices" ADD CONSTRAINT "incident_notices_queued_by_operators_id_fk" FOREIGN KEY ("queued_by") REFERENCES "public"."operators"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "incident_notices" ADD CONSTRAINT "incident_notices_tenant_fk" FOREIGN KEY ("incident_id","target_tenant_id") REFERENCES "public"."incident_tenants"("incident_id","target_tenant_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "incident_tenants" ADD CONSTRAINT "incident_tenants_incident_id_incidents_id_fk" FOREIGN KEY ("incident_id") REFERENCES "public"."incidents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "incident_tenants" ADD CONSTRAINT "incident_tenants_added_by_operators_id_fk" FOREIGN KEY ("added_by") REFERENCES "public"."operators"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "incident_tenants" ADD CONSTRAINT "incident_tenants_assessed_by_operators_id_fk" FOREIGN KEY ("assessed_by") REFERENCES "public"."operators"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "incidents" ADD CONSTRAINT "incidents_created_by_operators_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."operators"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "incident_events_incident_idx" ON "incident_events" USING btree ("incident_id","at" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "incident_notices_one_unsent_uq" ON "incident_notices" USING btree ("incident_id","target_tenant_id") WHERE "incident_notices"."sent_at" is null and "incident_notices"."failed_at" is null;--> statement-breakpoint
CREATE INDEX "incident_notices_due_idx" ON "incident_notices" USING btree ("next_attempt_at") WHERE "incident_notices"."sent_at" is null and "incident_notices"."failed_at" is null;--> statement-breakpoint
CREATE INDEX "incidents_status_detected_idx" ON "incidents" USING btree ("status","detected_at" DESC NULLS LAST);--> statement-breakpoint
ALTER TABLE "operator_alerts" ADD CONSTRAINT "operator_alerts_kind_ck" CHECK ("operator_alerts"."kind" in ('spend_spike', 'conversation_limit', 'message_limit', 'automation_suspect', 'incident_notice_due', 'incident_notice_failed'));--> statement-breakpoint
ALTER TABLE "operator_audit" ADD CONSTRAINT "operator_audit_action_ck" CHECK ("operator_audit"."action" in ('operator.signed_in', 'operator.code_failed', 'operator.locked', 'operator.enrolled', 'operator.recovery_code_used', 'operator.recovery_codes_regenerated', 'operator.step_up', 'operator.signed_out', 'operator.signed_out_everywhere', 'operator.added', 'operator.disabled', 'operator.two_step_reset', 'tenant.viewed', 'tenant.plan_changed', 'tenant.suspended', 'tenant.unsuspended', 'support.session_started', 'support.session_ended', 'support.viewed', 'alert.acknowledged', 'incident.recorded', 'incident.updated', 'incident.status_changed', 'incident.tenant_added', 'incident.tenant_assessed', 'incident.notice_queued', 'incident.noted'));
-- FEAT-072 §4, hand-written. The incident register is four platform tables (D1), like
-- operator_alerts: no RLS, no tenant zone grant, no FK to tenants. app_operator records and
-- assesses; the scheduler (app_outbox) reaches them only through the functions below.
GRANT SELECT, INSERT ON incidents, incident_tenants, incident_notices, incident_events TO app_operator;--> statement-breakpoint
GRANT UPDATE (title, status, outcome, source, detected_at, occurred_from, occurred_to, summary, cause,
              data_categories, harm, containment, tenant_steps, closed_note, closed_at, updated_at,
              version) ON incidents TO app_operator;--> statement-breakpoint
GRANT UPDATE (state, confirmed_at, assessed_by, individuals) ON incident_tenants TO app_operator;--> statement-breakpoint

-- The timeline is append-only for every role, the owner included.
CREATE FUNCTION incident_events_append_only() RETURNS trigger
  LANGUAGE plpgsql AS $$
  BEGIN
    RAISE EXCEPTION 'incident_events is append-only' USING ERRCODE = 'insufficient_privilege';
  END $$;--> statement-breakpoint
CREATE TRIGGER incident_events_append_only BEFORE UPDATE OR DELETE ON incident_events
  FOR EACH ROW EXECUTE FUNCTION incident_events_append_only();--> statement-breakpoint
CREATE TRIGGER incident_events_no_truncate BEFORE TRUNCATE ON incident_events
  FOR EACH STATEMENT EXECUTE FUNCTION incident_events_append_only();--> statement-breakpoint

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'kaki_incidents') THEN
    CREATE ROLE kaki_incidents NOLOGIN;
  END IF;
END $$;--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO kaki_incidents;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON incident_ref_counters TO kaki_incidents;--> statement-breakpoint
GRANT SELECT (id, ref) ON incidents TO kaki_incidents;--> statement-breakpoint
GRANT SELECT, UPDATE ON incident_notices TO kaki_incidents;--> statement-breakpoint
GRANT INSERT ON incident_events TO kaki_incidents;--> statement-breakpoint
GRANT INSERT ON operator_alerts TO kaki_incidents;--> statement-breakpoint
GRANT SELECT (dedupe_key) ON operator_alerts TO kaki_incidents;--> statement-breakpoint
GRANT SELECT (tenant_id, user_id, role, status) ON memberships TO kaki_incidents;--> statement-breakpoint
CREATE POLICY incident_recipients ON memberships FOR SELECT TO kaki_incidents USING (true);--> statement-breakpoint
GRANT SELECT (id, email, status) ON users TO kaki_incidents;--> statement-breakpoint
CREATE POLICY incident_recipients ON users FOR SELECT TO kaki_incidents USING (true);--> statement-breakpoint

-- The next ref, INC-<SGT year of p_now>-<NNN> (§4): the upsert locks the year's counter row.
CREATE FUNCTION incident_next_ref(p_now timestamptz)
  RETURNS text
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
  DECLARE
    v_year integer := extract(year FROM (p_now AT TIME ZONE 'Asia/Singapore'))::integer;
    v_n integer;
  BEGIN
    INSERT INTO incident_ref_counters AS c (year, last) VALUES (v_year, 1)
    ON CONFLICT (year) DO UPDATE SET last = c.last + 1
    RETURNING c.last INTO v_n;
    RETURN 'INC-' || v_year || '-' || lpad(v_n::text, 3, '0');
  END
  $$;--> statement-breakpoint
ALTER FUNCTION incident_next_ref(timestamptz) OWNER TO kaki_incidents;--> statement-breakpoint
REVOKE ALL ON FUNCTION incident_next_ref(timestamptz) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION incident_next_ref(timestamptz) TO app_operator;--> statement-breakpoint

-- Notices to send (§5.4): claims up to p_limit due notices and pushes next_attempt_at 10 minutes
-- ahead, so a run that dies mid-send is retried.
CREATE FUNCTION incident_notices_due(p_now timestamptz, p_limit integer)
  RETURNS TABLE (id uuid, incident_id uuid, ref text, target_tenant_id uuid, kind text,
                 subject text, body text, attempts integer)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
  #variable_conflict use_column
  BEGIN
    RETURN QUERY
    WITH claimed AS (
      UPDATE incident_notices n SET next_attempt_at = p_now + interval '10 minutes'
       WHERE n.id IN (SELECT c.id FROM incident_notices c
                       WHERE c.sent_at IS NULL AND c.failed_at IS NULL AND c.next_attempt_at <= p_now
                       ORDER BY c.next_attempt_at, c.id LIMIT p_limit FOR UPDATE SKIP LOCKED)
      RETURNING n.id, n.incident_id, n.target_tenant_id, n.kind, n.subject, n.body, n.attempts, n.queued_at
    )
    SELECT c.id, c.incident_id, i.ref, c.target_tenant_id, c.kind, c.subject, c.body, c.attempts
      FROM claimed c JOIN incidents i ON i.id = c.incident_id
     ORDER BY c.queued_at, c.id;
  END
  $$;--> statement-breakpoint
ALTER FUNCTION incident_notices_due(timestamptz, integer) OWNER TO kaki_incidents;--> statement-breakpoint
REVOKE ALL ON FUNCTION incident_notices_due(timestamptz, integer) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION incident_notices_due(timestamptz, integer) TO app_outbox;--> statement-breakpoint

-- The tenant's active Owner and Admins (§5.4); read in memory at send time, never stored.
CREATE FUNCTION incident_notice_recipients(p_tenant uuid)
  RETURNS TABLE (email text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT u.email FROM memberships m JOIN users u ON u.id = m.user_id
     WHERE m.tenant_id = p_tenant AND m.status = 'active' AND m.role IN ('owner', 'admin')
       AND u.status = 'active'
     ORDER BY u.email
  $$;--> statement-breakpoint
ALTER FUNCTION incident_notice_recipients(uuid) OWNER TO kaki_incidents;--> statement-breakpoint
REVOKE ALL ON FUNCTION incident_notice_recipients(uuid) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION incident_notice_recipients(uuid) TO app_outbox;--> statement-breakpoint

-- The recipient count only, for the console's notice preview (§3); never the addresses.
CREATE FUNCTION incident_notice_recipient_count(p_tenant uuid)
  RETURNS integer
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$ SELECT count(*)::integer FROM incident_notice_recipients(p_tenant) $$;--> statement-breakpoint
ALTER FUNCTION incident_notice_recipient_count(uuid) OWNER TO kaki_incidents;--> statement-breakpoint
REVOKE ALL ON FUNCTION incident_notice_recipient_count(uuid) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION incident_notice_recipient_count(uuid) TO app_operator;--> statement-breakpoint

-- A send's result (§5.4). ok: sent_at, recipients and a notice_sent event. Not ok: one more
-- attempt with backoff (1, 5, 15, 30, 60 min, then hourly); once 24 h have passed since it was
-- queued, failed_at, a notice_failed event and an incident_notice_failed operator alert.
-- A notice already sent or failed is left as it is. Returns sent | retry | failed | noop.
CREATE FUNCTION incident_notice_result(p_id uuid, p_ok boolean, p_recipients integer, p_now timestamptz)
  RETURNS text
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
  DECLARE
    n incident_notices%ROWTYPE;
    v_ref text;
  BEGIN
    SELECT * INTO n FROM incident_notices x WHERE x.id = p_id FOR UPDATE;
    IF NOT FOUND OR n.sent_at IS NOT NULL OR n.failed_at IS NOT NULL THEN
      RETURN 'noop';
    END IF;
    IF p_ok THEN
      UPDATE incident_notices x SET sent_at = p_now, recipients = p_recipients, attempts = n.attempts + 1
       WHERE x.id = p_id;
      INSERT INTO incident_events (incident_id, at, kind, target_tenant_id, notice_id)
           VALUES (n.incident_id, p_now, 'notice_sent', n.target_tenant_id, p_id);
      RETURN 'sent';
    END IF;
    IF p_now - n.queued_at >= interval '24 hours' THEN
      UPDATE incident_notices x SET attempts = n.attempts + 1, failed_at = p_now WHERE x.id = p_id;
      INSERT INTO incident_events (incident_id, at, kind, target_tenant_id, notice_id)
           VALUES (n.incident_id, p_now, 'notice_failed', n.target_tenant_id, p_id);
      SELECT i.ref INTO v_ref FROM incidents i WHERE i.id = n.incident_id;
      INSERT INTO operator_alerts (kind, target_tenant_id, dedupe_key, detail)
           VALUES ('incident_notice_failed', n.target_tenant_id, 'incident_failed:' || p_id,
                   jsonb_build_object('incidentId', n.incident_id, 'ref', v_ref,
                                      'attempts', n.attempts + 1))
      ON CONFLICT (dedupe_key) DO NOTHING;
      RETURN 'failed';
    END IF;
    UPDATE incident_notices x
       SET attempts = n.attempts + 1,
           next_attempt_at = p_now + CASE n.attempts WHEN 0 THEN interval '1 minute'
                                                     WHEN 1 THEN interval '5 minutes'
                                                     WHEN 2 THEN interval '15 minutes'
                                                     WHEN 3 THEN interval '30 minutes'
                                                     ELSE interval '60 minutes' END
     WHERE x.id = p_id;
    RETURN 'retry';
  END
  $$;--> statement-breakpoint
ALTER FUNCTION incident_notice_result(uuid, boolean, integer, timestamptz) OWNER TO kaki_incidents;--> statement-breakpoint
REVOKE ALL ON FUNCTION incident_notice_result(uuid, boolean, integer, timestamptz) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION incident_notice_result(uuid, boolean, integer, timestamptz) TO app_outbox;--> statement-breakpoint

-- The 12-hour alert (§5.4, D3, D8): one incident_notice_due alert per affected tenant confirmed
-- at least 12 h before p_now with no sent notice. Owned by kaki_ops_alerts (it writes
-- operator_alerts). Returns the number of new alerts.
GRANT SELECT (incident_id, target_tenant_id, state, confirmed_at) ON incident_tenants TO kaki_ops_alerts;--> statement-breakpoint
GRANT SELECT (id, ref) ON incidents TO kaki_ops_alerts;--> statement-breakpoint
GRANT SELECT (incident_id, target_tenant_id, sent_at) ON incident_notices TO kaki_ops_alerts;--> statement-breakpoint
CREATE FUNCTION ops_incident_due_sweep(p_now timestamptz)
  RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
  DECLARE
    v_new integer;
  BEGIN
    WITH due AS (
      SELECT it.incident_id, it.target_tenant_id, it.confirmed_at, i.ref
        FROM incident_tenants it JOIN incidents i ON i.id = it.incident_id
       WHERE it.state = 'affected' AND it.confirmed_at <= p_now - interval '12 hours'
         AND NOT EXISTS (SELECT 1 FROM incident_notices n
                          WHERE n.incident_id = it.incident_id
                            AND n.target_tenant_id = it.target_tenant_id
                            AND n.sent_at IS NOT NULL)
    ), ins AS (
      INSERT INTO operator_alerts (kind, target_tenant_id, dedupe_key, detail)
      SELECT 'incident_notice_due', d.target_tenant_id,
             'incident_due:' || d.incident_id || ':' || d.target_tenant_id,
             jsonb_build_object(
               'incidentId', d.incident_id,
               'ref', d.ref,
               'confirmedAt', to_char(d.confirmed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
               'dueAt', to_char((d.confirmed_at + interval '24 hours') AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
        FROM due d
      ON CONFLICT (dedupe_key) DO NOTHING
      RETURNING 1
    )
    SELECT count(*) INTO v_new FROM ins;
    RETURN v_new;
  END
  $$;--> statement-breakpoint
ALTER FUNCTION ops_incident_due_sweep(timestamptz) OWNER TO kaki_ops_alerts;--> statement-breakpoint
REVOKE ALL ON FUNCTION ops_incident_due_sweep(timestamptz) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION ops_incident_due_sweep(timestamptz) TO app_outbox;
