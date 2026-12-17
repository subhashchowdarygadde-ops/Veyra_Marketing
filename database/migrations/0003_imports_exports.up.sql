-- 0003 imports, merges, exports and data-subject access (Phase 2, slice 2b; audience module).
--
-- Imports keep no copy of the rows: the uploaded file stays in object storage and the error report is
-- produced from it on request, so contact data is not stored twice. Merges keep a snapshot of what
-- they changed for 30 days so they can be undone; the snapshot is erased with the surviving contact.

-- =================================================================== imports
CREATE TABLE imports (
  id                  uuid PRIMARY KEY,
  organization_id     uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  file_id             uuid NOT NULL REFERENCES files(id),
  filename            text NOT NULL CHECK (char_length(filename) BETWEEN 1 AND 255),
  status              text NOT NULL DEFAULT 'uploaded'
                      CHECK (status IN ('uploaded', 'queued', 'running', 'completed', 'failed', 'cancelled')),
  delimiter           text NOT NULL DEFAULT ',' CHECK (delimiter IN (',', ';', E'\t', '|')),
  -- Header names in file order.
  columns             jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(columns) = 'array'),
  -- { "<column index>": "<target field>" }, validated by the application.
  mapping             jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(mapping) = 'object'),
  options             jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(options) = 'object'),
  -- Who confirmed the contacts agreed to marketing, when, and the exact wording they confirmed.
  consent_attestation jsonb,
  total_rows          integer NOT NULL DEFAULT 0,
  processed_rows      integer NOT NULL DEFAULT 0,
  created_count       integer NOT NULL DEFAULT 0,
  updated_count       integer NOT NULL DEFAULT 0,
  skipped_count       integer NOT NULL DEFAULT 0,
  failed_count        integer NOT NULL DEFAULT 0,
  -- Rows whose opt-in was not applied because the contact had opted out before.
  consent_kept_count  integer NOT NULL DEFAULT 0,
  error               text CHECK (char_length(error) <= 1000),
  created_by          uuid,
  queued_at           timestamptz,
  started_at          timestamptz,
  finished_at         timestamptz,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, id)
);
CREATE TRIGGER imports_updated_at BEFORE UPDATE ON imports FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE INDEX imports_org_created_idx ON imports (organization_id, created_at DESC, id DESC);

-- Row-level problems (row numbers count data rows from 1; at most 10,000 kept per import).
CREATE TABLE import_errors (
  organization_id  uuid NOT NULL,
  import_id        uuid NOT NULL,
  row_number       integer NOT NULL CHECK (row_number > 0),
  errors           jsonb NOT NULL CHECK (jsonb_typeof(errors) = 'array'),
  PRIMARY KEY (organization_id, import_id, row_number),
  FOREIGN KEY (organization_id, import_id) REFERENCES imports (organization_id, id) ON DELETE CASCADE
);

-- =================================================================== merges
CREATE TABLE contact_merges (
  id               uuid PRIMARY KEY,
  organization_id  uuid NOT NULL,
  survivor_id      uuid NOT NULL,
  merged_ids       uuid[] NOT NULL CHECK (cardinality(merged_ids) BETWEEN 1 AND 10),
  -- Survivor and merged contacts as they were, for undo. Contains personal data: erased with the
  -- survivor (cascade) and cleared after undo_until by the maintenance job.
  snapshot         jsonb,
  undo_until       timestamptz NOT NULL,
  undone_at        timestamptz,
  created_by       uuid,
  created_at       timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organization_id, survivor_id) REFERENCES contacts (organization_id, id) ON DELETE CASCADE
);
CREATE INDEX contact_merges_survivor_idx ON contact_merges (organization_id, survivor_id, created_at DESC);

-- =================================================================== exports
CREATE TABLE exports (
  id                uuid PRIMARY KEY,
  organization_id   uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  kind              text NOT NULL CHECK (kind IN ('contacts', 'data_subject_access')),
  status            text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'completed', 'failed', 'expired')),
  -- contacts: list filters and columns; data_subject_access: the contact (null after erasure).
  filters           jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(filters) = 'object'),
  fields            text[] NOT NULL DEFAULT '{}',
  contact_id        uuid,
  file_id           uuid REFERENCES files(id),
  row_count         integer,
  error             text CHECK (char_length(error) <= 1000),
  requested_by_type text NOT NULL CHECK (requested_by_type IN ('user', 'api_key', 'system')),
  requested_by      uuid,
  created_at        timestamptz NOT NULL DEFAULT now(),
  completed_at      timestamptz,
  expires_at        timestamptz,
  FOREIGN KEY (organization_id, contact_id) REFERENCES contacts (organization_id, id) ON DELETE SET NULL (contact_id)
);
CREATE INDEX exports_org_created_idx ON exports (organization_id, created_at DESC, id DESC);
CREATE INDEX exports_expiry_idx ON exports (expires_at) WHERE status = 'completed';

-- =================================================================== row-level security
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['imports', 'import_errors', 'contact_merges', 'exports']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (organization_id = app_current_org()) WITH CHECK (organization_id = app_current_org())', t);
    EXECUTE format('CREATE POLICY owner_access ON %I TO %I USING (true) WITH CHECK (true)', t, current_user);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO veyra_marketing_app', t);
  END LOOP;
END $$;

-- =================================================================== narrow functions
-- Moves consent proof to another contact of the SAME organization when contacts are merged (or back,
-- on undo). The ledger is otherwise append-only for the application role.
CREATE FUNCTION app_reassign_consent_records(p_ids uuid[], p_to uuid) RETURNS integer
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = public AS $$
  WITH u AS (
    UPDATE consent_records r SET contact_id = p_to
    WHERE r.id = ANY (p_ids)
      AND r.organization_id = app_current_org()
      AND EXISTS (SELECT 1 FROM contacts c WHERE c.id = p_to AND c.organization_id = app_current_org())
    RETURNING 1
  ) SELECT count(*)::int FROM u
$$;

-- Completed exports past their expiry, across tenants (ids only), for the hourly clean-up.
CREATE FUNCTION app_expired_exports(p_at timestamptz, p_limit integer)
RETURNS TABLE (id uuid, organization_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT id, organization_id FROM exports WHERE status = 'completed' AND expires_at <= p_at
  ORDER BY expires_at LIMIT p_limit
$$;

-- Merge snapshots past their undo window, across tenants: the personal data in them is cleared.
CREATE FUNCTION app_clear_merge_snapshots(p_at timestamptz) RETURNS integer
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = public AS $$
  WITH u AS (UPDATE contact_merges SET snapshot = NULL WHERE snapshot IS NOT NULL AND undo_until <= p_at RETURNING 1)
  SELECT count(*)::int FROM u
$$;

REVOKE ALL ON FUNCTION app_reassign_consent_records(uuid[], uuid), app_expired_exports(timestamptz, integer),
  app_clear_merge_snapshots(timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_reassign_consent_records(uuid[], uuid), app_expired_exports(timestamptz, integer),
  app_clear_merge_snapshots(timestamptz) TO veyra_marketing_app;
