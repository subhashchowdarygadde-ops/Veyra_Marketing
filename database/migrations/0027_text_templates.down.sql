-- Reverts 0027_text_templates.
CREATE OR REPLACE FUNCTION app_messaging_cleanup()
RETURNS TABLE (captured integer, payloads integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE c integer; p integer;
BEGIN
  DELETE FROM captured_emails WHERE captured_at < now() - interval '7 days';
  GET DIAGNOSTICS c = ROW_COUNT;
  DELETE FROM message_payloads WHERE created_at < now() - interval '7 days';
  GET DIAGNOSTICS p = ROW_COUNT;
  DELETE FROM inbound_webhooks WHERE received_at < now() - interval '30 days';
  RETURN QUERY SELECT c, p;
END $$;
DROP TABLE IF EXISTS captured_texts;
DROP TABLE IF EXISTS text_templates;
