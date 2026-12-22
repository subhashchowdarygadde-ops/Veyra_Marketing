DROP FUNCTION IF EXISTS app_user_memberships(uuid);
CREATE FUNCTION app_user_memberships(p_user_id uuid)
RETURNS TABLE (organization_id uuid, slug text, display_name text, member_id uuid, role_id uuid, status text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT o.id, o.slug, o.display_name, m.id, m.role_id, m.status
  FROM organization_members m JOIN organizations o ON o.id = m.organization_id
  WHERE m.user_id = p_user_id AND o.status = 'active'
  ORDER BY o.display_name
$$;
REVOKE ALL ON FUNCTION app_user_memberships(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_user_memberships(uuid) TO veyra_marketing_app;
DROP FUNCTION IF EXISTS app_purge_organization(uuid, timestamptz);
DROP FUNCTION IF EXISTS app_due_organization_closures(timestamptz, integer);
DROP TABLE IF EXISTS organization_closures;
