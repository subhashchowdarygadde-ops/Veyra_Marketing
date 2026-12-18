-- Reverts 0010_delivery.
CREATE OR REPLACE FUNCTION app_messaging_cleanup()
RETURNS TABLE (captured integer, payloads integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE c integer; p integer;
BEGIN
  DELETE FROM captured_emails WHERE captured_at < now() - interval '7 days';
  GET DIAGNOSTICS c = ROW_COUNT;
  DELETE FROM message_payloads WHERE created_at < now() - interval '7 days';
  GET DIAGNOSTICS p = ROW_COUNT;
  RETURN QUERY SELECT c, p;
END $$;
DROP FUNCTION IF EXISTS app_find_message_by_provider_id(text, text);
DROP INDEX IF EXISTS messages_contact_idx;
DROP INDEX IF EXISTS message_events_dedupe_idx;
ALTER TABLE message_events DROP COLUMN IF EXISTS dedupe_key;
DROP TABLE IF EXISTS inbound_webhooks, send_reputation_daily, sending_policies CASCADE;
