CREATE TABLE "retention_settings" (
	"tenant_id" uuid PRIMARY KEY NOT NULL,
	"conversation_months" integer DEFAULT 24 NOT NULL,
	"lead_months" integer DEFAULT 24 NOT NULL,
	"version" integer DEFAULT 0 NOT NULL,
	"updated_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_run_on" date,
	"last_run_at" timestamp with time zone,
	"last_counts" jsonb,
	"run_complete" boolean DEFAULT false NOT NULL,
	CONSTRAINT "retention_settings_months_ck" CHECK ("retention_settings"."conversation_months" in (6, 12, 18, 24, 36, 60, 84, 120) and "retention_settings"."lead_months" in (6, 12, 18, 24, 36, 60, 84, 120)),
	CONSTRAINT "retention_settings_version_ck" CHECK ("retention_settings"."version" >= 0)
);
--> statement-breakpoint
ALTER TABLE "retention_settings" ADD CONSTRAINT "retention_settings_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
-- FEAT-059 §4, hand-written: RLS, grants and the retention functions.
ALTER TABLE retention_settings ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE retention_settings FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation ON retention_settings USING (tenant_id = app_current_tenant()) WITH CHECK (tenant_id = app_current_tenant());--> statement-breakpoint
-- Owners and Admins set the periods (§3); the run columns are written only by the functions below.
GRANT SELECT, INSERT ON retention_settings TO app_dashboard;--> statement-breakpoint
GRANT UPDATE (conversation_months, lead_months, version, updated_by, updated_at) ON retention_settings TO app_dashboard;--> statement-breakpoint
-- The hosted privacy notice states the periods in force (D10).
GRANT SELECT (tenant_id, conversation_months, lead_months) ON retention_settings TO app_agent_visitor;--> statement-breakpoint
CREATE POLICY retention_dashboard_insert ON retention_settings AS RESTRICTIVE FOR INSERT TO app_dashboard
  WITH CHECK (last_run_on IS NULL AND last_run_at IS NULL AND last_counts IS NULL AND NOT run_complete);--> statement-breakpoint

-- retention_claim_due (§4, D7): across tenants, from 03:00 Singapore time on `at`'s day,
-- gives every tenant a default row and returns those whose run for that day is not complete.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'kaki_retention_timer') THEN
    CREATE ROLE kaki_retention_timer NOLOGIN;
  END IF;
END $$;--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO kaki_retention_timer;--> statement-breakpoint
GRANT SELECT (id) ON tenants TO kaki_retention_timer;--> statement-breakpoint
CREATE POLICY retention_timer_read ON tenants FOR SELECT TO kaki_retention_timer USING (true);--> statement-breakpoint
GRANT SELECT (tenant_id, conversation_months, lead_months, last_run_on, last_run_at, run_complete), INSERT (tenant_id)
  ON retention_settings TO kaki_retention_timer;--> statement-breakpoint
CREATE POLICY retention_timer_read ON retention_settings FOR SELECT TO kaki_retention_timer USING (true);--> statement-breakpoint
CREATE POLICY retention_timer_insert ON retention_settings FOR INSERT TO kaki_retention_timer WITH CHECK (true);--> statement-breakpoint
CREATE FUNCTION retention_claim_due(at timestamptz)
  RETURNS TABLE (tenant_id uuid, conversation_months integer, lead_months integer, run_on date)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
  DECLARE
    local timestamp := at AT TIME ZONE 'Asia/Singapore';
    day date := local::date;
  BEGIN
    IF local::time < time '03:00' THEN
      RETURN;
    END IF;
    INSERT INTO retention_settings (tenant_id) SELECT t.id FROM tenants t ON CONFLICT DO NOTHING;
    RETURN QUERY
      SELECT s.tenant_id, s.conversation_months, s.lead_months, day FROM retention_settings s
        WHERE s.last_run_on IS NULL OR s.last_run_on < day OR (s.last_run_on = day AND NOT s.run_complete)
        ORDER BY s.last_run_at NULLS FIRST, s.tenant_id;
  END
  $$;--> statement-breakpoint
ALTER FUNCTION retention_claim_due(timestamptz) OWNER TO kaki_retention_timer;--> statement-breakpoint
REVOKE ALL ON FUNCTION retention_claim_due(timestamptz) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION retention_claim_due(timestamptz) TO app_outbox;--> statement-breakpoint

-- The purge (§4, D2–D4, D7–D9). Runs under the tenant_isolation policies with the tenant the
-- caller set in app.tenant_id, which must equal `t`. Same delete order as dsr_erase (0060),
-- without the KB and tracking stores (D9).
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'kaki_retention_purge') THEN
    CREATE ROLE kaki_retention_purge NOLOGIN;
  END IF;
END $$;--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO kaki_retention_purge;--> statement-breakpoint
GRANT SELECT (tenant_id, conversation_months, lead_months, last_run_on, last_counts),
  UPDATE (last_run_on, last_run_at, last_counts, run_complete) ON retention_settings TO kaki_retention_purge;--> statement-breakpoint
GRANT SELECT (tenant_id, status, requester_email, requester_phone, requester_telegram_id, contact_id, conversation_id)
  ON dsr_requests TO kaki_retention_purge;--> statement-breakpoint
GRANT SELECT (tenant_id, id, merged_into, email, phone, telegram_id, created_at, updated_at), DELETE ON contacts TO kaki_retention_purge;--> statement-breakpoint
GRANT SELECT (tenant_id, id, contact_id, last_message_at), DELETE ON conversations TO kaki_retention_purge;--> statement-breakpoint
GRANT SELECT (tenant_id, id, conversation_id), DELETE ON messages TO kaki_retention_purge;--> statement-breakpoint
GRANT SELECT (tenant_id, id, conversation_id, object_key), DELETE ON email_attachments TO kaki_retention_purge;--> statement-breakpoint
GRANT SELECT (tenant_id, id, contact_id, conversation_id), UPDATE (conversation_id), DELETE ON consents TO kaki_retention_purge;--> statement-breakpoint
GRANT SELECT (tenant_id, id, contact_id, consent_id, conversation_id, superseded_by, created_at, updated_at, status_changed_at),
  UPDATE (superseded_by, conversation_id), DELETE ON leads TO kaki_retention_purge;--> statement-breakpoint
GRANT SELECT (tenant_id, id, conversation_ref, source_type), DELETE ON corrections TO kaki_retention_purge;--> statement-breakpoint
GRANT SELECT (tenant_id, id, correction_id), DELETE ON coaching_sessions TO kaki_retention_purge;--> statement-breakpoint
GRANT SELECT (tenant_id, id, session_id), DELETE ON coaching_messages TO kaki_retention_purge;--> statement-breakpoint
GRANT SELECT (tenant_id, id, conversation_id), DELETE ON approvals TO kaki_retention_purge;--> statement-breakpoint
GRANT SELECT (tenant_id, approval_id), DELETE ON used_link_nonces TO kaki_retention_purge;--> statement-breakpoint
GRANT SELECT (tenant_id, id, conversation_id), DELETE ON escalations TO kaki_retention_purge;--> statement-breakpoint
GRANT SELECT (tenant_id, conversation_id), DELETE ON conversation_owners TO kaki_retention_purge;--> statement-breakpoint
GRANT SELECT (tenant_id, id, conversation_id), DELETE ON conversation_summaries TO kaki_retention_purge;--> statement-breakpoint
GRANT SELECT (tenant_id, id, conversation_id, contact_id), DELETE ON handoff_links TO kaki_retention_purge;--> statement-breakpoint
GRANT SELECT (tenant_id, id, conversation_id), DELETE ON suggestions TO kaki_retention_purge;--> statement-breakpoint
GRANT SELECT (tenant_id, message_id, conversation_id), DELETE ON message_deliveries TO kaki_retention_purge;--> statement-breakpoint
GRANT SELECT (tenant_id, conversation_id), DELETE ON email_messages TO kaki_retention_purge;--> statement-breakpoint
GRANT SELECT (tenant_id, conversation_id), DELETE ON email_threads TO kaki_retention_purge;--> statement-breakpoint
GRANT SELECT (tenant_id, chat_id, contact_id), DELETE ON telegram_chats TO kaki_retention_purge;--> statement-breakpoint
GRANT SELECT (tenant_id, id, contact_id, value), DELETE ON contact_identities TO kaki_retention_purge;--> statement-breakpoint
GRANT SELECT (tenant_id, id, survivor_id, merged_id), DELETE ON contact_merges TO kaki_retention_purge;--> statement-breakpoint
GRANT SELECT (tenant_id, id, contact_id), DELETE ON audit_pii TO kaki_retention_purge;--> statement-breakpoint
-- The attachment-file jobs go out in the batch's transaction (D7), as the timers' jobs do.
GRANT INSERT ON outbox TO kaki_retention_purge;--> statement-breakpoint

-- The hold set (D4): contacts matching a live (open or verified) data request by exact
-- identifier or by the request's contact, with their whole merge clusters.
CREATE FUNCTION retention_held_contacts(t uuid)
  RETURNS uuid[]
  LANGUAGE sql STABLE
  SET search_path = public, pg_temp
  AS $$
    WITH RECURSIVE live AS (
      SELECT r.contact_id, lower(r.requester_email) AS email, r.requester_phone AS phone,
             r.requester_telegram_id AS telegram
        FROM dsr_requests r WHERE r.tenant_id = t AND r.status IN ('open', 'verified')
    ), seeds AS (
      SELECT c.id FROM contacts c JOIN live l ON c.id = l.contact_id
          OR lower(c.email) = l.email OR c.phone = l.phone OR c.telegram_id::text = l.telegram
        WHERE c.tenant_id = t
      UNION
      SELECT i.contact_id FROM contact_identities i JOIN live l
          ON i.value IN (l.email, l.phone, l.telegram)
        WHERE i.tenant_id = t
    ), up(id, parent) AS (
      SELECT c.id, c.merged_into FROM contacts c WHERE c.tenant_id = t AND c.id IN (SELECT id FROM seeds)
      UNION
      SELECT c.id, c.merged_into FROM contacts c JOIN up ON c.id = up.parent WHERE c.tenant_id = t
    ), down(id) AS (
      SELECT id FROM up WHERE parent IS NULL
      UNION
      SELECT c.id FROM contacts c JOIN down ON c.merged_into = down.id WHERE c.tenant_id = t
    ) SELECT coalesce(array_agg(DISTINCT id), '{}') FROM (SELECT id FROM down UNION SELECT id FROM seeds) x
  $$;--> statement-breakpoint
-- Stage 1 predicate (D2): conversations whose last message is older than the period, not held
-- (a held contact's, or a live request's own conversation). Oldest first, at most `lim`.
CREATE FUNCTION retention_due_conversations(t uuid, months integer, held uuid[], lim integer)
  RETURNS uuid[]
  LANGUAGE sql STABLE
  SET search_path = public, pg_temp
  AS $$
    SELECT coalesce(array_agg(id), '{}') FROM (
      SELECT v.id FROM conversations v
        WHERE v.tenant_id = t AND v.last_message_at < now() - make_interval(months => months)
          AND (v.contact_id IS NULL OR NOT (v.contact_id = ANY (held)))
          AND NOT EXISTS (SELECT 1 FROM dsr_requests r WHERE r.tenant_id = t
                            AND r.status IN ('open', 'verified') AND r.conversation_id = v.id)
        ORDER BY v.last_message_at, v.id LIMIT lim
    ) x
  $$;--> statement-breakpoint
-- Stage 2 predicate (D2): leads whose last activity (their own dates and the newest message of
-- any conversation still held by the contact's merge cluster) is older than the period.
CREATE FUNCTION retention_due_leads(t uuid, months integer, held uuid[], lim integer)
  RETURNS uuid[]
  LANGUAGE sql STABLE
  SET search_path = public, pg_temp
  AS $$
    WITH RECURSIVE roots(id, root) AS (
      SELECT c.id, c.id FROM contacts c WHERE c.tenant_id = t AND c.merged_into IS NULL
      UNION ALL
      SELECT c.id, r.root FROM contacts c JOIN roots r ON c.merged_into = r.id WHERE c.tenant_id = t
    ), recent AS (
      SELECT r.root, max(v.last_message_at) AS at FROM conversations v JOIN roots r ON r.id = v.contact_id
        WHERE v.tenant_id = t GROUP BY r.root
    ) SELECT coalesce(array_agg(id), '{}') FROM (
      SELECT l.id FROM leads l
        LEFT JOIN roots r ON r.id = l.contact_id
        LEFT JOIN recent ON recent.root = r.root
        WHERE l.tenant_id = t AND NOT (l.contact_id = ANY (held))
          AND greatest(l.created_at, l.updated_at, l.status_changed_at, recent.at)
              < now() - make_interval(months => months)
        ORDER BY l.updated_at, l.id LIMIT lim
    ) x
  $$;--> statement-breakpoint
-- One batch: up to `max_rows` conversations, then leads, then contact clusters left with
-- nothing (D3). Returns per-table counts, the attachment object keys and whether any stage
-- hit its cap. SQLSTATE KR000: `t` is not the tenant in app.tenant_id.
CREATE FUNCTION retention_purge_batch(t uuid, max_rows integer)
  RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
  DECLARE
    s record;
    held uuid[];
    convs uuid[];
    corr uuid[];
    sessions uuid[];
    appr uuid[];
    lead_ids uuid[];
    roots uuid[];
    cids uuid[];
    keys text[];
    counts jsonb := '{}'::jsonb;
    more boolean := false;
    n integer;
  BEGIN
    IF t IS NULL OR t IS DISTINCT FROM app_current_tenant() THEN
      RAISE EXCEPTION 'retention_purge_batch: tenant mismatch' USING ERRCODE = 'KR000';
    END IF;
    PERFORM pg_advisory_xact_lock(hashtext('retention:' || t::text));
    SELECT coalesce(max(r.conversation_months), 24) AS conversation_months,
           coalesce(max(r.lead_months), 24) AS lead_months
      INTO s FROM retention_settings r WHERE r.tenant_id = t;
    held := retention_held_contacts(t);

    -- Stage 1: conversations, children before parents (as dsr_erase).
    convs := retention_due_conversations(t, s.conversation_months, held, max_rows);
    more := more OR cardinality(convs) >= max_rows;
    SELECT coalesce(array_agg(object_key), '{}') INTO keys FROM email_attachments
      WHERE tenant_id = t AND conversation_id = ANY (convs) AND object_key IS NOT NULL;
    SELECT coalesce(array_agg(id), '{}') INTO corr FROM corrections
      WHERE tenant_id = t AND conversation_ref = ANY (convs)
        AND source_type IN ('thumbs_down', 'staff_reply', 'staff_edit', 'oversight');
    SELECT coalesce(array_agg(id), '{}') INTO sessions FROM coaching_sessions
      WHERE tenant_id = t AND correction_id = ANY (corr);
    DELETE FROM coaching_messages WHERE tenant_id = t AND session_id = ANY (sessions);
    DELETE FROM coaching_sessions WHERE tenant_id = t AND id = ANY (sessions);
    GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('coaching_sessions', n);
    DELETE FROM corrections WHERE tenant_id = t AND id = ANY (corr);
    GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('corrections', n);
    SELECT coalesce(array_agg(id), '{}') INTO appr FROM approvals WHERE tenant_id = t AND conversation_id = ANY (convs);
    DELETE FROM used_link_nonces WHERE tenant_id = t AND approval_id = ANY (appr);
    GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('used_link_nonces', n);
    DELETE FROM approvals WHERE tenant_id = t AND id = ANY (appr);
    GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('approvals', n);
    DELETE FROM escalations WHERE tenant_id = t AND conversation_id = ANY (convs);
    GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('escalations', n);
    DELETE FROM conversation_owners WHERE tenant_id = t AND conversation_id = ANY (convs);
    GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('conversation_owners', n);
    DELETE FROM conversation_summaries WHERE tenant_id = t AND conversation_id = ANY (convs);
    GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('conversation_summaries', n);
    DELETE FROM handoff_links WHERE tenant_id = t AND conversation_id = ANY (convs);
    GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('handoff_links', n);
    DELETE FROM suggestions WHERE tenant_id = t AND conversation_id = ANY (convs);
    GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('suggestions', n);
    DELETE FROM email_attachments WHERE tenant_id = t AND conversation_id = ANY (convs);
    GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('email_attachments', n);
    DELETE FROM message_deliveries WHERE tenant_id = t AND conversation_id = ANY (convs);
    GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('message_deliveries', n);
    DELETE FROM email_messages WHERE tenant_id = t AND conversation_id = ANY (convs);
    GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('email_messages', n);
    DELETE FROM email_threads WHERE tenant_id = t AND conversation_id = ANY (convs);
    GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('email_threads', n);
    -- A contact's consent (or one a lead points at) keeps its evidence without the
    -- conversation link; consents with neither go with the conversation.
    UPDATE consents c SET conversation_id = NULL
      WHERE c.tenant_id = t AND c.conversation_id = ANY (convs)
        AND (c.contact_id IS NOT NULL
             OR EXISTS (SELECT 1 FROM leads l WHERE l.tenant_id = t AND l.consent_id = c.id));
    DELETE FROM consents WHERE tenant_id = t AND conversation_id = ANY (convs);
    GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('consents', n);
    -- A lead outlives its conversation (D2); leads_conversation_fk's SET NULL would also null
    -- tenant_id, so the link is cleared here first.
    UPDATE leads SET conversation_id = NULL WHERE tenant_id = t AND conversation_id = ANY (convs);
    DELETE FROM messages WHERE tenant_id = t AND conversation_id = ANY (convs);
    GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('messages', n);
    DELETE FROM conversations WHERE tenant_id = t AND id = ANY (convs);
    GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('conversations', n);

    -- Stage 2: leads. A surviving lead superseded by a deleted one becomes unsuperseded.
    lead_ids := retention_due_leads(t, s.lead_months, held, max_rows);
    more := more OR cardinality(lead_ids) >= max_rows;
    UPDATE leads SET superseded_by = NULL
      WHERE tenant_id = t AND superseded_by = ANY (lead_ids) AND NOT (id = ANY (lead_ids));
    DELETE FROM leads WHERE tenant_id = t AND id = ANY (lead_ids);
    GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('leads', n);

    -- Stage 3 (D3): merge-cluster roots with no conversation and no lead left, untouched for
    -- the longer period, not held; the whole cluster goes.
    WITH RECURSIVE tree(id, root) AS (
      SELECT c.id, c.id FROM contacts c WHERE c.tenant_id = t AND c.merged_into IS NULL
      UNION ALL
      SELECT c.id, r.root FROM contacts c JOIN tree r ON c.merged_into = r.id WHERE c.tenant_id = t
    ), member AS (
      SELECT tr.root, greatest(c.created_at, c.updated_at) AS touched,
             (c.id = ANY (held)
              OR EXISTS (SELECT 1 FROM conversations v WHERE v.tenant_id = t AND v.contact_id = c.id)
              OR EXISTS (SELECT 1 FROM leads l WHERE l.tenant_id = t AND l.contact_id = c.id)) AS kept
        FROM tree tr JOIN contacts c ON c.tenant_id = t AND c.id = tr.id
    ), due AS (
      SELECT root FROM member GROUP BY root
        HAVING max(touched) < now() - make_interval(months => greatest(s.conversation_months, s.lead_months))
           AND NOT bool_or(kept)
        ORDER BY root LIMIT max_rows
    ) SELECT coalesce(array_agg(root), '{}') INTO roots FROM due;
    more := more OR cardinality(roots) >= max_rows;
    WITH RECURSIVE c(id) AS (
      SELECT id FROM contacts WHERE tenant_id = t AND id = ANY (roots)
      UNION
      SELECT x.id FROM contacts x JOIN c ON x.merged_into = c.id WHERE x.tenant_id = t
    ) SELECT coalesce(array_agg(id), '{}') INTO cids FROM c;
    DELETE FROM handoff_links WHERE tenant_id = t AND contact_id = ANY (cids);
    GET DIAGNOSTICS n = ROW_COUNT; counts := jsonb_set(counts, '{handoff_links}', to_jsonb((counts->>'handoff_links')::int + n));
    DELETE FROM consents WHERE tenant_id = t AND contact_id = ANY (cids);
    GET DIAGNOSTICS n = ROW_COUNT; counts := jsonb_set(counts, '{consents}', to_jsonb((counts->>'consents')::int + n));
    DELETE FROM telegram_chats WHERE tenant_id = t AND contact_id = ANY (cids);
    GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('telegram_chats', n);
    DELETE FROM contact_merges WHERE tenant_id = t AND (survivor_id = ANY (cids) OR merged_id = ANY (cids));
    GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('contact_merges', n);
    DELETE FROM contact_identities WHERE tenant_id = t AND contact_id = ANY (cids);
    GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('contact_identities', n);
    DELETE FROM audit_pii WHERE tenant_id = t AND contact_id = ANY (cids);
    GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('audit_pii', n);
    DELETE FROM contacts WHERE tenant_id = t AND id = ANY (cids);
    GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('contacts', n);

    -- One `retention_objects` job per 1,000 keys (contracts RetentionObjectsJob).
    INSERT INTO outbox (tenant_id, topic, group_key, payload)
      SELECT t, 'conversation-turns', 'retention:' || t::text,
             jsonb_build_object('kind', 'retention_objects', 'tenantId', t,
                                'keys', to_jsonb(keys[i:least(i + 999, cardinality(keys))]))
        FROM generate_series(1, cardinality(keys), 1000) AS i;
    RETURN jsonb_build_object('counts', counts, 'objectKeys', to_jsonb(keys), 'more', more);
  END
  $$;--> statement-breakpoint
-- Records the day's run: `counts` adds to that day's totals (a new day starts again).
CREATE FUNCTION retention_finish_run(t uuid, run_on date, counts jsonb, complete boolean)
  RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
  DECLARE
    prev record;
    total jsonb := '{}'::jsonb;
    k text;
  BEGIN
    IF t IS NULL OR t IS DISTINCT FROM app_current_tenant() THEN
      RAISE EXCEPTION 'retention_finish_run: tenant mismatch' USING ERRCODE = 'KR000';
    END IF;
    SELECT last_run_on, last_counts INTO prev FROM retention_settings WHERE tenant_id = t FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'retention_finish_run: no settings row' USING ERRCODE = 'KR000';
    END IF;
    IF prev.last_run_on = run_on AND prev.last_counts IS NOT NULL THEN
      total := prev.last_counts;
    END IF;
    FOR k IN SELECT jsonb_object_keys(coalesce(counts, '{}'::jsonb)) LOOP
      total := total || jsonb_build_object(k, coalesce((total->>k)::int, 0) + (counts->>k)::int);
    END LOOP;
    UPDATE retention_settings SET last_run_on = run_on, last_run_at = now(), last_counts = total,
        run_complete = complete
      WHERE tenant_id = t;
  END
  $$;--> statement-breakpoint
-- What the next run would delete under the proposed periods, today, holds applied (D4, D6):
-- stage 1 and 2 predicates only (stage 2 ignores stage 1, so it can only under-count).
CREATE FUNCTION retention_preview(conversation_months integer, lead_months integer, cap integer)
  RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
  DECLARE
    t uuid := app_current_tenant();
    held uuid[];
    nc integer;
    nl integer;
  BEGIN
    IF t IS NULL THEN
      RAISE EXCEPTION 'retention_preview: no tenant' USING ERRCODE = 'KR000';
    END IF;
    IF conversation_months NOT IN (6, 12, 18, 24, 36, 60, 84, 120) OR lead_months NOT IN (6, 12, 18, 24, 36, 60, 84, 120) THEN
      RAISE EXCEPTION 'retention_preview: invalid period' USING ERRCODE = 'KR001';
    END IF;
    held := retention_held_contacts(t);
    nc := cardinality(retention_due_conversations(t, conversation_months, held, cap + 1));
    nl := cardinality(retention_due_leads(t, lead_months, held, cap + 1));
    RETURN jsonb_build_object('conversations', least(nc, cap), 'leads', least(nl, cap),
                              'capped', nc > cap OR nl > cap);
  END
  $$;--> statement-breakpoint
ALTER FUNCTION retention_held_contacts(uuid) OWNER TO kaki_retention_purge;--> statement-breakpoint
ALTER FUNCTION retention_due_conversations(uuid, integer, uuid[], integer) OWNER TO kaki_retention_purge;--> statement-breakpoint
ALTER FUNCTION retention_due_leads(uuid, integer, uuid[], integer) OWNER TO kaki_retention_purge;--> statement-breakpoint
ALTER FUNCTION retention_purge_batch(uuid, integer) OWNER TO kaki_retention_purge;--> statement-breakpoint
ALTER FUNCTION retention_finish_run(uuid, date, jsonb, boolean) OWNER TO kaki_retention_purge;--> statement-breakpoint
ALTER FUNCTION retention_preview(integer, integer, integer) OWNER TO kaki_retention_purge;--> statement-breakpoint
REVOKE ALL ON FUNCTION retention_held_contacts(uuid) FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION retention_due_conversations(uuid, integer, uuid[], integer) FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION retention_due_leads(uuid, integer, uuid[], integer) FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION retention_purge_batch(uuid, integer) FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION retention_finish_run(uuid, date, jsonb, boolean) FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION retention_preview(integer, integer, integer) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION retention_purge_batch(uuid, integer) TO app_outbox;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION retention_finish_run(uuid, date, jsonb, boolean) TO app_outbox;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION retention_preview(integer, integer, integer) TO app_dashboard;
