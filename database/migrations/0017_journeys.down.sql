-- Reverts 0017_journeys.
DROP TABLE IF EXISTS journey_waits;
DROP TABLE IF EXISTS journey_run_steps;
DROP TABLE IF EXISTS journey_runs;
ALTER TABLE IF EXISTS journeys DROP CONSTRAINT IF EXISTS journeys_organization_id_published_version_id_fkey;
DROP TABLE IF EXISTS journey_versions;
DROP TABLE IF EXISTS journeys;
