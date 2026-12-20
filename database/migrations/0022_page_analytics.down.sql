-- Reverts 0022_page_analytics.
DROP INDEX IF EXISTS form_submissions_page_idx;
ALTER TABLE form_submissions DROP COLUMN IF EXISTS landing_page_id;
DROP FUNCTION IF EXISTS app_purge_page_visitors(date);
DROP TABLE IF EXISTS landing_page_visitors;
DROP TABLE IF EXISTS landing_page_sources_daily;
DROP TABLE IF EXISTS landing_page_stats_daily;
