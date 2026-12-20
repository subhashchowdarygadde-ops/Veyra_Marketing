-- Reverts 0020_auth_hardening.
DROP FUNCTION IF EXISTS app_ops_health();
ALTER TABLE sessions DROP COLUMN IF EXISTS mfa_failures;
