-- Reverts 0023_browser_tracking (browser events are removed first).
DROP FUNCTION IF EXISTS app_find_tracking_site(text);
DELETE FROM contact_events WHERE source = 'browser';
DELETE FROM event_definitions WHERE source = 'browser';
ALTER TABLE contact_events DROP CONSTRAINT contact_events_source_check;
ALTER TABLE contact_events ADD CONSTRAINT contact_events_source_check CHECK (source IN ('api', 'outbox'));
ALTER TABLE event_definitions DROP CONSTRAINT event_definitions_source_check;
ALTER TABLE event_definitions ADD CONSTRAINT event_definitions_source_check CHECK (source IN ('api', 'outbox'));
DROP TABLE IF EXISTS tracking_sites;
