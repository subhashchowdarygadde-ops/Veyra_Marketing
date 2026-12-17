-- Reverts 0005_tracking.
DROP FUNCTION IF EXISTS app_outbox_pending(text, timestamptz, integer);
DROP INDEX IF EXISTS outbox_events_occurred_idx;
DROP FUNCTION IF EXISTS app_drop_old_contact_event_partitions(integer);
DROP FUNCTION IF EXISTS app_ensure_contact_event_partitions(integer, integer);
DROP TABLE IF EXISTS event_definitions, anonymous_profiles, contact_events CASCADE;
