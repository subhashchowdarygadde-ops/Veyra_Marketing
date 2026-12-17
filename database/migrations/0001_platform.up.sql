-- 0001 platform foundation: identity (global), organizations (tenants), brands, membership,
-- roles and permissions, invitations, audit log, API keys, entitlements and usage, files,
-- transactional outbox, idempotency keys.
--
-- Tenant isolation: ADR-0003 (forced RLS on every tenant table, app role cannot bypass it).
-- Brand isolation: ADR-0012 (composite foreign keys (organization_id, brand_id) -> brands).
-- Conventions: docs/database/DATABASE_SCHEMA.md §1.

CREATE EXTENSION IF NOT EXISTS citext;

-- Application role used by the API and the worker. It owns nothing and cannot bypass RLS.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'veyra_marketing_app') THEN
    CREATE ROLE veyra_marketing_app LOGIN NOBYPASSRLS;
  END IF;
END $$;

-- Current tenant from the transaction-local setting (set by withTenant). NULL when not set.
CREATE FUNCTION app_current_org() RETURNS uuid
LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('app.org_id', true), '')::uuid $$;

CREATE FUNCTION set_updated_at() RETURNS trigger
LANGUAGE plpgsql AS $$ BEGIN NEW.updated_at := now(); RETURN NEW; END $$;

-- =================================================================== global identity tables
-- Not tenant-owned: one person can belong to many organizations. identity_provider and
-- external_subject link to VEYRA Hub identities later (VEYRA_INTEGRATION_CONTRACT.md §2).
CREATE TABLE users (
  id                 uuid PRIMARY KEY,
  email              citext NOT NULL UNIQUE CHECK (length(email) BETWEEN 3 AND 254),
  name               text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  password_hash      text,
  email_verified_at  timestamptz,
  locale             text CHECK (locale IS NULL OR length(locale) BETWEEN 2 AND 35),
  time_zone          text CHECK (time_zone IS NULL OR length(time_zone) BETWEEN 1 AND 64),
  status             text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
  failed_login_count integer NOT NULL DEFAULT 0,
  locked_until       timestamptz,
  identity_provider  text NOT NULL DEFAULT 'local',
  external_subject   text,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (identity_provider, external_subject)
);
CREATE TRIGGER users_updated_at BEFORE UPDATE ON users FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- One-time tokens for email verification and password reset. Only hashes are stored.
CREATE TABLE user_tokens (
  id         uuid PRIMARY KEY,
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  purpose    text NOT NULL CHECK (purpose IN ('email_verification', 'password_reset')),
  token_hash bytea NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  used_at    timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX user_tokens_user_idx ON user_tokens (user_id, purpose);

-- TOTP second factor. The secret is encrypted by the application (AES-256-GCM, MFA_ENCRYPTION_KEY).
CREATE TABLE mfa_factors (
  user_id               uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  secret_ciphertext     text NOT NULL,
  confirmed_at          timestamptz,
  recovery_code_hashes  text[] NOT NULL DEFAULT '{}',
  last_used_step        bigint,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER mfa_factors_updated_at BEFORE UPDATE ON mfa_factors FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- =================================================================== organizations (tenants)
-- No country, currency, time zone or region defaults to any one country: the organization
-- states them at onboarding (GLOBAL_READINESS.md). data_region pins it to a hosting cell (ADR-0011).
CREATE TABLE organizations (
  id             uuid PRIMARY KEY,
  slug           text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9](?:[a-z0-9-]{1,46})[a-z0-9]$'),
  legal_name     text NOT NULL CHECK (length(legal_name) BETWEEN 1 AND 200),
  display_name   text NOT NULL CHECK (length(display_name) BETWEEN 1 AND 200),
  country        char(2) NOT NULL CHECK (country ~ '^[A-Z]{2}$'),
  default_locale text NOT NULL CHECK (length(default_locale) BETWEEN 2 AND 35),
  time_zone      text NOT NULL CHECK (length(time_zone) BETWEEN 1 AND 64),
  currency       char(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  postal_address jsonb,
  data_region    text NOT NULL CHECK (data_region ~ '^[a-z]{2}-[a-z]+-[0-9]$'),
  plan_code      text NOT NULL DEFAULT 'free',
  status         text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'closed')),
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER organizations_updated_at BEFORE UPDATE ON organizations FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- Browser sessions (global: a session can switch between the user's organizations).
CREATE TABLE sessions (
  id            uuid PRIMARY KEY,
  user_id       uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash    bytea NOT NULL UNIQUE,
  active_org_id uuid REFERENCES organizations(id) ON DELETE SET NULL,
  mfa_pending   boolean NOT NULL DEFAULT false,
  ip            inet,
  user_agent    text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  last_seen_at  timestamptz NOT NULL DEFAULT now(),
  expires_at    timestamptz NOT NULL,
  revoked_at    timestamptz
);
CREATE INDEX sessions_user_idx ON sessions (user_id);

-- =================================================================== brands (ADR-0012)
CREATE TABLE brands (
  id                uuid PRIMARY KEY,
  organization_id   uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name              text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  slug              text NOT NULL CHECK (slug ~ '^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$'),
  is_default        boolean NOT NULL DEFAULT false,
  legal_footer_text text CHECK (legal_footer_text IS NULL OR length(legal_footer_text) <= 2000),
  footer_address    jsonb,
  archived_at       timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  -- Target of every composite brand foreign key: a row can only reference a brand of its own org.
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, slug),
  CHECK (NOT (is_default AND archived_at IS NOT NULL))
);
CREATE UNIQUE INDEX brands_one_default_idx ON brands (organization_id) WHERE is_default;
CREATE UNIQUE INDEX brands_active_name_idx ON brands (organization_id, lower(name)) WHERE archived_at IS NULL;
CREATE TRIGGER brands_updated_at BEFORE UPDATE ON brands FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- =================================================================== roles and membership
CREATE TABLE roles (
  id              uuid PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name            text NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  description     text CHECK (description IS NULL OR length(description) <= 500),
  system_key      text CHECK (system_key IN ('owner', 'admin', 'marketing_manager', 'campaign_manager',
                                              'content_editor', 'analyst', 'viewer')),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, system_key)
);
CREATE UNIQUE INDEX roles_name_idx ON roles (organization_id, lower(name));
CREATE TRIGGER roles_updated_at BEFORE UPDATE ON roles FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE role_permissions (
  organization_id uuid NOT NULL,
  role_id         uuid NOT NULL,
  permission      text NOT NULL CHECK (permission ~ '^[a-z_]+(\.[a-z_]+)+$'),
  PRIMARY KEY (role_id, permission),
  FOREIGN KEY (organization_id, role_id) REFERENCES roles (organization_id, id) ON DELETE CASCADE
);

CREATE TABLE organization_members (
  id              uuid PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  user_id         uuid NOT NULL REFERENCES users(id),
  role_id         uuid NOT NULL,
  -- 'all': every brand of the organization, including brands created later. 'selected': only
  -- the brands listed in member_brands.
  brand_access    text NOT NULL DEFAULT 'all' CHECK (brand_access IN ('all', 'selected')),
  status          text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
  joined_at       timestamptz NOT NULL DEFAULT now(),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, user_id),
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, role_id) REFERENCES roles (organization_id, id)
);
CREATE INDEX organization_members_user_idx ON organization_members (user_id);
CREATE TRIGGER organization_members_updated_at BEFORE UPDATE ON organization_members
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE member_brands (
  organization_id uuid NOT NULL,
  member_id       uuid NOT NULL,
  brand_id        uuid NOT NULL,
  PRIMARY KEY (member_id, brand_id),
  FOREIGN KEY (organization_id, member_id) REFERENCES organization_members (organization_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organization_id, brand_id) REFERENCES brands (organization_id, id) ON DELETE CASCADE
);

CREATE TABLE invitations (
  id              uuid PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  email           citext NOT NULL,
  role_id         uuid NOT NULL,
  brand_access    text NOT NULL DEFAULT 'all' CHECK (brand_access IN ('all', 'selected')),
  token_hash      bytea NOT NULL UNIQUE,
  invited_by      uuid REFERENCES users(id),
  expires_at      timestamptz NOT NULL,
  accepted_at     timestamptz,
  revoked_at      timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, role_id) REFERENCES roles (organization_id, id)
);
CREATE UNIQUE INDEX invitations_open_idx ON invitations (organization_id, email)
  WHERE accepted_at IS NULL AND revoked_at IS NULL;

CREATE TABLE invitation_brands (
  organization_id uuid NOT NULL,
  invitation_id   uuid NOT NULL,
  brand_id        uuid NOT NULL,
  PRIMARY KEY (invitation_id, brand_id),
  FOREIGN KEY (organization_id, invitation_id) REFERENCES invitations (organization_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organization_id, brand_id) REFERENCES brands (organization_id, id) ON DELETE CASCADE
);

-- =================================================================== audit log (append-only)
CREATE TABLE audit_logs (
  id              uuid PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  brand_id        uuid,
  actor_type      text NOT NULL CHECK (actor_type IN ('user', 'api_key', 'system')),
  actor_id        uuid,
  action          text NOT NULL CHECK (action ~ '^[a-z_]+(\.[a-z_]+)+$'),
  subject_type    text NOT NULL,
  subject_id      uuid,
  changes         jsonb NOT NULL DEFAULT '{}',
  request_id      text,
  ip              inet,
  occurred_at     timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organization_id, brand_id) REFERENCES brands (organization_id, id) ON DELETE SET NULL (brand_id)
);
CREATE INDEX audit_logs_org_time_idx ON audit_logs (organization_id, occurred_at DESC, id DESC);
CREATE INDEX audit_logs_subject_idx ON audit_logs (organization_id, subject_type, subject_id);

-- =================================================================== API keys
CREATE TABLE api_keys (
  id              uuid PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name            text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  prefix          text NOT NULL UNIQUE,
  key_hash        bytea NOT NULL UNIQUE,
  permissions     text[] NOT NULL CHECK (cardinality(permissions) > 0),
  brand_access    text NOT NULL DEFAULT 'all' CHECK (brand_access IN ('all', 'selected')),
  created_by      uuid REFERENCES users(id),
  last_used_at    timestamptz,
  expires_at      timestamptz,
  revoked_at      timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, id)
);

CREATE TABLE api_key_brands (
  organization_id uuid NOT NULL,
  api_key_id      uuid NOT NULL,
  brand_id        uuid NOT NULL,
  PRIMARY KEY (api_key_id, brand_id),
  FOREIGN KEY (organization_id, api_key_id) REFERENCES api_keys (organization_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organization_id, brand_id) REFERENCES brands (organization_id, id) ON DELETE CASCADE
);

-- =================================================================== entitlements and usage (D-08, D-09)
CREATE TABLE entitlements (
  organization_id uuid PRIMARY KEY REFERENCES organizations(id) ON DELETE CASCADE,
  plan_code       text NOT NULL,
  limits          jsonb NOT NULL,
  updated_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE usage_counters (
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  meter           text NOT NULL CHECK (meter ~ '^[a-z_]+$'),
  period_start    date NOT NULL,
  value           bigint NOT NULL DEFAULT 0 CHECK (value >= 0),
  PRIMARY KEY (organization_id, meter, period_start)
);

-- =================================================================== files (binaries live in object storage)
CREATE TABLE files (
  id              uuid PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  -- NULL = shared across brands; otherwise the file belongs to exactly one brand.
  brand_id        uuid,
  purpose         text NOT NULL CHECK (purpose IN ('asset', 'import', 'export', 'attachment')),
  storage_key     text NOT NULL UNIQUE,
  filename        text NOT NULL CHECK (length(filename) BETWEEN 1 AND 255),
  mime_type       text NOT NULL,
  size_bytes      bigint NOT NULL CHECK (size_bytes > 0),
  sha256          text,
  status          text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'uploaded', 'deleted')),
  created_by      uuid REFERENCES users(id),
  created_at      timestamptz NOT NULL DEFAULT now(),
  uploaded_at     timestamptz,
  FOREIGN KEY (organization_id, brand_id) REFERENCES brands (organization_id, id)
);
CREATE INDEX files_org_idx ON files (organization_id, created_at DESC);

-- =================================================================== transactional outbox (ADR-0004)
CREATE TABLE outbox_events (
  id              uuid PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  event_type      text NOT NULL,
  event_version   integer NOT NULL DEFAULT 1,
  subject_type    text NOT NULL,
  subject_id      uuid NOT NULL,
  actor_type      text NOT NULL CHECK (actor_type IN ('user', 'api_key', 'system', 'contact', 'integration')),
  actor_id        uuid,
  correlation_id  text,
  payload         jsonb NOT NULL,
  occurred_at     timestamptz NOT NULL DEFAULT now(),
  published_at    timestamptz,
  attempts        integer NOT NULL DEFAULT 0,
  last_error      text
);
CREATE INDEX outbox_unpublished_idx ON outbox_events (occurred_at) WHERE published_at IS NULL;

CREATE TABLE outbox_consumptions (
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  event_id        uuid NOT NULL REFERENCES outbox_events(id) ON DELETE CASCADE,
  consumer        text NOT NULL,
  consumed_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (event_id, consumer)
);

-- =================================================================== idempotency keys
CREATE TABLE idempotency_keys (
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  key             text NOT NULL,
  principal_id    uuid NOT NULL,
  request_hash    text NOT NULL,
  response_body   jsonb,
  created_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, principal_id, key)
);

-- =================================================================== row-level security
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['brands', 'roles', 'role_permissions', 'organization_members', 'member_brands',
    'invitations', 'invitation_brands', 'audit_logs', 'api_keys', 'api_key_brands', 'entitlements',
    'usage_counters', 'files', 'outbox_events', 'outbox_consumptions', 'idempotency_keys']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (organization_id = app_current_org()) WITH CHECK (organization_id = app_current_org())', t);
    -- FORCE makes RLS apply to the owner too, so the owner needs an explicit policy. The owner is the
    -- migration role: the app never connects as it, and the SECURITY DEFINER lookups below run as it.
    EXECUTE format('CREATE POLICY owner_access ON %I TO %I USING (true) WITH CHECK (true)', t, current_user);
  END LOOP;
END $$;

ALTER TABLE organizations ENABLE ROW LEVEL SECURITY;
ALTER TABLE organizations FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON organizations USING (id = app_current_org()) WITH CHECK (id = app_current_org());
DO $$ BEGIN
  EXECUTE format('CREATE POLICY owner_access ON organizations TO %I USING (true) WITH CHECK (true)', current_user);
END $$;

-- =================================================================== narrow cross-tenant lookups
-- SECURITY DEFINER functions are the only way the app role sees across tenants, each for one purpose.

-- Organizations a user belongs to (for the organization switcher), with their brand access.
CREATE FUNCTION app_user_memberships(p_user_id uuid)
RETURNS TABLE (organization_id uuid, slug text, display_name text, member_id uuid, role_id uuid, status text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT o.id, o.slug, o.display_name, m.id, m.role_id, m.status
  FROM organization_members m JOIN organizations o ON o.id = m.organization_id
  WHERE m.user_id = p_user_id AND o.status = 'active'
  ORDER BY o.display_name
$$;

-- Resolve an invitation by its token hash (the invitee is not yet a member).
CREATE FUNCTION app_find_invitation(p_token_hash bytea)
RETURNS TABLE (id uuid, organization_id uuid, organization_name text, email citext, expires_at timestamptz,
               accepted_at timestamptz, revoked_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT i.id, i.organization_id, o.display_name, i.email, i.expires_at, i.accepted_at, i.revoked_at
  FROM invitations i JOIN organizations o ON o.id = i.organization_id
  WHERE i.token_hash = p_token_hash
$$;

-- Resolve an API key by its hash (the caller's tenant is not known before this).
CREATE FUNCTION app_find_api_key(p_key_hash bytea)
RETURNS TABLE (id uuid, organization_id uuid, permissions text[], brand_access text,
               expires_at timestamptz, revoked_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT k.id, k.organization_id, k.permissions, k.brand_access, k.expires_at, k.revoked_at
  FROM api_keys k JOIN organizations o ON o.id = k.organization_id
  WHERE k.key_hash = p_key_hash AND o.status = 'active'
$$;

CREATE FUNCTION app_slug_taken(p_slug text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM organizations WHERE slug = p_slug)
$$;

-- Unpublished outbox events across tenants, for the relay job (ids only; payloads are read per tenant).
CREATE FUNCTION app_pending_outbox(p_limit integer)
RETURNS TABLE (id uuid, organization_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT id, organization_id FROM outbox_events WHERE published_at IS NULL ORDER BY occurred_at LIMIT p_limit
$$;

-- Maintenance: idempotency keys expire after 24 hours in every tenant (run by the worker's cleanup job).
CREATE FUNCTION app_purge_expired_idempotency(p_before timestamptz) RETURNS integer
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = public AS $$
  WITH d AS (DELETE FROM idempotency_keys WHERE created_at < p_before RETURNING 1) SELECT count(*)::int FROM d
$$;

-- Marks an API key as used (the key's tenant is not known until the hash lookup succeeds).
CREATE FUNCTION app_touch_api_key(p_id uuid, p_at timestamptz) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = public AS $$
  UPDATE api_keys SET last_used_at = p_at
  WHERE id = p_id AND (last_used_at IS NULL OR last_used_at < p_at - interval '1 minute')
$$;

REVOKE ALL ON FUNCTION app_user_memberships(uuid), app_find_invitation(bytea), app_find_api_key(bytea),
  app_slug_taken(text), app_pending_outbox(integer), app_purge_expired_idempotency(timestamptz),
  app_touch_api_key(uuid, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_user_memberships(uuid), app_find_invitation(bytea), app_find_api_key(bytea),
  app_slug_taken(text), app_pending_outbox(integer), app_purge_expired_idempotency(timestamptz),
  app_touch_api_key(uuid, timestamptz), app_current_org() TO veyra_marketing_app;

-- =================================================================== grants
GRANT USAGE ON SCHEMA public TO veyra_marketing_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO veyra_marketing_app;
-- The audit log is append-only for the application.
REVOKE UPDATE, DELETE ON audit_logs FROM veyra_marketing_app;
