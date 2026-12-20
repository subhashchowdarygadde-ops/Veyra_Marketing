-- 0014 webhooks (Phase 3, slice 3d part 2; integrations module): outbound webhooks (INT-03). Events
-- from the outbox are delivered to the organization's endpoints, signed, retried for 72 hours, with
-- a delivery log and replay.

CREATE TABLE webhook_endpoints (
  id                    uuid PRIMARY KEY,
  organization_id       uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  url                   text NOT NULL CHECK (url ~ '^https?://' AND char_length(url) <= 2048),
  description           text CHECK (char_length(description) <= 200),
  -- Event types from the catalogue, or '*' for all of them.
  event_types           text[] NOT NULL CHECK (cardinality(event_types) BETWEEN 1 AND 100),
  -- The signing secret, sealed with a server key (never stored in clear); last characters as a hint.
  secret_sealed         text NOT NULL,
  secret_hint           text NOT NULL CHECK (char_length(secret_hint) <= 8),
  status                text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
  -- Deliveries that failed for good in a row (reset by a success), for the health shown on screen.
  consecutive_failures  integer NOT NULL DEFAULT 0,
  last_success_at       timestamptz,
  last_failure_at       timestamptz,
  created_by            uuid,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  version               integer NOT NULL DEFAULT 1,
  UNIQUE (organization_id, id)
);
CREATE TRIGGER webhook_endpoints_updated_at BEFORE UPDATE ON webhook_endpoints FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE webhook_deliveries (
  id               uuid PRIMARY KEY,
  organization_id  uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  endpoint_id      uuid NOT NULL,
  -- The outbox event; null for a test delivery, whose body is in test_body.
  event_id         uuid REFERENCES outbox_events(id) ON DELETE CASCADE,
  event_type       text NOT NULL,
  test_body        jsonb,
  status           text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'retrying', 'succeeded', 'failed')),
  attempts         integer NOT NULL DEFAULT 0,
  next_attempt_at  timestamptz,
  last_status      integer,
  last_error       text CHECK (char_length(last_error) <= 500),
  last_response    text CHECK (char_length(last_response) <= 1024),
  last_duration_ms integer,
  delivered_at     timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organization_id, endpoint_id) REFERENCES webhook_endpoints (organization_id, id) ON DELETE CASCADE,
  CHECK ((event_id IS NULL) = (test_body IS NOT NULL))
);
CREATE TRIGGER webhook_deliveries_updated_at BEFORE UPDATE ON webhook_deliveries FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE UNIQUE INDEX webhook_deliveries_event_idx ON webhook_deliveries (endpoint_id, event_id) WHERE event_id IS NOT NULL;
CREATE INDEX webhook_deliveries_endpoint_idx ON webhook_deliveries (organization_id, endpoint_id, created_at DESC, id DESC);
CREATE INDEX webhook_deliveries_created_idx ON webhook_deliveries (created_at);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['webhook_endpoints', 'webhook_deliveries']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (organization_id = app_current_org()) WITH CHECK (organization_id = app_current_org())', t);
    EXECUTE format('CREATE POLICY owner_access ON %I TO %I USING (true) WITH CHECK (true)', t, current_user);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO veyra_marketing_app', t);
  END LOOP;
END $$;

-- The delivery log is kept 30 days (hourly clean-up across organizations).
CREATE FUNCTION app_webhook_deliveries_cleanup()
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE n integer;
BEGIN
  DELETE FROM webhook_deliveries WHERE created_at < now() - interval '30 days';
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;
REVOKE ALL ON FUNCTION app_webhook_deliveries_cleanup() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_webhook_deliveries_cleanup() TO veyra_marketing_app;
