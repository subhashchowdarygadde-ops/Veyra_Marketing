-- 0008 email content (Phase 3, slice 3a; content module): brand kit basics, email templates and saved
-- sections. Documents follow the block model in packages/content-model (ADR-0009).

-- Brand kit basics: logo, colours and font, merged with defaults in code (organization module).
ALTER TABLE brands ADD COLUMN kit jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(kit) = 'object');

CREATE TABLE email_templates (
  id               uuid PRIMARY KEY,
  organization_id  uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  brand_id         uuid NOT NULL,
  name             text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 120),
  subject          text NOT NULL DEFAULT '' CHECK (char_length(subject) <= 200),
  preheader        text NOT NULL DEFAULT '' CHECK (char_length(preheader) <= 200),
  document         jsonb NOT NULL CHECK (jsonb_typeof(document) = 'object'),
  -- Problems found when it was last saved (bad links, unknown variables...); 0 = ready to use.
  issue_count      integer NOT NULL DEFAULT 0,
  version          integer NOT NULL DEFAULT 1,
  archived_at      timestamptz,
  created_by       uuid,
  updated_by       uuid,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, brand_id) REFERENCES brands (organization_id, id)
);
CREATE TRIGGER email_templates_updated_at BEFORE UPDATE ON email_templates FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE UNIQUE INDEX email_templates_name_key ON email_templates (organization_id, brand_id, lower(name)) WHERE archived_at IS NULL;
CREATE INDEX email_templates_updated_idx ON email_templates (organization_id, updated_at DESC);

-- A section (with its columns and blocks) saved to reuse in other emails of the same brand.
CREATE TABLE saved_sections (
  id               uuid PRIMARY KEY,
  organization_id  uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  brand_id         uuid NOT NULL,
  name             text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 120),
  section          jsonb NOT NULL CHECK (jsonb_typeof(section) = 'object'),
  created_by       uuid,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, brand_id) REFERENCES brands (organization_id, id)
);
CREATE TRIGGER saved_sections_updated_at BEFORE UPDATE ON saved_sections FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE UNIQUE INDEX saved_sections_name_key ON saved_sections (organization_id, brand_id, lower(name));

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['email_templates', 'saved_sections']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (organization_id = app_current_org()) WITH CHECK (organization_id = app_current_org())', t);
    EXECUTE format('CREATE POLICY owner_access ON %I TO %I USING (true) WITH CHECK (true)', t, current_user);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO veyra_marketing_app', t);
  END LOOP;
END $$;

-- Images in emails are fetched by mail clients without signing in: the public image route finds a
-- file's organization by id (it checks a signature first, and that the file is an uploaded image).
CREATE FUNCTION app_find_file(p_id uuid)
RETURNS TABLE (id uuid, organization_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT id, organization_id FROM files WHERE id = p_id
$$;
REVOKE ALL ON FUNCTION app_find_file(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_find_file(uuid) TO veyra_marketing_app;
