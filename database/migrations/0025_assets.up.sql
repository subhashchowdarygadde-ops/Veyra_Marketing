-- 0025 asset library (Phase 6, Content Studio; content module).
--
-- Uploaded images and documents (files with purpose "asset", platform module) get a place in the
-- library: a folder, a display name, alternative text, tags and, for images, their size in pixels.
-- Folders belong to one brand or are shared (brand_id null), like the files in them.

CREATE TABLE asset_folders (
  id               uuid PRIMARY KEY,
  organization_id  uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  brand_id         uuid,
  parent_id        uuid,
  name             text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
  created_by       uuid,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, brand_id) REFERENCES brands (organization_id, id),
  FOREIGN KEY (organization_id, parent_id) REFERENCES asset_folders (organization_id, id) ON DELETE CASCADE
);
CREATE TRIGGER asset_folders_updated_at BEFORE UPDATE ON asset_folders FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE UNIQUE INDEX asset_folders_name_key
  ON asset_folders (organization_id, COALESCE(parent_id, '00000000-0000-0000-0000-000000000000'::uuid), lower(name));

CREATE TABLE assets (
  file_id          uuid PRIMARY KEY,
  organization_id  uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  folder_id        uuid,
  name             text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 200),
  alt_text         text NOT NULL DEFAULT '' CHECK (char_length(alt_text) <= 300),
  tags             text[] NOT NULL DEFAULT '{}' CHECK (cardinality(tags) <= 20),
  width            integer CHECK (width > 0),
  height           integer CHECK (height > 0),
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organization_id, folder_id) REFERENCES asset_folders (organization_id, id) ON DELETE SET NULL (folder_id)
);
ALTER TABLE assets ADD CONSTRAINT assets_file_fkey FOREIGN KEY (file_id) REFERENCES files (id) ON DELETE CASCADE;
CREATE TRIGGER assets_updated_at BEFORE UPDATE ON assets FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE INDEX assets_folder_idx ON assets (organization_id, folder_id);
CREATE INDEX assets_tags_idx ON assets USING gin (tags);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['asset_folders', 'assets'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (organization_id = app_current_org()) WITH CHECK (organization_id = app_current_org())', t);
    EXECUTE format('CREATE POLICY owner_access ON %I TO %I USING (true) WITH CHECK (true)', t, current_user);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO veyra_marketing_app', t);
  END LOOP;
END $$;
