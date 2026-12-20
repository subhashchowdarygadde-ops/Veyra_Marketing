-- 0016 link checks (Phase 3, slice 3d part 5): whether the links in a campaign's content can be
-- reached (CMP-04 readiness warnings). One row per organization and address, reused for 24 hours.

CREATE TABLE link_checks (
  organization_id  uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  url_hash         bytea NOT NULL,
  url              text NOT NULL CHECK (char_length(url) <= 2048),
  result           text NOT NULL CHECK (result IN ('ok', 'broken', 'unverified')),
  status           integer,
  final_url        text CHECK (char_length(final_url) <= 2048),
  error            text,
  checked_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, url_hash)
);

ALTER TABLE link_checks ENABLE ROW LEVEL SECURITY;
ALTER TABLE link_checks FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON link_checks USING (organization_id = app_current_org()) WITH CHECK (organization_id = app_current_org());
DO $$ BEGIN EXECUTE format('CREATE POLICY owner_access ON link_checks TO %I USING (true) WITH CHECK (true)', current_user); END $$;
GRANT SELECT, INSERT, UPDATE, DELETE ON link_checks TO veyra_marketing_app;
