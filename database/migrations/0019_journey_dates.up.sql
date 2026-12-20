-- 0019 journey date triggers (Phase 4, slice 4d): the worker checks active journeys started by a
-- contact's date (anniversary or on the date) every few minutes, across tenants (ids only).
CREATE FUNCTION app_journeys_with_trigger(p_trigger text, p_limit integer)
RETURNS TABLE (id uuid, organization_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT id, organization_id FROM journeys
  WHERE status = 'active' AND trigger_type = p_trigger
  ORDER BY id LIMIT p_limit
$$;
REVOKE ALL ON FUNCTION app_journeys_with_trigger(text, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_journeys_with_trigger(text, integer) TO veyra_marketing_app;
