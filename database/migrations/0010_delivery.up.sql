-- 0010 delivery (Phase 3, slice 3b part 2; messaging module): provider delivery events, the sending
-- policy of each organization (frequency cap, quiet hours, automatic pause) and the daily counts the
-- pause is computed from. ADR-0007, ADR-0010; requirements MSG-03 to MSG-06.

-- Sending policy. One row per organization, created with defaults the first time it is read.
CREATE TABLE sending_policies (
  organization_id       uuid PRIMARY KEY REFERENCES organizations(id) ON DELETE CASCADE,
  -- At most frequency_cap_count marketing messages per contact in frequency_cap_days (null: no cap).
  frequency_cap_count   integer CHECK (frequency_cap_count BETWEEN 1 AND 100),
  frequency_cap_days    integer NOT NULL DEFAULT 7 CHECK (frequency_cap_days BETWEEN 1 AND 90),
  -- Marketing messages wait outside this window, in the contact's time zone (else the organization's).
  quiet_hours_start     time,
  quiet_hours_end       time,
  -- Automatic pause (bounces > 5% or complaints > 0.3% over 7 days): only operators resume.
  paused_at             timestamptz,
  pause_reason          text,
  updated_by            uuid,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  CHECK ((quiet_hours_start IS NULL) = (quiet_hours_end IS NULL))
);
CREATE TRIGGER sending_policies_updated_at BEFORE UPDATE ON sending_policies FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- Per organization and day (UTC): messages accepted by the provider, hard bounces and complaints.
CREATE TABLE send_reputation_daily (
  organization_id  uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  day              date NOT NULL,
  accepted         integer NOT NULL DEFAULT 0,
  delivered        integer NOT NULL DEFAULT 0,
  bounced_hard     integer NOT NULL DEFAULT 0,
  complained       integer NOT NULL DEFAULT 0,
  PRIMARY KEY (organization_id, day)
);

-- Store-then-process (ADR-0007): every provider webhook is kept as received, then processed by a job.
-- Not tenant data yet (the tenant is found from the message), so no organization_id; the app role may
-- only insert and update, and read rows by id.
CREATE TABLE inbound_webhooks (
  id            uuid PRIMARY KEY,
  provider      text NOT NULL CHECK (provider IN ('ses', 'capture')),
  received_at   timestamptz NOT NULL DEFAULT now(),
  body          jsonb NOT NULL,
  processed_at  timestamptz,
  result        text CHECK (char_length(result) <= 500)
);
CREATE INDEX inbound_webhooks_received_idx ON inbound_webhooks (received_at);
GRANT SELECT, INSERT, UPDATE ON inbound_webhooks TO veyra_marketing_app;

-- One event per webhook and type for a message: redelivered webhooks are recorded once.
ALTER TABLE message_events ADD COLUMN dedupe_key text;
CREATE UNIQUE INDEX message_events_dedupe_idx ON message_events (message_id, dedupe_key) WHERE dedupe_key IS NOT NULL;
-- Frequency cap: marketing messages to a contact, newest first.
CREATE INDEX messages_contact_idx ON messages (organization_id, contact_id, created_at DESC) WHERE contact_id IS NOT NULL;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['sending_policies', 'send_reputation_daily']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (organization_id = app_current_org()) WITH CHECK (organization_id = app_current_org())', t);
    EXECUTE format('CREATE POLICY owner_access ON %I TO %I USING (true) WITH CHECK (true)', t, current_user);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO veyra_marketing_app', t);
  END LOOP;
END $$;

-- A provider's event names its message by the provider's id: find the message and its organization.
CREATE FUNCTION app_find_message_by_provider_id(p_provider text, p_provider_message_id text)
RETURNS TABLE (id uuid, organization_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT id, organization_id FROM messages WHERE provider = p_provider AND provider_message_id = p_provider_message_id
$$;
REVOKE ALL ON FUNCTION app_find_message_by_provider_id(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_find_message_by_provider_id(text, text) TO veyra_marketing_app;

-- Retention for stored webhooks (30 days), added to the messaging clean-up.
CREATE OR REPLACE FUNCTION app_messaging_cleanup()
RETURNS TABLE (captured integer, payloads integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE c integer; p integer;
BEGIN
  DELETE FROM captured_emails WHERE captured_at < now() - interval '7 days';
  GET DIAGNOSTICS c = ROW_COUNT;
  DELETE FROM message_payloads WHERE created_at < now() - interval '7 days';
  GET DIAGNOSTICS p = ROW_COUNT;
  DELETE FROM inbound_webhooks WHERE received_at < now() - interval '30 days';
  RETURN QUERY SELECT c, p;
END $$;
