CREATE TABLE "tenant_exports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"requested_by" uuid NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"step" text,
	"progress_done" integer,
	"progress_total" integer,
	"attempt" integer DEFAULT 0 NOT NULL,
	"requested_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"ready_at" timestamp with time zone,
	"expires_at" timestamp with time zone,
	"failed_at" timestamp with time zone,
	"failure" text,
	"object_key" text,
	"bytes" bigint,
	"counts" jsonb,
	"downloads" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "tenant_exports_status_ck" CHECK ("tenant_exports"."status" in ('queued', 'running', 'ready', 'failed', 'expired')),
	CONSTRAINT "tenant_exports_step_ck" CHECK ("tenant_exports"."step" is null or "tenant_exports"."step" in ('settings', 'kb', 'conversations', 'contacts', 'leads', 'consents', 'tracking', 'requests', 'audit', 'files', 'finishing')),
	CONSTRAINT "tenant_exports_failure_ck" CHECK ("tenant_exports"."failure" is null or "tenant_exports"."failure" in ('too_large', 'internal', 'timed_out')),
	CONSTRAINT "tenant_exports_ready_ck" CHECK (("tenant_exports"."status" = 'ready') = ("tenant_exports"."object_key" is not null and "tenant_exports"."ready_at" is not null and "tenant_exports"."expires_at" is not null) or "tenant_exports"."status" = 'expired'),
	CONSTRAINT "tenant_exports_failed_ck" CHECK (("tenant_exports"."status" = 'failed') = ("tenant_exports"."failure" is not null)),
	CONSTRAINT "tenant_exports_counts_ck" CHECK ("tenant_exports"."downloads" >= 0 and "tenant_exports"."attempt" >= 0)
);
--> statement-breakpoint
ALTER TABLE "notifications" DROP CONSTRAINT "notifications_kind_ck";--> statement-breakpoint
ALTER TABLE "notifications" DROP CONSTRAINT "notifications_subject_ck";--> statement-breakpoint
ALTER TABLE "tenant_exports" ADD CONSTRAINT "tenant_exports_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "tenant_exports_live_uq" ON "tenant_exports" USING btree ("tenant_id") WHERE status in ('queued', 'running');--> statement-breakpoint
CREATE INDEX "tenant_exports_requested_idx" ON "tenant_exports" USING btree ("tenant_id","requested_at" DESC NULLS LAST);--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_kind_ck" CHECK ("notifications"."kind" in ('escalation', 'approval_pending', 'hot_lead', 'consent_withdrawn', 'channel_degraded', 'escalation_reminder', 'approval_undeliverable', 'test', 'dsr_due_soon', 'export_ready', 'export_failed'));--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_subject_ck" CHECK ("notifications"."subject_type" in ('conversation', 'approval', 'lead', 'user', 'channel', 'data_request', 'export'));--> statement-breakpoint
-- FEAT-062 §4, hand-written: RLS, grants, the export zone and the sweep.
ALTER TABLE tenant_exports ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE tenant_exports FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation ON tenant_exports USING (tenant_id = app_current_tenant()) WITH CHECK (tenant_id = app_current_tenant());--> statement-breakpoint
-- Owners and Admins request exports and download them (§3); the result is the export zone's.
GRANT SELECT ON tenant_exports TO app_dashboard;--> statement-breakpoint
GRANT INSERT (tenant_id, requested_by), UPDATE (downloads) ON tenant_exports TO app_dashboard;--> statement-breakpoint

-- The export zone (D2): app_export (LOGIN, created by db:setup) reads what EXPORT_STORES
-- exports, without the omitted columns, and writes only its progress, the audit and alerts.
-- No DELETE anywhere. Every read runs under the tenant_isolation policies.
GRANT USAGE ON SCHEMA public TO app_export;--> statement-breakpoint
GRANT SELECT (id, slug, name, status, widget_key, allowed_origins, created_at, ai_paused, ai_paused_at,
  ai_paused_by, fact_review_months, mfa_required) ON tenants TO app_export;--> statement-breakpoint
GRANT SELECT ON business_profiles, holidays, assistant_settings, boundary_rules, privacy_settings,
  wording_versions, widget_settings, lead_settings, escalation_routing, retention_settings,
  memberships, facts, fact_versions, kb_source_pages, kb_staged_facts, corrections,
  coaching_sessions, coaching_messages, suggestions, conversations, conversation_owners,
  conversation_summaries, escalations, approvals, email_threads, email_messages, email_attachments,
  message_deliveries, contacts, contact_identities, contact_merges, telegram_chats, leads, consents,
  visitor_events, visitor_tracking_choices, dsr_requests, audit_entries TO app_export;--> statement-breakpoint
GRANT SELECT (tenant_id, id, kind, status, stage, attempt, version, url, domain, subdomains, page_limit,
  failure, pages_found, pages_included, pages_excluded, pages_failed, pages_skipped, pages_extracted,
  facts_count, attested_by, attested_at, created_by, created_at, updated_at, finished_at, name,
  file_key, file_size, file_type, ocr_pages, scanned_at, sheet, mapping, chat) ON kb_sources TO app_export;--> statement-breakpoint
GRANT SELECT (tenant_id, id, conversation_id, seq, author, body, client_message_id, in_reply_to,
  created_at, fact_ids, disclosure, notice, notice_kind, gap_reason, gap_correction_id, language,
  task_kinds, author_user_id, author_name, card, page_path) ON messages TO app_export;--> statement-breakpoint
-- audit/audit-log.csv says whether an entry's personal data is kept or erased: IDs only.
GRANT SELECT (tenant_id, id) ON audit_pii TO app_export;--> statement-breakpoint
-- settings/channels.json: which channels are connected, never their credentials (§5.2).
GRANT SELECT (tenant_id, id, kind, state, health, created_at) ON channel_connections TO app_export;--> statement-breakpoint
-- settings/team.csv: the current tenant's members with their names and emails, through a
-- function, so the person tables keep their identity-zone-only policies (FEAT-005).
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'kaki_export_team') THEN
    CREATE ROLE kaki_export_team NOLOGIN;
  END IF;
END $$;--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO kaki_export_team;--> statement-breakpoint
GRANT SELECT (tenant_id, user_id, role, status, created_at, approval_rights) ON memberships TO kaki_export_team;--> statement-breakpoint
GRANT SELECT (id, email, display_name) ON users TO kaki_export_team;--> statement-breakpoint
CREATE POLICY export_team_read ON users FOR SELECT TO kaki_export_team USING (true);--> statement-breakpoint
CREATE FUNCTION export_team()
  RETURNS TABLE (user_id uuid, email text, display_name text, role text, status text,
                 approval_rights boolean, joined_at timestamptz)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT u.id, u.email, u.display_name, m.role, m.status, m.approval_rights, m.created_at
      FROM memberships m JOIN users u ON u.id = m.user_id
      WHERE m.tenant_id = app_current_tenant()
      ORDER BY m.created_at, u.id
  $$;--> statement-breakpoint
ALTER FUNCTION export_team() OWNER TO kaki_export_team;--> statement-breakpoint
REVOKE ALL ON FUNCTION export_team() FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION export_team() TO app_export;--> statement-breakpoint
GRANT SELECT, UPDATE (status, step, progress_done, progress_total, attempt, started_at, ready_at, expires_at,
  failed_at, failure, object_key, bytes, counts) ON tenant_exports TO app_export;--> statement-breakpoint
GRANT INSERT ON audit_entries, notifications, outbox TO app_export;--> statement-breakpoint
-- notify()'s ON CONFLICT reads the dedupe key's columns.
GRANT SELECT (tenant_id, user_id, channel, dedupe_key) ON notifications TO app_export;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION audit_head_lock() TO app_export;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION alert_channels() TO app_export;--> statement-breakpoint

-- tenant_exports_sweep (§4, D8, D12): across tenants, expires ready exports past their
-- expiry (queueing the file's deletion on the ingest topic) and fails queued or running ones
-- requested more than 2 hours ago. The scheduler audits and alerts per returned row.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'kaki_export_timer') THEN
    CREATE ROLE kaki_export_timer NOLOGIN;
  END IF;
END $$;--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO kaki_export_timer;--> statement-breakpoint
GRANT SELECT (tenant_id, id, requested_by, status, requested_at, expires_at, failed_at, failure, object_key),
  UPDATE (status, failed_at, failure) ON tenant_exports TO kaki_export_timer;--> statement-breakpoint
CREATE POLICY export_timer_read ON tenant_exports FOR SELECT TO kaki_export_timer USING (true);--> statement-breakpoint
CREATE POLICY export_timer_update ON tenant_exports FOR UPDATE TO kaki_export_timer USING (true) WITH CHECK (true);--> statement-breakpoint
GRANT INSERT ON outbox TO kaki_export_timer;--> statement-breakpoint
CREATE POLICY export_timer_insert ON outbox FOR INSERT TO kaki_export_timer WITH CHECK (true);--> statement-breakpoint
CREATE FUNCTION tenant_exports_sweep(at timestamptz)
  RETURNS TABLE (tenant_id uuid, export_id uuid, requested_by uuid, action text, object_key text)
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    WITH due AS (
      SELECT e.tenant_id, e.id,
             CASE WHEN e.status = 'ready' THEN 'expired' ELSE 'timed_out' END AS action
        FROM tenant_exports e
        WHERE (e.status = 'ready' AND e.expires_at <= at)
           OR (e.status IN ('queued', 'running') AND e.requested_at <= at - interval '2 hours')
        ORDER BY e.requested_at
        LIMIT 500
        FOR UPDATE SKIP LOCKED
    ), marked AS (
      UPDATE tenant_exports e
        SET status = CASE WHEN d.action = 'expired' THEN 'expired' ELSE 'failed' END,
            failure = CASE WHEN d.action = 'expired' THEN e.failure ELSE 'timed_out' END,
            failed_at = CASE WHEN d.action = 'expired' THEN e.failed_at ELSE at END
        FROM due d
        WHERE e.tenant_id = d.tenant_id AND e.id = d.id
        RETURNING e.tenant_id, e.id, e.requested_by, d.action, e.object_key
    ), queued AS (
      INSERT INTO outbox (tenant_id, topic, group_key, payload)
      SELECT m.tenant_id, 'ingest', 'export:' || m.tenant_id::text,
             jsonb_build_object('kind', 'export_delete', 'tenantId', m.tenant_id,
                                'exportId', m.id, 'key', m.object_key)
        FROM marked m WHERE m.action = 'expired'
    )
    SELECT m.tenant_id, m.id, m.requested_by, m.action, m.object_key FROM marked m
  $$;--> statement-breakpoint
ALTER FUNCTION tenant_exports_sweep(timestamptz) OWNER TO kaki_export_timer;--> statement-breakpoint
REVOKE ALL ON FUNCTION tenant_exports_sweep(timestamptz) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION tenant_exports_sweep(timestamptz) TO app_outbox;
