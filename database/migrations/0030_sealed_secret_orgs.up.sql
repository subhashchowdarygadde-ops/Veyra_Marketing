-- Key rotation (Phase 8, R-05): ops:reseal-secrets re-seals DKIM keys and webhook signing secrets under
-- the current key. Those rows are tenant data behind row-level security, so the operator script finds
-- the organizations that have any through this narrow lookup, then works inside each tenant.
CREATE FUNCTION app_orgs_with_sealed_secrets()
RETURNS TABLE (organization_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT organization_id FROM sending_domains
  UNION
  SELECT organization_id FROM webhook_endpoints
$$;
REVOKE ALL ON FUNCTION app_orgs_with_sealed_secrets() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_orgs_with_sealed_secrets() TO veyra_marketing_app;
