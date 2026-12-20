-- Reverts 0013_reporting.
DROP INDEX IF EXISTS consent_records_source_idx;
DROP TABLE IF EXISTS source_metrics;
