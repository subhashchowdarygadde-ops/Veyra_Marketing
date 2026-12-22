-- 0032 organization closure (organization module; launch readiness C3, DPA "return or deletion").
--
-- An owner closes the organization. It stops working at once (no sending, no API keys, members see
-- only the closure notice) and its data is kept for a grace period so the owner can cancel or export.
-- After the grace period the worker deletes every row of the organization and its stored files. A
-- closure record without personal data stays as evidence that the deletion happened.

CREATE TABLE organization_closures (
  organization_id  uuid PRIMARY KEY,
  requested_by     uuid,
  requested_at     timestamptz NOT NULL,
  purge_after      timestamptz NOT NULL,
  purged_at        timestamptz,
  deleted_rows     jsonb,
  deleted_files    integer,
  CHECK (purge_after > requested_at)
);
ALTER TABLE organization_closures ENABLE ROW LEVEL SECURITY;
ALTER TABLE organization_closures FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON organization_closures USING (organization_id = app_current_org()) WITH CHECK (organization_id = app_current_org());
DO $$ BEGIN
  EXECUTE format('CREATE POLICY owner_access ON organization_closures TO %I USING (true) WITH CHECK (true)', current_user);
END $$;
GRANT SELECT, INSERT, UPDATE, DELETE ON organization_closures TO veyra_marketing_app;

-- Closures whose grace period has ended and whose data is not deleted yet (worker sweep).
CREATE FUNCTION app_due_organization_closures(p_now timestamptz, p_limit integer)
RETURNS TABLE (organization_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT c.organization_id FROM organization_closures c
  WHERE c.purged_at IS NULL AND c.purge_after <= p_now
  ORDER BY c.purge_after LIMIT p_limit
$$;
REVOKE ALL ON FUNCTION app_due_organization_closures(timestamptz, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_due_organization_closures(timestamptz, integer) TO veyra_marketing_app;

-- Deletes every row of a closed organization whose grace period has ended, in every table that has
-- an organization_id (found from the catalogue, so tables added later are covered), then the
-- organization itself. Refuses anything else. Returns the deleted row counts per table.
CREATE FUNCTION app_purge_organization(p_org uuid, p_now timestamptz)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  t text;
  n bigint;
  counts jsonb := '{}'::jsonb;
  remaining integer;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM organization_closures c JOIN organizations o ON o.id = c.organization_id
    WHERE c.organization_id = p_org AND c.purged_at IS NULL AND c.purge_after <= p_now AND o.status = 'closed'
  ) THEN
    RAISE EXCEPTION 'organization % is not due for deletion', p_org USING ERRCODE = 'check_violation';
  END IF;
  PERFORM set_config('app.org_id', p_org::text, true);
  -- Rows that reference each other are deleted child first: repeat until a pass deletes nothing that
  -- a foreign key still holds back.
  FOR pass IN 1..10 LOOP
    remaining := 0;
    FOR t IN
      SELECT c.relname FROM pg_class c
      JOIN pg_namespace ns ON ns.oid = c.relnamespace AND ns.nspname = 'public'
      JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'organization_id' AND NOT a.attisdropped
      WHERE c.relkind IN ('r', 'p') AND NOT c.relispartition AND c.relname <> 'organization_closures'
      ORDER BY c.relname
    LOOP
      BEGIN
        EXECUTE format('DELETE FROM %I WHERE organization_id = $1', t) USING p_org;
        GET DIAGNOSTICS n = ROW_COUNT;
        IF n > 0 THEN
          counts := jsonb_set(counts, ARRAY[t], to_jsonb(coalesce((counts ->> t)::bigint, 0) + n));
        END IF;
      EXCEPTION WHEN foreign_key_violation THEN
        remaining := remaining + 1;
      END;
    END LOOP;
    EXIT WHEN remaining = 0;
  END LOOP;
  IF remaining > 0 THEN
    RAISE EXCEPTION 'organization % could not be fully deleted', p_org;
  END IF;
  DELETE FROM organizations WHERE id = p_org;
  UPDATE organization_closures SET purged_at = p_now, deleted_rows = counts WHERE organization_id = p_org;
  RETURN counts;
END $$;
REVOKE ALL ON FUNCTION app_purge_organization(uuid, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_purge_organization(uuid, timestamptz) TO veyra_marketing_app;

-- A closed organization stays in its members' organization list (with its status), so an owner can
-- open it and reopen it during the grace period; the others see only the closure notice.
DROP FUNCTION app_user_memberships(uuid);
CREATE FUNCTION app_user_memberships(p_user_id uuid)
RETURNS TABLE (organization_id uuid, slug text, display_name text, member_id uuid, role_id uuid, status text,
  organization_status text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT o.id, o.slug, o.display_name, m.id, m.role_id, m.status, o.status
  FROM organization_members m JOIN organizations o ON o.id = m.organization_id
  WHERE m.user_id = p_user_id AND o.status IN ('active', 'closed')
  ORDER BY o.display_name
$$;
REVOKE ALL ON FUNCTION app_user_memberships(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_user_memberships(uuid) TO veyra_marketing_app;
