-- 0013 reporting (Phase 3, slice 3d part 1): the campaign report (ANL-01, ANL-02). Reports read a
-- rollup, never the messages themselves: messaging recomputes a source's row a minute after its
-- messages change, and on demand when a report finds it out of date.

CREATE TABLE source_metrics (
  organization_id  uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  source_type      text NOT NULL CHECK (source_type IN ('campaign', 'journey')),
  source_id        uuid NOT NULL,
  messages         integer NOT NULL DEFAULT 0,
  accepted         integer NOT NULL DEFAULT 0,
  delivered        integer NOT NULL DEFAULT 0,
  deferred         integer NOT NULL DEFAULT 0,
  bounced_soft     integer NOT NULL DEFAULT 0,
  bounced_hard     integer NOT NULL DEFAULT 0,
  complained       integer NOT NULL DEFAULT 0,
  rejected         integer NOT NULL DEFAULT 0,
  failed           integer NOT NULL DEFAULT 0,
  opened           integer NOT NULL DEFAULT 0,
  clicked          integer NOT NULL DEFAULT 0,
  clicks           integer NOT NULL DEFAULT 0,
  -- By day in the organization's time zone, by recipient domain (top 20) and by link (top 50).
  by_day           jsonb NOT NULL DEFAULT '[]'::jsonb,
  by_domain        jsonb NOT NULL DEFAULT '[]'::jsonb,
  by_link          jsonb NOT NULL DEFAULT '[]'::jsonb,
  computed_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, source_type, source_id)
);

ALTER TABLE source_metrics ENABLE ROW LEVEL SECURITY;
ALTER TABLE source_metrics FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON source_metrics USING (organization_id = app_current_org()) WITH CHECK (organization_id = app_current_org());
DO $$ BEGIN EXECUTE format('CREATE POLICY owner_access ON source_metrics TO %I USING (true) WITH CHECK (true)', current_user); END $$;
GRANT SELECT, INSERT, UPDATE, DELETE ON source_metrics TO veyra_marketing_app;

-- Unsubscribes by campaign (consent ledger rows that name their source).
CREATE INDEX consent_records_source_idx ON consent_records (organization_id, source_ref) WHERE source_ref IS NOT NULL;
