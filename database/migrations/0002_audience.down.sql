-- Reverts 0002_audience. Destroys all audience and consent data.
DROP TABLE IF EXISTS suppressions, contact_subscriptions, consent_records, subscription_topics, contact_views,
  list_memberships, lists, contact_tags, tags, custom_field_definitions, contact_identifiers, contacts CASCADE;
