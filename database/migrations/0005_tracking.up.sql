-- 0005 tracking and timeline (Phase 2, slice 2d; tracking module).
--
-- contact_events is the activity store behind the contact timeline and, later, behaviour conditions
-- in segments and journeys. It is partitioned by month on occurred_at so old months can be dropped
-- whole (retention) and recent months stay small. Events come from the tracking API (/track) and
-- from other modules' outbox events (the timeline projection run by the worker).

CREATE TABLE contact_events (
  id               uuid NOT NULL,
  organization_id  uuid NOT NULL,
  -- null while the event belongs to an anonymous visitor not yet identified.
  contact_id       uuid,
  anonymous_id     text CHECK (char_length(anonymous_id) BETWEEN 1 AND 100),
  type             text NOT NULL CHECK (type ~ '^[a-z][a-z0-9_.]{0,63}$'),
  -- api: the tracking API; outbox: projected from another module's domain event.
  source           text NOT NULL CHECK (source IN ('api', 'outbox')),
  source_module    text,
  properties       jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(properties) = 'object'),
  -- Client-supplied key (or the outbox event id) so a retried request does not record twice.
  dedupe_key       text CHECK (char_length(dedupe_key) <= 100),
  occurred_at      timestamptz NOT NULL,
  received_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, occurred_at, id),
  CHECK (contact_id IS NOT NULL OR anonymous_id IS NOT NULL),
  FOREIGN KEY (organization_id, contact_id) REFERENCES contacts (organization_id, id) ON DELETE CASCADE
) PARTITION BY RANGE (occurred_at);
CREATE INDEX contact_events_contact_idx ON contact_events (organization_id, contact_id, occurred_at DESC, id DESC);
CREATE INDEX contact_events_type_idx ON contact_events (organization_id, type, occurred_at DESC);
CREATE INDEX contact_events_anonymous_idx ON contact_events (organization_id, anonymous_id) WHERE contact_id IS NULL;
CREATE UNIQUE INDEX contact_events_dedupe_key ON contact_events (organization_id, dedupe_key, occurred_at) WHERE dedupe_key IS NOT NULL;

-- Anonymous visitors (browser or device ids) and the contact they turned out to be.
CREATE TABLE anonymous_profiles (
  organization_id  uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  anonymous_id     text NOT NULL CHECK (char_length(anonymous_id) BETWEEN 1 AND 100),
  contact_id       uuid,
  first_seen_at    timestamptz NOT NULL DEFAULT now(),
  last_seen_at     timestamptz NOT NULL DEFAULT now(),
  linked_at        timestamptz,
  PRIMARY KEY (organization_id, anonymous_id),
  FOREIGN KEY (organization_id, contact_id) REFERENCES contacts (organization_id, id) ON DELETE CASCADE
);
CREATE INDEX anonymous_profiles_contact_idx ON anonymous_profiles (organization_id, contact_id) WHERE contact_id IS NOT NULL;

-- Names of events the organization has sent, so the app can offer them (and later segment on them).
CREATE TABLE event_definitions (
  organization_id  uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name             text NOT NULL CHECK (name ~ '^[a-z][a-z0-9_.]{0,63}$'),
  source           text NOT NULL CHECK (source IN ('api', 'outbox')),
  event_count      bigint NOT NULL DEFAULT 0,
  first_seen_at    timestamptz NOT NULL DEFAULT now(),
  last_seen_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, name)
);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['contact_events', 'anonymous_profiles', 'event_definitions']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (organization_id = app_current_org()) WITH CHECK (organization_id = app_current_org())', t);
    EXECUTE format('CREATE POLICY owner_access ON %I TO %I USING (true) WITH CHECK (true)', t, current_user);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO veyra_marketing_app', t);
  END LOOP;
END $$;

-- Monthly partitions from p_back months ago to p_ahead months ahead. Each partition gets the same
-- forced RLS as the parent, so it is protected even if queried directly. Idempotent; run at
-- migration time and by the hourly maintenance job.
CREATE FUNCTION app_ensure_contact_event_partitions(p_back integer, p_ahead integer)
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  m date;
  name text;
  created integer := 0;
BEGIN
  FOR i IN -p_back..p_ahead LOOP
    m := (date_trunc('month', now() AT TIME ZONE 'UTC') + make_interval(months => i))::date;
    name := 'contact_events_' || to_char(m, 'YYYYMM');
    IF to_regclass(name) IS NULL THEN
      EXECUTE format('CREATE TABLE %I PARTITION OF contact_events FOR VALUES FROM (%L) TO (%L)',
        name, (m::timestamp AT TIME ZONE 'UTC'), ((m + interval '1 month')::timestamp AT TIME ZONE 'UTC'));
      EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', name);
      EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', name);
      EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (organization_id = app_current_org()) WITH CHECK (organization_id = app_current_org())', name);
      EXECUTE format('CREATE POLICY owner_access ON %I TO %I USING (true) WITH CHECK (true)', name, current_user);
      created := created + 1;
    END IF;
  END LOOP;
  RETURN created;
END $$;
REVOKE ALL ON FUNCTION app_ensure_contact_event_partitions(integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_ensure_contact_event_partitions(integer, integer) TO veyra_marketing_app;

-- Retention: drops whole months older than p_keep_months (default policy 13 months).
CREATE FUNCTION app_drop_old_contact_event_partitions(p_keep_months integer)
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  r record;
  cutoff text := to_char(date_trunc('month', now() AT TIME ZONE 'UTC') - make_interval(months => p_keep_months), 'YYYYMM');
  dropped integer := 0;
BEGIN
  FOR r IN
    SELECT c.relname FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid
    WHERE i.inhparent = 'contact_events'::regclass AND c.relname ~ '^contact_events_\d{6}$'
  LOOP
    IF substring(r.relname FROM 16) < cutoff THEN
      EXECUTE format('DROP TABLE %I', r.relname);
      dropped := dropped + 1;
    END IF;
  END LOOP;
  RETURN dropped;
END $$;
REVOKE ALL ON FUNCTION app_drop_old_contact_event_partitions(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_drop_old_contact_event_partitions(integer) TO veyra_marketing_app;

SELECT app_ensure_contact_event_partitions(2, 3);

-- Outbox events that a consumer has not processed yet, across organizations (ids, types and payloads
-- only), oldest first. The consumer records what it processed in outbox_consumptions, inside each
-- organization's own transaction. Looks back 7 days: older events are not projected.
CREATE INDEX outbox_events_occurred_idx ON outbox_events (occurred_at);
CREATE FUNCTION app_outbox_pending(p_consumer text, p_since timestamptz, p_limit integer)
RETURNS TABLE (id uuid, organization_id uuid, event_type text, subject_type text, subject_id uuid, actor_type text, payload jsonb, occurred_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT e.id, e.organization_id, e.event_type, e.subject_type, e.subject_id, e.actor_type, e.payload, e.occurred_at
  FROM outbox_events e
  WHERE e.occurred_at >= p_since
    AND NOT EXISTS (SELECT 1 FROM outbox_consumptions c WHERE c.event_id = e.id AND c.consumer = p_consumer)
  ORDER BY e.occurred_at, e.id
  LIMIT p_limit
$$;
REVOKE ALL ON FUNCTION app_outbox_pending(text, timestamptz, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_outbox_pending(text, timestamptz, integer) TO veyra_marketing_app;
