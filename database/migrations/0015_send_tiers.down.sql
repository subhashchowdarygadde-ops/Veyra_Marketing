-- Reverts 0015_send_tiers.
DROP FUNCTION IF EXISTS app_send_tiers_due(timestamptz, integer);
ALTER TABLE sending_policies DROP COLUMN IF EXISTS tier_reviewed_at;
ALTER TABLE sending_policies DROP COLUMN IF EXISTS tier_reason;
ALTER TABLE sending_policies DROP COLUMN IF EXISTS tier_changed_at;
ALTER TABLE sending_policies DROP COLUMN IF EXISTS send_tier;
