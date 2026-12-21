-- 0031 launch readiness (identity, organization and social modules).
--
-- 1. Legal acceptance records. A person accepts the Terms of Service and Privacy Policy when they
--    sign up; the person who creates an organization accepts the Data Processing Agreement for it.
--    Each record keeps the document's version, so a later version can ask again. The documents are
--    drafts until a lawyer approves them; the version says so.
-- 2. Social publishing lifecycle. A post is published per network through a provider adapter, and
--    is marked published only when the provider confirms it, with its publication id and response.

CREATE TABLE user_legal_acceptances (
  id           uuid PRIMARY KEY,
  user_id      uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  document     text NOT NULL CHECK (document IN ('terms', 'privacy')),
  version      text NOT NULL CHECK (char_length(version) BETWEEN 1 AND 40),
  accepted_at  timestamptz NOT NULL DEFAULT now(),
  ip_hash      text,
  user_agent   text CHECK (char_length(user_agent) <= 500),
  UNIQUE (user_id, document, version)
);

CREATE TABLE organization_agreements (
  id               uuid PRIMARY KEY,
  organization_id  uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  document         text NOT NULL CHECK (document IN ('dpa')),
  version          text NOT NULL CHECK (char_length(version) BETWEEN 1 AND 40),
  accepted_by      uuid NOT NULL,
  accepted_at      timestamptz NOT NULL DEFAULT now(),
  ip_hash          text,
  UNIQUE (organization_id, document, version)
);
ALTER TABLE organization_agreements ENABLE ROW LEVEL SECURITY;
ALTER TABLE organization_agreements FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON organization_agreements USING (organization_id = app_current_org()) WITH CHECK (organization_id = app_current_org());
DO $$ BEGIN
  EXECUTE format('CREATE POLICY owner_access ON organization_agreements TO %I USING (true) WITH CHECK (true)', current_user);
END $$;

ALTER TABLE social_posts ADD COLUMN publish_status text
  CHECK (publish_status IN ('scheduled', 'publishing', 'published', 'partially_published', 'failed'));

CREATE TABLE social_publications (
  id                 uuid PRIMARY KEY,
  organization_id    uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  post_id            uuid NOT NULL,
  network            text NOT NULL CHECK (network IN ('linkedin', 'facebook', 'instagram', 'x')),
  status             text NOT NULL CHECK (status IN ('scheduled', 'publishing', 'published', 'failed')),
  provider           text NOT NULL CHECK (char_length(provider) BETWEEN 1 AND 40),
  provider_post_id   text CHECK (char_length(provider_post_id) <= 200),
  provider_url       text CHECK (char_length(provider_url) <= 2000),
  provider_response  jsonb,
  error_code         text CHECK (char_length(error_code) <= 80),
  error_message      text CHECK (char_length(error_message) <= 1000),
  attempts           integer NOT NULL DEFAULT 0,
  scheduled_at       timestamptz NOT NULL,
  published_at       timestamptz,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (post_id, network),
  FOREIGN KEY (organization_id, post_id) REFERENCES social_posts (organization_id, id) ON DELETE CASCADE,
  -- Published only with the provider's confirmation.
  CHECK ((status = 'published') = (published_at IS NOT NULL AND provider_post_id IS NOT NULL)),
  CHECK (status <> 'failed' OR error_message IS NOT NULL)
);
CREATE TRIGGER social_publications_updated_at BEFORE UPDATE ON social_publications FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE INDEX social_publications_post_idx ON social_publications (organization_id, post_id);
ALTER TABLE social_publications ENABLE ROW LEVEL SECURITY;
ALTER TABLE social_publications FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON social_publications USING (organization_id = app_current_org()) WITH CHECK (organization_id = app_current_org());
DO $$ BEGIN
  EXECUTE format('CREATE POLICY owner_access ON social_publications TO %I USING (true) WITH CHECK (true)', current_user);
END $$;

GRANT SELECT, INSERT ON user_legal_acceptances TO veyra_marketing_app;
GRANT SELECT, INSERT ON organization_agreements TO veyra_marketing_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON social_publications TO veyra_marketing_app;
