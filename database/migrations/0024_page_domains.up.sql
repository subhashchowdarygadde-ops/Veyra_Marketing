-- 0024 custom domains for landing pages (Phase 5, slice 5c; content module).
--
-- An organization proves it controls a host name with a TXT record (_veyra-pages.<host>), then
-- points the host at the pages service with a CNAME. A verified host belongs to one organization
-- only; pages that use it are served at https://<host>/<page address>. Certificates are issued by
-- the hosting layer (managed TLS, infrastructure), not here.

CREATE TABLE page_domains (
  id                  uuid PRIMARY KEY,
  organization_id     uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  hostname            text NOT NULL CHECK (
                        char_length(hostname) <= 253
                        AND hostname ~ '^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$'),
  verification_token  text NOT NULL CHECK (verification_token ~ '^[A-Za-z0-9_-]{20,64}$'),
  status              text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'verified')),
  verified_at         timestamptz,
  last_checked_at     timestamptz,
  last_error          text CHECK (char_length(last_error) <= 500),
  created_by          uuid,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, id),
  CHECK ((status = 'verified') = (verified_at IS NOT NULL))
);
CREATE TRIGGER page_domains_updated_at BEFORE UPDATE ON page_domains FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE UNIQUE INDEX page_domains_org_host_key ON page_domains (organization_id, hostname);
-- A host serves one organization's pages: only one verified claim across all organizations.
CREATE UNIQUE INDEX page_domains_verified_host_key ON page_domains (hostname) WHERE status = 'verified';

ALTER TABLE page_domains ENABLE ROW LEVEL SECURITY;
ALTER TABLE page_domains FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON page_domains USING (organization_id = app_current_org()) WITH CHECK (organization_id = app_current_org());
DO $$ BEGIN
  EXECUTE format('CREATE POLICY owner_access ON page_domains TO %I USING (true) WITH CHECK (true)', current_user);
END $$;
GRANT SELECT, INSERT, UPDATE, DELETE ON page_domains TO veyra_marketing_app;

ALTER TABLE landing_pages ADD COLUMN domain_id uuid;
ALTER TABLE landing_pages ADD CONSTRAINT landing_pages_domain_fkey
  FOREIGN KEY (organization_id, domain_id) REFERENCES page_domains (organization_id, id) ON DELETE SET NULL (domain_id);
CREATE INDEX landing_pages_domain_idx ON landing_pages (domain_id) WHERE domain_id IS NOT NULL;

-- The public route for a custom host: the live page with that address on that verified host.
CREATE FUNCTION app_find_domain_page(p_host text, p_page_slug text)
RETURNS TABLE (organization_id uuid, org_slug text, page_id uuid, version_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT p.organization_id, o.slug, p.id, p.published_version_id
  FROM page_domains d
  JOIN landing_pages p ON p.domain_id = d.id AND p.organization_id = d.organization_id
  JOIN organizations o ON o.id = p.organization_id
  WHERE d.hostname = p_host AND d.status = 'verified' AND p.slug = p_page_slug
    AND p.status = 'published' AND p.published_version_id IS NOT NULL
$$;
REVOKE ALL ON FUNCTION app_find_domain_page(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_find_domain_page(text, text) TO veyra_marketing_app;
