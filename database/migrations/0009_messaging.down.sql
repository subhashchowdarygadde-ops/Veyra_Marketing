-- Reverts 0009_messaging.
DROP FUNCTION IF EXISTS app_messaging_cleanup();
DROP FUNCTION IF EXISTS app_sending_domains_due(integer);
DROP TABLE IF EXISTS captured_emails, message_events, message_payloads, messages, sender_identities, sending_domains CASCADE;
