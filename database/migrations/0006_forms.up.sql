-- 0006 forms, double opt-in and the preference centre (Phase 2, slice 2d part 2; forms module).
--
-- A form belongs to one brand. Publishing freezes its definition and settings as a version, so every
-- submission and every consent record points at exactly what the person saw. Public endpoints find a
-- form by its public key through a narrow SECURITY DEFINER function; everything else runs with the
-- form's organization as tenant.

-- People act for themselves on public pages (forms, confirmation, preference centre).
ALTER TABLE audit_logs DROP CONSTRAINT audit_logs_actor_type_check;
ALTER TABLE audit_logs ADD CONSTRAINT audit_logs_actor_type_check CHECK (actor_type IN ('user', 'api_key', 'system', 'contact'));

CREATE TABLE forms (
  id                 uuid PRIMARY KEY,
  organization_id    uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  brand_id           uuid NOT NULL,
  name               text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 120),
  status             text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'archived')),
  -- Public identifier in hosted URLs and embed snippets (not a secret).
  public_key         text NOT NULL UNIQUE CHECK (public_key ~ '^[A-Za-z0-9_-]{16,40}$'),
  -- The working copy, edited in the builder.
  definition         jsonb NOT NULL CHECK (jsonb_typeof(definition) = 'object'),
  settings           jsonb NOT NULL CHECK (jsonb_typeof(settings) = 'object'),
  version            integer NOT NULL DEFAULT 1,
  published_version  integer,
  -- Unpublished changes since the last publish.
  has_changes        boolean NOT NULL DEFAULT true,
  submission_count   integer NOT NULL DEFAULT 0,
  view_count         integer NOT NULL DEFAULT 0,
  created_by         uuid,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, brand_id) REFERENCES brands (organization_id, id)
);
CREATE TRIGGER forms_updated_at BEFORE UPDATE ON forms FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE UNIQUE INDEX forms_org_name_key ON forms (organization_id, brand_id, lower(name)) WHERE status <> 'archived';

-- What was published, frozen (definition, settings and consent wording).
CREATE TABLE form_versions (
  organization_id  uuid NOT NULL,
  form_id          uuid NOT NULL,
  version          integer NOT NULL,
  definition       jsonb NOT NULL,
  settings         jsonb NOT NULL,
  published_by     uuid,
  published_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, form_id, version),
  FOREIGN KEY (organization_id, form_id) REFERENCES forms (organization_id, id) ON DELETE CASCADE
);

CREATE TABLE form_submissions (
  id               uuid PRIMARY KEY,
  organization_id  uuid NOT NULL,
  form_id          uuid NOT NULL,
  form_version     integer NOT NULL,
  -- null for spam (no contact is created) and after erasure.
  contact_id       uuid,
  status           text NOT NULL CHECK (status IN ('accepted', 'pending_confirmation', 'confirmed', 'spam')),
  -- The submitted values (personal data; cleared after the retention period, kept on the contact).
  data             jsonb CHECK (jsonb_typeof(data) = 'object'),
  utm              jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(utm) = 'object'),
  page_url         text CHECK (char_length(page_url) <= 2000),
  ip_hash          bytea,
  user_agent       text CHECK (char_length(user_agent) <= 500),
  spam_reason      text,
  created_at       timestamptz NOT NULL DEFAULT now(),
  confirmed_at     timestamptz,
  FOREIGN KEY (organization_id, form_id) REFERENCES forms (organization_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organization_id, contact_id) REFERENCES contacts (organization_id, id) ON DELETE SET NULL (contact_id)
);
CREATE INDEX form_submissions_form_idx ON form_submissions (organization_id, form_id, created_at DESC, id DESC);
CREATE INDEX form_submissions_contact_idx ON form_submissions (organization_id, contact_id) WHERE contact_id IS NOT NULL;

ALTER TABLE form_submissions ADD CONSTRAINT form_submissions_org_id_key UNIQUE (organization_id, id);

-- Double opt-in: one token per submission that needs confirming; only the hash is stored.
CREATE TABLE double_opt_in_tokens (
  id               uuid PRIMARY KEY,
  organization_id  uuid NOT NULL,
  submission_id    uuid NOT NULL,
  contact_id       uuid NOT NULL,
  token_hash       bytea NOT NULL UNIQUE,
  -- What the person ticked: [{ channel, topic_id, consent_text }].
  consents         jsonb NOT NULL CHECK (jsonb_typeof(consents) = 'array'),
  expires_at       timestamptz NOT NULL,
  confirmed_at     timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organization_id, submission_id) REFERENCES form_submissions (organization_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organization_id, contact_id) REFERENCES contacts (organization_id, id) ON DELETE CASCADE
);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['forms', 'form_versions', 'form_submissions', 'double_opt_in_tokens']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (organization_id = app_current_org()) WITH CHECK (organization_id = app_current_org())', t);
    EXECUTE format('CREATE POLICY owner_access ON %I TO %I USING (true) WITH CHECK (true)', t, current_user);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO veyra_marketing_app', t);
  END LOOP;
END $$;

-- Public endpoints: the organization and id of a form by its public key (any status; the caller
-- checks that it is published).
CREATE FUNCTION app_find_form(p_key text)
RETURNS TABLE (id uuid, organization_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT id, organization_id FROM forms WHERE public_key = p_key
$$;
REVOKE ALL ON FUNCTION app_find_form(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_find_form(text) TO veyra_marketing_app;

CREATE FUNCTION app_find_double_opt_in(p_hash bytea)
RETURNS TABLE (id uuid, organization_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT id, organization_id FROM double_opt_in_tokens WHERE token_hash = p_hash
$$;
REVOKE ALL ON FUNCTION app_find_double_opt_in(bytea) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_find_double_opt_in(bytea) TO veyra_marketing_app;

-- forms.read is new: every system role reads forms (the code's default roles give it to all of them).
INSERT INTO role_permissions (organization_id, role_id, permission)
SELECT organization_id, id, 'forms.read' FROM roles WHERE system_key IS NOT NULL
ON CONFLICT DO NOTHING;
