-- 0027 text templates (Phase 6; messaging module): SMS and WhatsApp messages written, checked,
-- previewed and test-sent into the test inbox. No SMS or WhatsApp provider is connected: nothing in
-- this migration sends a text to a phone.

CREATE TABLE text_templates (
  id                 uuid PRIMARY KEY,
  organization_id    uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  brand_id           uuid NOT NULL,
  channel            text NOT NULL CHECK (channel IN ('sms', 'whatsapp')),
  name               text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 120),
  body               text NOT NULL DEFAULT '' CHECK (char_length(body) <= 2000),
  -- WhatsApp only: the template category and language the business would submit to Meta.
  whatsapp_category  text CHECK (whatsapp_category IN ('marketing', 'utility')),
  language           text NOT NULL DEFAULT 'en' CHECK (language ~ '^[a-z]{2,3}(_[A-Z]{2})?$'),
  issue_count        integer NOT NULL DEFAULT 0,
  archived_at        timestamptz,
  version            integer NOT NULL DEFAULT 1,
  created_by         uuid,
  updated_by         uuid,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, brand_id) REFERENCES brands (organization_id, id),
  CHECK ((channel = 'whatsapp') = (whatsapp_category IS NOT NULL))
);
CREATE TRIGGER text_templates_updated_at BEFORE UPDATE ON text_templates FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE UNIQUE INDEX text_templates_name_idx ON text_templates (organization_id, brand_id, channel, lower(name)) WHERE archived_at IS NULL;

-- Test sends of texts land here, never on a phone. Kept 7 days, like captured emails.
CREATE TABLE captured_texts (
  id                uuid PRIMARY KEY,
  organization_id   uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  template_id       uuid,
  channel           text NOT NULL CHECK (channel IN ('sms', 'whatsapp')),
  to_phone          text NOT NULL CHECK (to_phone ~ '^\+[1-9][0-9]{6,14}$'),
  body              text NOT NULL,
  encoding          text CHECK (encoding IN ('gsm7', 'ucs2')),
  parts             integer,
  created_by        uuid,
  captured_at       timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organization_id, template_id) REFERENCES text_templates (organization_id, id) ON DELETE SET NULL (template_id)
);
CREATE INDEX captured_texts_captured_idx ON captured_texts (organization_id, captured_at DESC, id DESC);
CREATE INDEX captured_texts_expiry_idx ON captured_texts (captured_at);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['text_templates', 'captured_texts']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (organization_id = app_current_org()) WITH CHECK (organization_id = app_current_org())', t);
    EXECUTE format('CREATE POLICY owner_access ON %I TO %I USING (true) WITH CHECK (true)', t, current_user);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO veyra_marketing_app', t);
  END LOOP;
END $$;

-- Hourly cleanup also clears captured texts after 7 days.
CREATE OR REPLACE FUNCTION app_messaging_cleanup()
RETURNS TABLE (captured integer, payloads integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE c integer; t integer; p integer;
BEGIN
  DELETE FROM captured_emails WHERE captured_at < now() - interval '7 days';
  GET DIAGNOSTICS c = ROW_COUNT;
  DELETE FROM captured_texts WHERE captured_at < now() - interval '7 days';
  GET DIAGNOSTICS t = ROW_COUNT;
  DELETE FROM message_payloads WHERE created_at < now() - interval '7 days';
  GET DIAGNOSTICS p = ROW_COUNT;
  DELETE FROM inbound_webhooks WHERE received_at < now() - interval '30 days';
  RETURN QUERY SELECT c + t, p;
END $$;
