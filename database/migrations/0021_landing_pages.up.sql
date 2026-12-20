-- 0021 landing pages (Phase 5, slice 5a; content module). LP-01.
--
-- A landing page belongs to one brand and is built from the same block document as emails. Its
-- working copy is edited freely; publishing renders it once and freezes the result as a version, so
-- what visitors see changes only when someone publishes. Pages are served on the platform's pages
-- address under the organization's slug: /p/<organization slug>/<page slug>. Public requests find
-- the published version through a narrow SECURITY DEFINER function.

CREATE TABLE landing_pages (
  id                   uuid PRIMARY KEY,
  organization_id      uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  brand_id             uuid NOT NULL,
  name                 text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 120),
  slug                 text NOT NULL CHECK (slug ~ '^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$'),
  status               text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'unpublished', 'archived')),
  -- Search and sharing.
  title                text NOT NULL DEFAULT '' CHECK (char_length(title) <= 70),
  description          text NOT NULL DEFAULT '' CHECK (char_length(description) <= 300),
  og_image_file_id     uuid,
  canonical_url        text CHECK (canonical_url IS NULL OR canonical_url ~ '^https://'),
  noindex              boolean NOT NULL DEFAULT false,
  -- The working copy.
  document             jsonb NOT NULL CHECK (jsonb_typeof(document) = 'object'),
  issue_count          integer NOT NULL DEFAULT 0,
  version              integer NOT NULL DEFAULT 1,
  published_version_id uuid,
  published_at         timestamptz,
  has_changes          boolean NOT NULL DEFAULT true,
  created_by           uuid,
  updated_by           uuid,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, brand_id) REFERENCES brands (organization_id, id)
);
CREATE TRIGGER landing_pages_updated_at BEFORE UPDATE ON landing_pages FOR EACH ROW EXECUTE FUNCTION set_updated_at();
-- A slug is the page's address: one live page per slug in an organization.
CREATE UNIQUE INDEX landing_pages_slug_key ON landing_pages (organization_id, slug) WHERE status <> 'archived';
CREATE INDEX landing_pages_updated_idx ON landing_pages (organization_id, updated_at DESC);

-- What was published, frozen: the document, the search fields and the rendered HTML.
CREATE TABLE landing_page_versions (
  id               uuid PRIMARY KEY,
  organization_id  uuid NOT NULL,
  page_id          uuid NOT NULL,
  number           integer NOT NULL CHECK (number >= 1),
  document         jsonb NOT NULL,
  title            text NOT NULL,
  description      text NOT NULL,
  og_image_url     text,
  canonical_url    text,
  noindex          boolean NOT NULL,
  html             text NOT NULL,
  form_keys        text[] NOT NULL DEFAULT '{}',
  published_by     uuid,
  published_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (page_id, number),
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, page_id) REFERENCES landing_pages (organization_id, id) ON DELETE CASCADE
);
ALTER TABLE landing_pages
  ADD CONSTRAINT landing_pages_published_version_fk
  FOREIGN KEY (organization_id, published_version_id) REFERENCES landing_page_versions (organization_id, id);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['landing_pages', 'landing_page_versions']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (organization_id = app_current_org()) WITH CHECK (organization_id = app_current_org())', t);
    EXECUTE format('CREATE POLICY owner_access ON %I TO %I USING (true) WITH CHECK (true)', t, current_user);
  END LOOP;
END $$;
GRANT SELECT, INSERT, UPDATE, DELETE ON landing_pages TO veyra_marketing_app;
-- Published versions are never changed.
GRANT SELECT, INSERT ON landing_page_versions TO veyra_marketing_app;

-- Public pages: the organization and published version of a live page by its address. Ids only.
CREATE FUNCTION app_find_published_page(p_org_slug text, p_page_slug text)
RETURNS TABLE (organization_id uuid, page_id uuid, version_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT p.organization_id, p.id, p.published_version_id
  FROM landing_pages p JOIN organizations o ON o.id = p.organization_id
  WHERE o.slug = p_org_slug AND p.slug = p_page_slug AND p.status = 'published'
    AND p.published_version_id IS NOT NULL
$$;
REVOKE ALL ON FUNCTION app_find_published_page(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_find_published_page(text, text) TO veyra_marketing_app;
