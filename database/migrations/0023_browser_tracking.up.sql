-- 0023 browser tracking (Phase 5, slice 5b part 2; tracking module).
--
-- A tracking site is one of the customer's websites: a public key for the snippet (not a secret),
-- the origins allowed to send events with it, and its consent mode. With "opt_in" the snippet sends
-- nothing until the site's own consent banner says yes, and the API refuses events without that
-- consent flag; with "opt_out" (only where the customer's law allows it) the snippet sends until the
-- visitor says no. Browsers that send Global Privacy Control are never tracked.

CREATE TABLE tracking_sites (
  id               uuid PRIMARY KEY,
  organization_id  uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name             text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 120),
  public_key       text NOT NULL UNIQUE CHECK (public_key ~ '^vms_[A-Za-z0-9_-]{20,40}$'),
  allowed_origins  text[] NOT NULL CHECK (cardinality(allowed_origins) BETWEEN 1 AND 20),
  consent_mode     text NOT NULL DEFAULT 'opt_in' CHECK (consent_mode IN ('opt_in', 'opt_out')),
  status           text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
  event_count      bigint NOT NULL DEFAULT 0,
  last_event_at    timestamptz,
  created_by       uuid,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, id)
);
CREATE TRIGGER tracking_sites_updated_at BEFORE UPDATE ON tracking_sites FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE UNIQUE INDEX tracking_sites_name_key ON tracking_sites (organization_id, lower(name));

ALTER TABLE tracking_sites ENABLE ROW LEVEL SECURITY;
ALTER TABLE tracking_sites FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON tracking_sites USING (organization_id = app_current_org()) WITH CHECK (organization_id = app_current_org());
DO $$ BEGIN
  EXECUTE format('CREATE POLICY owner_access ON tracking_sites TO %I USING (true) WITH CHECK (true)', current_user);
END $$;
GRANT SELECT, INSERT, UPDATE, DELETE ON tracking_sites TO veyra_marketing_app;

-- Events from the snippet are recorded with source "browser".
ALTER TABLE contact_events DROP CONSTRAINT contact_events_source_check;
ALTER TABLE contact_events ADD CONSTRAINT contact_events_source_check CHECK (source IN ('api', 'outbox', 'browser'));
ALTER TABLE event_definitions DROP CONSTRAINT event_definitions_source_check;
ALTER TABLE event_definitions ADD CONSTRAINT event_definitions_source_check CHECK (source IN ('api', 'outbox', 'browser'));

-- The public collect endpoint: the site behind a snippet key. Ids and settings only.
CREATE FUNCTION app_find_tracking_site(p_key text)
RETURNS TABLE (id uuid, organization_id uuid, allowed_origins text[], consent_mode text, status text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT id, organization_id, allowed_origins, consent_mode, status FROM tracking_sites WHERE public_key = p_key
$$;
REVOKE ALL ON FUNCTION app_find_tracking_site(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_find_tracking_site(text) TO veyra_marketing_app;
