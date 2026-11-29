-- A rejected send is not a health check (fix, 2026-11-29). channel_send_rejected() (0053) also
-- stamped health_checked_at, and "Check again" refuses for 30 s after that time. While a
-- message or alert kept retrying to a revoked bot, each rejection restarted the 30 s, so the
-- owner could never run the check that shows why the channel is degraded (CHN-12; the CI-only
-- Telegram E2E 429s since run 135). health_checked_at now means only "a probe last ran here".
CREATE OR REPLACE FUNCTION channel_send_rejected(p_connection uuid)
  RETURNS TABLE (transition text, kind text)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v_was text;
    v_kind text;
  BEGIN
    SELECT c.health, c.kind INTO v_was, v_kind FROM channel_connections c
      WHERE c.id = p_connection AND c.tenant_id = app_current_tenant() FOR UPDATE;
    IF v_was IS NULL THEN RETURN; END IF;
    UPDATE channel_connections c SET
      health = 'degraded', health_reason = 'send_rejected',
      health_failures = c.health_failures + 1,
      degraded_since = coalesce(c.degraded_since, now()),
      updated_at = now()
    WHERE c.id = p_connection AND c.tenant_id = app_current_tenant();
    RETURN QUERY SELECT CASE WHEN v_was = 'degraded' THEN NULL ELSE 'degraded' END, v_kind;
  END
  $$;
