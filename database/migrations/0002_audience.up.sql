-- 0002 audience and consent (Phase 2, slice 2a): contacts and their identifiers, custom fields, tags,
-- lists, saved contact views (audience module); subscription topics, the append-only consent ledger,
-- current subscription state and suppressions (consent module).
--
-- Audience data is organization-wide (DATABASE_SCHEMA.md §4): contacts, consent and suppressions
-- have no brand. Lists are brand-optional (null = shared); subscription topics belong to one brand.
-- Child tables reference contacts through (organization_id, contact_id), so a row can never point at
-- another organization's contact even if application code is wrong.

CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- =================================================================== audience
CREATE TABLE contacts (
  id               uuid PRIMARY KEY,
  organization_id  uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  first_name       text CHECK (char_length(first_name) <= 100),
  last_name        text CHECK (char_length(last_name) <= 100),
  company_name     text CHECK (char_length(company_name) <= 200),
  job_title        text CHECK (char_length(job_title) <= 200),
  -- Primary identifiers, denormalised from contact_identifiers for display and search.
  primary_email    citext CHECK (char_length(primary_email) <= 254),
  primary_phone    text CHECK (primary_phone ~ '^\+[1-9][0-9]{6,14}$'),
  external_id      text CHECK (char_length(external_id) <= 200),
  country          char(2) CHECK (country ~ '^[A-Z]{2}$'),
  region           text CHECK (char_length(region) <= 120),
  city             text CHECK (char_length(city) <= 120),
  locale           text CHECK (char_length(locale) <= 35),
  time_zone        text CHECK (char_length(time_zone) <= 64),
  audience_type    text CHECK (audience_type IN ('b2b', 'b2c')),
  lifecycle_stage  text NOT NULL DEFAULT 'subscriber' CHECK (lifecycle_stage IN
                     ('subscriber', 'lead', 'marketing_qualified', 'sales_qualified', 'opportunity', 'customer',
                      'evangelist', 'other')),
  source           text NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'import', 'api', 'form', 'integration')),
  source_ref       text CHECK (char_length(source_ref) <= 200),
  acquired_at      timestamptz NOT NULL DEFAULT now(),
  -- Custom field values keyed by custom_field_definitions.key; validated by the application.
  attributes       jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(attributes) = 'object'),
  last_activity_at timestamptz,
  version          integer NOT NULL DEFAULT 1,
  created_by       uuid,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, id),
  CHECK (primary_email IS NOT NULL OR primary_phone IS NOT NULL OR external_id IS NOT NULL)
);
CREATE TRIGGER contacts_updated_at BEFORE UPDATE ON contacts FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE INDEX contacts_org_created_idx ON contacts (organization_id, created_at DESC, id DESC);
CREATE INDEX contacts_org_lifecycle_idx ON contacts (organization_id, lifecycle_stage);
CREATE INDEX contacts_email_trgm_idx ON contacts USING gin ((primary_email::text) gin_trgm_ops);
CREATE INDEX contacts_name_trgm_idx ON contacts
  USING gin ((coalesce(first_name, '') || ' ' || coalesce(last_name, '')) gin_trgm_ops);
CREATE INDEX contacts_company_trgm_idx ON contacts USING gin (company_name gin_trgm_ops);

-- Every way to recognise a contact. One value belongs to at most one contact per organization,
-- which is what de-duplication on import, forms and the API relies on.
CREATE TABLE contact_identifiers (
  id               uuid PRIMARY KEY,
  organization_id  uuid NOT NULL,
  contact_id       uuid NOT NULL,
  type             text NOT NULL CHECK (type IN ('email', 'phone', 'external_id')),
  value_normalised text NOT NULL CHECK (char_length(value_normalised) BETWEEN 1 AND 254),
  is_primary       boolean NOT NULL DEFAULT true,
  verified_at      timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organization_id, contact_id) REFERENCES contacts (organization_id, id) ON DELETE CASCADE,
  UNIQUE (organization_id, type, value_normalised)
);
CREATE INDEX contact_identifiers_contact_idx ON contact_identifiers (organization_id, contact_id);

CREATE TABLE custom_field_definitions (
  id               uuid PRIMARY KEY,
  organization_id  uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  key              text NOT NULL CHECK (key ~ '^[a-z][a-z0-9_]{0,49}$'),
  label            text NOT NULL CHECK (char_length(label) BETWEEN 1 AND 100),
  description      text CHECK (char_length(description) <= 500),
  data_type        text NOT NULL CHECK (data_type IN ('text', 'number', 'date', 'datetime', 'boolean', 'url',
                                                      'single_select', 'multi_select')),
  -- [{ "value": "gold", "label": "Gold" }] for select types.
  options          jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(options) = 'array'),
  segmentable      boolean NOT NULL DEFAULT true,
  archived_at      timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, key)
);
CREATE TRIGGER custom_field_definitions_updated_at BEFORE UPDATE ON custom_field_definitions
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE tags (
  id               uuid PRIMARY KEY,
  organization_id  uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name             text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
  color            text CHECK (color ~ '^#[0-9a-fA-F]{6}$'),
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, id)
);
CREATE UNIQUE INDEX tags_org_name_key ON tags (organization_id, lower(name));

CREATE TABLE contact_tags (
  organization_id  uuid NOT NULL,
  contact_id       uuid NOT NULL,
  tag_id           uuid NOT NULL,
  source           text NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'import', 'api', 'form', 'journey')),
  added_at         timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, contact_id, tag_id),
  FOREIGN KEY (organization_id, contact_id) REFERENCES contacts (organization_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organization_id, tag_id) REFERENCES tags (organization_id, id) ON DELETE CASCADE
);
CREATE INDEX contact_tags_tag_idx ON contact_tags (organization_id, tag_id, contact_id);

-- Static lists. brand_id null = shared by every brand (ADR-0012).
CREATE TABLE lists (
  id               uuid PRIMARY KEY,
  organization_id  uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  brand_id         uuid,
  name             text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 120),
  description      text CHECK (char_length(description) <= 1000),
  archived_at      timestamptz,
  created_by       uuid,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, brand_id) REFERENCES brands (organization_id, id)
);
CREATE TRIGGER lists_updated_at BEFORE UPDATE ON lists FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE UNIQUE INDEX lists_org_name_key ON lists (organization_id, lower(name)) WHERE archived_at IS NULL;
CREATE INDEX lists_org_brand_idx ON lists (organization_id, brand_id);

CREATE TABLE list_memberships (
  organization_id  uuid NOT NULL,
  list_id          uuid NOT NULL,
  contact_id       uuid NOT NULL,
  source           text NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'import', 'api', 'form', 'journey')),
  added_at         timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, list_id, contact_id),
  FOREIGN KEY (organization_id, list_id) REFERENCES lists (organization_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organization_id, contact_id) REFERENCES contacts (organization_id, id) ON DELETE CASCADE
);
CREATE INDEX list_memberships_contact_idx ON list_memberships (organization_id, contact_id);
CREATE INDEX list_memberships_list_added_idx ON list_memberships (organization_id, list_id, added_at DESC, contact_id);

-- Saved searches on the contacts screen. Private to their creator unless shared.
CREATE TABLE contact_views (
  id               uuid PRIMARY KEY,
  organization_id  uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  owner_member_id  uuid NOT NULL,
  name             text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
  filters          jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(filters) = 'object'),
  shared           boolean NOT NULL DEFAULT false,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (owner_member_id) REFERENCES organization_members (id) ON DELETE CASCADE
);
CREATE TRIGGER contact_views_updated_at BEFORE UPDATE ON contact_views FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE INDEX contact_views_org_idx ON contact_views (organization_id, owner_member_id);

-- =================================================================== consent
-- Topics people subscribe to (newsletter, product news...). Each belongs to one brand.
CREATE TABLE subscription_topics (
  id               uuid PRIMARY KEY,
  organization_id  uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  brand_id         uuid NOT NULL,
  channel          text NOT NULL DEFAULT 'email' CHECK (channel IN ('email', 'sms', 'whatsapp')),
  name             text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 120),
  description      text CHECK (char_length(description) <= 500),
  -- New opt-ins to the channel also subscribe to this topic.
  default_for_new  boolean NOT NULL DEFAULT false,
  archived_at      timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, brand_id) REFERENCES brands (organization_id, id)
);
CREATE TRIGGER subscription_topics_updated_at BEFORE UPDATE ON subscription_topics
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE UNIQUE INDEX subscription_topics_name_key ON subscription_topics (organization_id, brand_id, channel, lower(name))
  WHERE archived_at IS NULL;

-- Append-only consent ledger: the proof of every consent change (PRIVACY_AND_COMPLIANCE.md).
-- topic_id null = the channel as a whole (marketing consent for email, SMS...). contact_id becomes
-- null when the contact is erased; identifier_hash keeps the record attributable without PII.
CREATE TABLE consent_records (
  id               uuid PRIMARY KEY,
  organization_id  uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  contact_id       uuid,
  channel          text NOT NULL CHECK (channel IN ('email', 'sms', 'whatsapp')),
  topic_id         uuid,
  status           text NOT NULL CHECK (status IN ('opted_in', 'opted_out')),
  basis            text CHECK (basis IN ('consent', 'legitimate_interest', 'contract', 'legal_obligation')),
  source           text NOT NULL CHECK (source IN ('manual', 'import', 'api', 'form', 'preference_centre',
                                                   'unsubscribe_link', 'provider_complaint', 'double_opt_in')),
  source_ref       text CHECK (char_length(source_ref) <= 200),
  -- What the person agreed to and how: consent text, form version, IP hash, user agent, note.
  evidence         jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(evidence) = 'object'),
  identifier_hash  bytea,
  actor_type       text NOT NULL CHECK (actor_type IN ('user', 'api_key', 'system', 'contact')),
  actor_id         uuid,
  occurred_at      timestamptz NOT NULL DEFAULT now(),
  CHECK (status = 'opted_out' OR basis IS NOT NULL),
  FOREIGN KEY (organization_id, contact_id) REFERENCES contacts (organization_id, id) ON DELETE SET NULL (contact_id),
  FOREIGN KEY (organization_id, topic_id) REFERENCES subscription_topics (organization_id, id)
);
CREATE INDEX consent_records_contact_idx ON consent_records (organization_id, contact_id, channel, occurred_at DESC);

-- Current state derived from the ledger (one row per contact, channel and topic).
CREATE TABLE contact_subscriptions (
  id               uuid PRIMARY KEY,
  organization_id  uuid NOT NULL,
  contact_id       uuid NOT NULL,
  channel          text NOT NULL CHECK (channel IN ('email', 'sms', 'whatsapp')),
  topic_id         uuid,
  status           text NOT NULL CHECK (status IN ('opted_in', 'opted_out')),
  basis            text CHECK (basis IN ('consent', 'legitimate_interest', 'contract', 'legal_obligation')),
  record_id        uuid NOT NULL REFERENCES consent_records (id),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organization_id, contact_id) REFERENCES contacts (organization_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organization_id, topic_id) REFERENCES subscription_topics (organization_id, id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX contact_subscriptions_key ON contact_subscriptions
  (organization_id, contact_id, channel, coalesce(topic_id, '00000000-0000-0000-0000-000000000000'::uuid));
CREATE INDEX contact_subscriptions_channel_idx ON contact_subscriptions (organization_id, channel, status)
  WHERE topic_id IS NULL;

-- Addresses that must never be messaged on a channel, whatever the consent says. Matched by a hash
-- of the normalised identifier, so the suppression survives the contact's erasure.
CREATE TABLE suppressions (
  id               uuid PRIMARY KEY,
  organization_id  uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  channel          text NOT NULL CHECK (channel IN ('email', 'sms', 'whatsapp')),
  identifier_hash  bytea NOT NULL,
  -- Shown in the list until erasure ("j***@example.com"), never the full address.
  identifier_hint  text CHECK (char_length(identifier_hint) <= 120),
  contact_id       uuid,
  reason           text NOT NULL CHECK (reason IN ('hard_bounce', 'complaint', 'unsubscribe_all', 'manual', 'legal',
                                                   'imported')),
  note             text CHECK (char_length(note) <= 500),
  source_ref       text CHECK (char_length(source_ref) <= 200),
  expires_at       timestamptz,
  created_by       uuid,
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, channel, identifier_hash),
  FOREIGN KEY (organization_id, contact_id) REFERENCES contacts (organization_id, id) ON DELETE SET NULL (contact_id)
);
CREATE INDEX suppressions_org_created_idx ON suppressions (organization_id, created_at DESC, id DESC);
CREATE INDEX suppressions_contact_idx ON suppressions (organization_id, contact_id) WHERE contact_id IS NOT NULL;

-- =================================================================== row-level security
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['contacts', 'contact_identifiers', 'custom_field_definitions', 'tags', 'contact_tags',
    'lists', 'list_memberships', 'contact_views', 'subscription_topics', 'consent_records',
    'contact_subscriptions', 'suppressions']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (organization_id = app_current_org()) WITH CHECK (organization_id = app_current_org())', t);
    EXECUTE format('CREATE POLICY owner_access ON %I TO %I USING (true) WITH CHECK (true)', t, current_user);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO veyra_marketing_app', t);
  END LOOP;
END $$;

-- The consent ledger is the legal proof: the application may add to it but never rewrite it. The
-- only change allowed is the FK's own SET NULL when a contact is erased (performed by the owner role
-- through ON DELETE, which needs no UPDATE grant on the app role).
REVOKE UPDATE, DELETE ON consent_records FROM veyra_marketing_app;
