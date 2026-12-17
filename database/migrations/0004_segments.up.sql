-- 0004 segments (Phase 2, slice 2c; segmentation module).
--
-- A segment is a saved rule over contacts. Its rules are kept as versions (the history of what the
-- segment meant), and membership is materialised in segment_memberships by the worker, so campaigns
-- and journeys read a stable set and entered/exited events can be recorded.

CREATE TABLE segments (
  id                 uuid PRIMARY KEY,
  organization_id    uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  -- null = shared by every brand (like lists).
  brand_id           uuid,
  name               text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 120),
  description        text CHECK (char_length(description) <= 1000),
  rules              jsonb NOT NULL CHECK (jsonb_typeof(rules) = 'object'),
  version            integer NOT NULL DEFAULT 1,
  -- Rules that depend on the current time ("in the last 30 days") need scheduled refreshes.
  time_based         boolean NOT NULL DEFAULT false,
  member_count       integer NOT NULL DEFAULT 0,
  refresh_status     text NOT NULL DEFAULT 'pending' CHECK (refresh_status IN ('pending', 'refreshing', 'ready', 'failed')),
  last_refreshed_at  timestamptz,
  refresh_error      text CHECK (char_length(refresh_error) <= 1000),
  archived_at        timestamptz,
  created_by         uuid,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, brand_id) REFERENCES brands (organization_id, id)
);
CREATE TRIGGER segments_updated_at BEFORE UPDATE ON segments FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE UNIQUE INDEX segments_org_name_key ON segments (organization_id, lower(name)) WHERE archived_at IS NULL;

CREATE TABLE segment_versions (
  organization_id  uuid NOT NULL,
  segment_id       uuid NOT NULL,
  version          integer NOT NULL,
  rules            jsonb NOT NULL,
  created_by       uuid,
  created_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, segment_id, version),
  FOREIGN KEY (organization_id, segment_id) REFERENCES segments (organization_id, id) ON DELETE CASCADE
);

CREATE TABLE segment_memberships (
  organization_id  uuid NOT NULL,
  segment_id       uuid NOT NULL,
  contact_id       uuid NOT NULL,
  entered_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, segment_id, contact_id),
  FOREIGN KEY (organization_id, segment_id) REFERENCES segments (organization_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organization_id, contact_id) REFERENCES contacts (organization_id, id) ON DELETE CASCADE
);
CREATE INDEX segment_memberships_contact_idx ON segment_memberships (organization_id, contact_id);

-- One row per refresh: what changed and how long it took (operations and support).
CREATE TABLE segment_refreshes (
  id               uuid PRIMARY KEY,
  organization_id  uuid NOT NULL,
  segment_id       uuid NOT NULL,
  version          integer NOT NULL,
  trigger          text NOT NULL CHECK (trigger IN ('saved', 'manual', 'scheduled')),
  status           text NOT NULL CHECK (status IN ('completed', 'failed')),
  entered          integer NOT NULL DEFAULT 0,
  exited           integer NOT NULL DEFAULT 0,
  member_count     integer NOT NULL DEFAULT 0,
  duration_ms      integer NOT NULL DEFAULT 0,
  error            text CHECK (char_length(error) <= 1000),
  created_at       timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organization_id, segment_id) REFERENCES segments (organization_id, id) ON DELETE CASCADE
);
CREATE INDEX segment_refreshes_segment_idx ON segment_refreshes (organization_id, segment_id, created_at DESC);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['segments', 'segment_versions', 'segment_memberships', 'segment_refreshes']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (organization_id = app_current_org()) WITH CHECK (organization_id = app_current_org())', t);
    EXECUTE format('CREATE POLICY owner_access ON %I TO %I USING (true) WITH CHECK (true)', t, current_user);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO veyra_marketing_app', t);
  END LOOP;
END $$;

-- Active segments across tenants (ids only) for the scheduled refresh: every segment whose rules
-- depend on time, or that has not been refreshed since p_before.
CREATE FUNCTION app_segments_due(p_before timestamptz, p_limit integer)
RETURNS TABLE (id uuid, organization_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT id, organization_id FROM segments
  WHERE archived_at IS NULL AND (time_based OR last_refreshed_at IS NULL OR last_refreshed_at < p_before)
  ORDER BY last_refreshed_at NULLS FIRST LIMIT p_limit
$$;
REVOKE ALL ON FUNCTION app_segments_due(timestamptz, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_segments_due(timestamptz, integer) TO veyra_marketing_app;
