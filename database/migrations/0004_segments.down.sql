-- Reverts 0004_segments.
DROP FUNCTION IF EXISTS app_segments_due(timestamptz, integer);
DROP TABLE IF EXISTS segment_refreshes, segment_memberships, segment_versions, segments CASCADE;
