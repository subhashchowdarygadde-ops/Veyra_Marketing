-- 0028 conversions (Phase 7, ANL-05; analytics module): outcomes such as a won deal or a purchase,
-- sent by another system (VEYRA Sales, a shop, a CRM) through the API, with the campaign or journey
-- email clicked first and last in the 30 days before (first-touch and last-touch attribution).

CREATE TABLE conversions (
  id                     uuid PRIMARY KEY,
  organization_id        uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  contact_id             uuid,
  brand_id               uuid,
  name                   text NOT NULL CHECK (name ~ '^[a-z][a-z0-9_.]{0,79}$'),
  value                  numeric(14, 2) CHECK (value >= 0),
  currency               char(3) CHECK (currency ~ '^[A-Z]{3}$'),
  occurred_at            timestamptz NOT NULL,
  source                 text NOT NULL CHECK (source ~ '^[a-z][a-z0-9_.-]{0,39}$'),
  external_id            text NOT NULL CHECK (char_length(external_id) BETWEEN 1 AND 200),
  first_touch_type       text CHECK (first_touch_type IN ('campaign', 'journey')),
  first_touch_id         uuid,
  last_touch_type        text CHECK (last_touch_type IN ('campaign', 'journey')),
  last_touch_id          uuid,
  recorded_by_api_key    uuid,
  created_at             timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, source, external_id),
  FOREIGN KEY (organization_id, contact_id) REFERENCES contacts (organization_id, id) ON DELETE SET NULL (contact_id),
  CHECK ((value IS NULL) = (currency IS NULL)),
  CHECK ((first_touch_type IS NULL) = (first_touch_id IS NULL)),
  CHECK ((last_touch_type IS NULL) = (last_touch_id IS NULL))
);
CREATE INDEX conversions_occurred_idx ON conversions (organization_id, occurred_at DESC, id DESC);
CREATE INDEX conversions_contact_idx ON conversions (organization_id, contact_id) WHERE contact_id IS NOT NULL;

ALTER TABLE conversions ENABLE ROW LEVEL SECURITY;
ALTER TABLE conversions FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON conversions USING (organization_id = app_current_org()) WITH CHECK (organization_id = app_current_org());
DO $$ BEGIN
  EXECUTE format('CREATE POLICY owner_access ON conversions TO %I USING (true) WITH CHECK (true)', current_user);
END $$;
GRANT SELECT, INSERT, UPDATE, DELETE ON conversions TO veyra_marketing_app;
