-- Reverts 0003_imports_exports.
DROP FUNCTION IF EXISTS app_reassign_consent_records(uuid[], uuid), app_expired_exports(timestamptz, integer),
  app_clear_merge_snapshots(timestamptz);
DROP TABLE IF EXISTS exports, contact_merges, import_errors, imports CASCADE;
