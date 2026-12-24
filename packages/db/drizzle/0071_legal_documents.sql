CREATE TABLE "legal_documents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"document" text NOT NULL,
	"seq" integer NOT NULL,
	"version" text NOT NULL,
	"title" text NOT NULL,
	"summary" text NOT NULL,
	"body" text,
	"snapshot" jsonb,
	"material" boolean NOT NULL,
	"needs_notice" boolean NOT NULL,
	"notice_subject" text,
	"notice_body" text,
	"withdrawal_body" text,
	"published_at" timestamp with time zone DEFAULT now() NOT NULL,
	"published_by" uuid,
	"effective_at" timestamp with time zone NOT NULL,
	"withdrawn_at" timestamp with time zone,
	"withdrawn_by" uuid,
	CONSTRAINT "legal_documents_document_ck" CHECK ("legal_documents"."document" in ('tos', 'aup', 'dpa', 'subprocessors')),
	CONSTRAINT "legal_documents_version_ck" CHECK ("legal_documents"."version" ~ '^[0-9A-Za-z][0-9A-Za-z.-]{0,31}$'),
	CONSTRAINT "legal_documents_kind_ck" CHECK (("legal_documents"."document" = 'subprocessors') = ("legal_documents"."snapshot" is not null) and ("legal_documents"."document" <> 'subprocessors' or ("legal_documents"."body" is null and "legal_documents"."material" = false))),
	CONSTRAINT "legal_documents_text_ck" CHECK (char_length("legal_documents"."summary") between 1 and 2000 and ("legal_documents"."body" is null or char_length("legal_documents"."body") <= 200000)),
	CONSTRAINT "legal_documents_notice_ck" CHECK ("legal_documents"."needs_notice" = false or ("legal_documents"."notice_subject" is not null and "legal_documents"."notice_body" is not null and "legal_documents"."withdrawal_body" is not null)),
	CONSTRAINT "legal_documents_withdrawn_ck" CHECK (("legal_documents"."withdrawn_at" is null) = ("legal_documents"."withdrawn_by" is null))
);
--> statement-breakpoint
CREATE TABLE "legal_notices" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"version_id" uuid NOT NULL,
	"target_tenant_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"roles" text[] NOT NULL,
	"queued_at" timestamp with time zone DEFAULT now() NOT NULL,
	"next_attempt_at" timestamp with time zone DEFAULT now() NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"sent_at" timestamp with time zone,
	"recipients" integer,
	"failed_at" timestamp with time zone,
	"cancelled_at" timestamp with time zone,
	CONSTRAINT "legal_notices_kind_ck" CHECK ("legal_notices"."kind" in ('notice', 'withdrawn')),
	CONSTRAINT "legal_notices_roles_ck" CHECK ("legal_notices"."roles" <@ array['owner', 'admin']::text[]),
	CONSTRAINT "legal_notices_sent_ck" CHECK (("legal_notices"."sent_at" is null) = ("legal_notices"."recipients" is null) and num_nonnulls("legal_notices"."sent_at", "legal_notices"."failed_at", "legal_notices"."cancelled_at") <= 1),
	CONSTRAINT "legal_notices_attempts_ck" CHECK ("legal_notices"."attempts" >= 0)
);
--> statement-breakpoint
ALTER TABLE "operator_audit" DROP CONSTRAINT "operator_audit_action_ck";--> statement-breakpoint
ALTER TABLE "legal_documents" ADD CONSTRAINT "legal_documents_published_by_operators_id_fk" FOREIGN KEY ("published_by") REFERENCES "public"."operators"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "legal_documents" ADD CONSTRAINT "legal_documents_withdrawn_by_operators_id_fk" FOREIGN KEY ("withdrawn_by") REFERENCES "public"."operators"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "legal_notices" ADD CONSTRAINT "legal_notices_version_id_legal_documents_id_fk" FOREIGN KEY ("version_id") REFERENCES "public"."legal_documents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "legal_documents_version_uq" ON "legal_documents" USING btree ("document","version");--> statement-breakpoint
CREATE UNIQUE INDEX "legal_documents_seq_uq" ON "legal_documents" USING btree ("document","seq");--> statement-breakpoint
CREATE INDEX "legal_documents_effective_idx" ON "legal_documents" USING btree ("document","effective_at" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "legal_notices_one_uq" ON "legal_notices" USING btree ("version_id","target_tenant_id","kind");--> statement-breakpoint
CREATE INDEX "legal_notices_due_idx" ON "legal_notices" USING btree ("next_attempt_at") WHERE "legal_notices"."sent_at" is null and "legal_notices"."failed_at" is null and "legal_notices"."cancelled_at" is null;--> statement-breakpoint
ALTER TABLE "operator_audit" ADD CONSTRAINT "operator_audit_action_ck" CHECK ("operator_audit"."action" in ('operator.signed_in', 'operator.code_failed', 'operator.locked', 'operator.enrolled', 'operator.recovery_code_used', 'operator.recovery_codes_regenerated', 'operator.step_up', 'operator.signed_out', 'operator.signed_out_everywhere', 'operator.added', 'operator.disabled', 'operator.two_step_reset', 'tenant.viewed', 'tenant.plan_changed', 'tenant.suspended', 'tenant.unsuspended', 'support.session_started', 'support.session_ended', 'support.viewed', 'alert.acknowledged', 'incident.recorded', 'incident.updated', 'incident.status_changed', 'incident.tenant_added', 'incident.tenant_assessed', 'incident.notice_queued', 'incident.noted', 'legal.published', 'legal.withdrawn'));
-- FEAT-073 §4, hand-written. Legal document versions are platform tables (D1), like
-- incidents: no RLS, no tenant zone write, no FK to tenants. Published legal text is public,
-- so every zone that renders it may read it; only app_operator publishes and withdraws.
GRANT SELECT ON legal_documents TO app_dashboard, app_identity, app_agent_visitor, app_operator, app_outbox;--> statement-breakpoint
GRANT INSERT ON legal_documents TO app_operator;--> statement-breakpoint
GRANT UPDATE (withdrawn_at, withdrawn_by) ON legal_documents TO app_operator;--> statement-breakpoint
GRANT SELECT ON legal_notices TO app_operator;--> statement-breakpoint
-- Re-acceptance from the dashboard (§3, D4); tenant_isolation's WITH CHECK binds the tenant.
GRANT INSERT ON terms_acceptances TO app_dashboard;--> statement-breakpoint

-- Versions are immutable (D1): an UPDATE may only withdraw a version, once, before it takes
-- effect; DELETE and TRUNCATE are refused for every role, the owner included.
CREATE FUNCTION legal_documents_guard() RETURNS trigger
  LANGUAGE plpgsql AS $$
  BEGIN
    IF TG_OP <> 'UPDATE' THEN
      RAISE EXCEPTION 'legal_documents rows are never deleted' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF OLD.withdrawn_at IS NOT NULL OR NEW.withdrawn_at IS NULL
       OR NEW.withdrawn_at >= OLD.effective_at
       OR (to_jsonb(NEW) - 'withdrawn_at' - 'withdrawn_by') <> (to_jsonb(OLD) - 'withdrawn_at' - 'withdrawn_by') THEN
      RAISE EXCEPTION 'a legal document version can only be withdrawn before it takes effect'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
  END $$;--> statement-breakpoint
CREATE TRIGGER legal_documents_guard BEFORE UPDATE OR DELETE ON legal_documents
  FOR EACH ROW EXECUTE FUNCTION legal_documents_guard();--> statement-breakpoint
CREATE TRIGGER legal_documents_no_truncate BEFORE TRUNCATE ON legal_documents
  FOR EACH STATEMENT EXECUTE FUNCTION legal_documents_guard();--> statement-breakpoint

-- The versions every tenant accepted at sign-up so far (FEAT-005 D9) and the FEAT-058
-- registry (D2): the seed's SEED_TERMS_VERSION and DOCUMENTS_UPDATED_ON.
INSERT INTO legal_documents (document, seq, version, title, summary, snapshot, material, needs_notice, published_at, effective_at) VALUES
  ('tos', 1, '2026-10-20', 'Terms of Service', 'First version.', NULL, true, false, '2026-10-20 00:00+08', '2026-10-20 00:00+08'),
  ('aup', 1, '2026-10-20', 'Acceptable Use Policy', 'First version.', NULL, true, false, '2026-10-20 00:00+08', '2026-10-20 00:00+08'),
  ('dpa', 1, '2026-10-20', 'Data Processing Agreement', 'First version.', NULL, true, false, '2026-10-20 00:00+08', '2026-10-20 00:00+08'),
  ('subprocessors', 1, '2026-10-27', 'Sub-processors and transfers', 'First version.',
   $json${"subProcessors":[{"name":"Amazon Web Services Singapore","service":"Hosting, database, file storage, queues and logs","purpose":"Runs KakiAgent and stores all tenant data","location":"Singapore (AWS ap-southeast-1)","dataAtRest":true},{"name":"Amazon Web Services (Amazon Bedrock, Anthropic Claude)","service":"AI replies","purpose":"Writes the assistant's replies from your approved facts; the model provider has no access","location":"Sydney / Melbourne, Australia (Amazon Bedrock au. profile)","dataAtRest":false},{"name":"Amazon Web Services (Amazon Bedrock, Cohere Embed)","service":"Search index","purpose":"Turns your knowledge base into a search index; Cohere has no access","location":"Singapore (AWS ap-southeast-1)","dataAtRest":false},{"name":"Amazon Simple Email Service","service":"Email","purpose":"Sends and receives email for your email channel and sign-in links","location":"Singapore (AWS ap-southeast-1)","dataAtRest":false},{"name":"Amazon GuardDuty Malware Protection","service":"File scanning","purpose":"Checks uploaded files for malware before they are read","location":"Singapore (AWS ap-southeast-1)","dataAtRest":false},{"name":"Google","service":"Staff sign-in","purpose":"Signs in your team with Google; no visitor data","location":"Google (global)","dataAtRest":false}],"transfers":[{"data":"Conversation text and the facts used to answer it","from":"Singapore (AWS ap-southeast-1)","to":"Sydney / Melbourne, Australia (Amazon Bedrock au. profile)","purpose":"Writing the assistant's reply","safeguard":"AWS data processing terms; Bedrock invocation logging off, retention none; no model-provider access","retention":"Not stored"},{"data":"Staff sign-in identity (name, email)","from":"Singapore (AWS ap-southeast-1)","to":"Google (global)","purpose":"Signing in your team","safeguard":"Google OAuth terms","retention":"Google's account terms"}]}$json$::jsonb, false, false, '2026-10-27 00:00+08', '2026-10-27 00:00+08');--> statement-breakpoint

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'kaki_legal') THEN
    CREATE ROLE kaki_legal NOLOGIN;
  END IF;
END $$;--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO kaki_legal;--> statement-breakpoint
GRANT SELECT ON legal_documents TO kaki_legal;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON legal_notices TO kaki_legal;--> statement-breakpoint
GRANT SELECT (id, delete_after) ON tenants TO kaki_legal;--> statement-breakpoint
CREATE POLICY legal_read ON tenants FOR SELECT TO kaki_legal USING (true);--> statement-breakpoint
GRANT SELECT (tenant_id, document, version, accepted_at) ON terms_acceptances TO kaki_legal;--> statement-breakpoint
CREATE POLICY legal_read ON terms_acceptances FOR SELECT TO kaki_legal USING (true);--> statement-breakpoint
GRANT SELECT (tenant_id, user_id, role, status) ON memberships TO kaki_legal;--> statement-breakpoint
CREATE POLICY legal_recipients ON memberships FOR SELECT TO kaki_legal USING (true);--> statement-breakpoint
GRANT SELECT (id, email, status) ON users TO kaki_legal;--> statement-breakpoint
CREATE POLICY legal_recipients ON users FOR SELECT TO kaki_legal USING (true);--> statement-breakpoint

-- Fan-out at publish or withdrawal (§4, D5), in the operator's transaction.
-- notice: one row per tenant not being deleted, roles from the document; a version that
-- needs no notice queues nothing. withdrawn: cancels unsent notices and queues a withdrawal
-- for each tenant already told. Returns the number of rows queued.
CREATE FUNCTION legal_notice_fanout(p_version uuid, p_kind text, p_now timestamptz)
  RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
  DECLARE
    v legal_documents%ROWTYPE;
    v_n integer;
  BEGIN
    SELECT * INTO v FROM legal_documents d WHERE d.id = p_version;
    IF NOT FOUND OR NOT v.needs_notice THEN
      RETURN 0;
    END IF;
    IF p_kind = 'notice' THEN
      IF v.withdrawn_at IS NOT NULL THEN
        RETURN 0;
      END IF;
      INSERT INTO legal_notices (version_id, target_tenant_id, kind, roles, queued_at, next_attempt_at)
      SELECT v.id, t.id, 'notice',
             CASE WHEN v.document = 'subprocessors' THEN array['owner', 'admin'] ELSE array['owner'] END,
             p_now, p_now
        FROM tenants t WHERE t.delete_after IS NULL
      ON CONFLICT (version_id, target_tenant_id, kind) DO NOTHING;
      GET DIAGNOSTICS v_n = ROW_COUNT;
      RETURN v_n;
    ELSIF p_kind = 'withdrawn' THEN
      UPDATE legal_notices n SET cancelled_at = p_now
       WHERE n.version_id = v.id AND n.kind = 'notice'
         AND n.sent_at IS NULL AND n.failed_at IS NULL AND n.cancelled_at IS NULL;
      INSERT INTO legal_notices (version_id, target_tenant_id, kind, roles, queued_at, next_attempt_at)
      SELECT n.version_id, n.target_tenant_id, 'withdrawn', n.roles, p_now, p_now
        FROM legal_notices n
       WHERE n.version_id = v.id AND n.kind = 'notice' AND n.sent_at IS NOT NULL
      ON CONFLICT (version_id, target_tenant_id, kind) DO NOTHING;
      GET DIAGNOSTICS v_n = ROW_COUNT;
      RETURN v_n;
    END IF;
    RAISE EXCEPTION 'unknown legal notice kind %', p_kind USING ERRCODE = 'invalid_parameter_value';
  END
  $$;--> statement-breakpoint
ALTER FUNCTION legal_notice_fanout(uuid, text, timestamptz) OWNER TO kaki_legal;--> statement-breakpoint
REVOKE ALL ON FUNCTION legal_notice_fanout(uuid, text, timestamptz) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION legal_notice_fanout(uuid, text, timestamptz) TO app_operator;--> statement-breakpoint

-- Acceptance tracking (§3 OpsLegalVersion, AC-8): per tenant not being deleted, when it first
-- accepted this version or a later one of the same document (null = not yet). No names.
CREATE FUNCTION ops_legal_acceptance(p_version uuid)
  RETURNS TABLE (tenant_id uuid, accepted_at timestamptz)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT t.id,
           (SELECT min(a.accepted_at)
              FROM terms_acceptances a
              JOIN legal_documents later ON later.document = a.document AND later.version = a.version
             WHERE a.tenant_id = t.id AND later.document = v.document AND later.seq >= v.seq)
      FROM legal_documents v CROSS JOIN tenants t
     WHERE v.id = p_version AND t.delete_after IS NULL
  $$;--> statement-breakpoint
ALTER FUNCTION ops_legal_acceptance(uuid) OWNER TO kaki_legal;--> statement-breakpoint
REVOKE ALL ON FUNCTION ops_legal_acceptance(uuid) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION ops_legal_acceptance(uuid) TO app_operator;--> statement-breakpoint

-- Notices to send (§4, §5.4): claims up to p_limit due notices and pushes next_attempt_at 10
-- minutes ahead, so a run that dies mid-send is retried. A notice for a withdrawn version is
-- never claimed (the fan-out cancels it too). The withdrawal subject is derived from the
-- frozen notice subject.
CREATE FUNCTION legal_notices_due(p_now timestamptz, p_limit integer)
  RETURNS TABLE (id uuid, version_id uuid, target_tenant_id uuid, kind text, roles text[],
                 document text, version text, subject text, body text, attempts integer)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
  #variable_conflict use_column
  BEGIN
    RETURN QUERY
    WITH claimed AS (
      UPDATE legal_notices n SET next_attempt_at = p_now + interval '10 minutes'
       WHERE n.id IN (SELECT c.id FROM legal_notices c JOIN legal_documents d ON d.id = c.version_id
                       WHERE c.sent_at IS NULL AND c.failed_at IS NULL AND c.cancelled_at IS NULL
                         AND c.next_attempt_at <= p_now
                         AND (c.kind = 'withdrawn' OR d.withdrawn_at IS NULL)
                       ORDER BY c.next_attempt_at, c.id LIMIT p_limit FOR UPDATE OF c SKIP LOCKED)
      RETURNING n.id, n.version_id, n.target_tenant_id, n.kind, n.roles, n.attempts, n.queued_at
    )
    SELECT c.id, c.version_id, c.target_tenant_id, c.kind, c.roles, d.document, d.version,
           CASE WHEN c.kind = 'withdrawn' THEN 'Cancelled: ' || d.notice_subject ELSE d.notice_subject END,
           CASE WHEN c.kind = 'withdrawn' THEN d.withdrawal_body ELSE d.notice_body END,
           c.attempts
      FROM claimed c JOIN legal_documents d ON d.id = c.version_id
     ORDER BY c.queued_at, c.id;
  END
  $$;--> statement-breakpoint
ALTER FUNCTION legal_notices_due(timestamptz, integer) OWNER TO kaki_legal;--> statement-breakpoint
REVOKE ALL ON FUNCTION legal_notices_due(timestamptz, integer) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION legal_notices_due(timestamptz, integer) TO app_outbox;--> statement-breakpoint

-- The tenant's active members with the notice's roles (§5.4); read at send time, never stored.
CREATE FUNCTION legal_notice_recipients(p_tenant uuid, p_roles text[])
  RETURNS TABLE (email text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT u.email FROM memberships m JOIN users u ON u.id = m.user_id
     WHERE m.tenant_id = p_tenant AND m.status = 'active' AND m.role = ANY(p_roles)
       AND m.role IN ('owner', 'admin') AND u.status = 'active'
     ORDER BY u.email
  $$;--> statement-breakpoint
ALTER FUNCTION legal_notice_recipients(uuid, text[]) OWNER TO kaki_legal;--> statement-breakpoint
REVOKE ALL ON FUNCTION legal_notice_recipients(uuid, text[]) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION legal_notice_recipients(uuid, text[]) TO app_outbox;--> statement-breakpoint

-- A send's result (§4): ok records sent_at and the count; not ok retries with backoff (1, 5,
-- 15, 30, 60 min, then hourly) and fails 24 h after queueing. A notice already sent, failed or
-- cancelled is left as it is. Returns sent | retry | failed | noop.
CREATE FUNCTION legal_notice_result(p_id uuid, p_ok boolean, p_recipients integer, p_now timestamptz)
  RETURNS text
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
  DECLARE
    n legal_notices%ROWTYPE;
  BEGIN
    SELECT * INTO n FROM legal_notices x WHERE x.id = p_id FOR UPDATE;
    IF NOT FOUND OR n.sent_at IS NOT NULL OR n.failed_at IS NOT NULL OR n.cancelled_at IS NOT NULL THEN
      RETURN 'noop';
    END IF;
    IF p_ok THEN
      UPDATE legal_notices x SET sent_at = p_now, recipients = p_recipients, attempts = n.attempts + 1
       WHERE x.id = p_id;
      RETURN 'sent';
    END IF;
    IF p_now - n.queued_at >= interval '24 hours' THEN
      UPDATE legal_notices x SET attempts = n.attempts + 1, failed_at = p_now WHERE x.id = p_id;
      RETURN 'failed';
    END IF;
    UPDATE legal_notices x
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
ALTER FUNCTION legal_notice_result(uuid, boolean, integer, timestamptz) OWNER TO kaki_legal;--> statement-breakpoint
REVOKE ALL ON FUNCTION legal_notice_result(uuid, boolean, integer, timestamptz) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION legal_notice_result(uuid, boolean, integer, timestamptz) TO app_outbox;
