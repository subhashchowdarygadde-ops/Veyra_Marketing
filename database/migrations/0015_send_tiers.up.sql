-- 0015 send tiers (Phase 3, slice 3d part 4): reputation protection (MSG-06, SECURITY.md §4). Each
-- organization may send at most its tier's number of marketing emails in any 24 hours. New
-- organizations start at tier 0; the tier rises by itself after a week of clean sending at volume
-- and falls when bounces or complaints reach the warning level. Only operators set it by hand.

ALTER TABLE sending_policies ADD COLUMN send_tier smallint NOT NULL DEFAULT 0 CHECK (send_tier BETWEEN 0 AND 5);
ALTER TABLE sending_policies ADD COLUMN tier_changed_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE sending_policies ADD COLUMN tier_reason text;
ALTER TABLE sending_policies ADD COLUMN tier_reviewed_at timestamptz;

-- Organizations whose tier is due for its daily review (ids only), across tenants.
CREATE FUNCTION app_send_tiers_due(p_before timestamptz, p_limit integer)
RETURNS TABLE (organization_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT organization_id FROM sending_policies
  WHERE tier_reviewed_at IS NULL OR tier_reviewed_at < p_before
  ORDER BY tier_reviewed_at NULLS FIRST LIMIT p_limit
$$;
REVOKE ALL ON FUNCTION app_send_tiers_due(timestamptz, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_send_tiers_due(timestamptz, integer) TO veyra_marketing_app;
