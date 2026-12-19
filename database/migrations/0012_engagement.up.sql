-- 0012 engagement (Phase 3, slice 3c part 2): click and open tracking (messaging module), sending at
-- each contact's local time and a per-organization send rate (campaigns, messaging).

-- A web link of one campaign (or other source) that is tracked. One row per distinct address, so a
-- tracked link in an email is a short signed token naming the message and the link, not the address.
CREATE TABLE tracked_links (
  id               uuid PRIMARY KEY,
  organization_id  uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  source_type      text NOT NULL CHECK (source_type IN ('campaign', 'journey')),
  source_id        uuid NOT NULL,
  url              text NOT NULL CHECK (url ~ '^https?://' AND char_length(url) <= 2048),
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, source_type, source_id, url)
);

-- Counts for reports: one row per message and link, with the first and latest click.
CREATE TABLE link_clicks (
  organization_id  uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  message_id       uuid NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  link_id          uuid NOT NULL REFERENCES tracked_links(id) ON DELETE CASCADE,
  clicks           integer NOT NULL DEFAULT 1,
  first_at         timestamptz NOT NULL DEFAULT now(),
  last_at          timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (message_id, link_id)
);
CREATE INDEX link_clicks_link_idx ON link_clicks (organization_id, link_id);

ALTER TABLE messages ADD COLUMN first_opened_at timestamptz;
ALTER TABLE messages ADD COLUMN first_clicked_at timestamptz;

-- At most this many marketing emails an hour for the organization (null: no limit of its own).
ALTER TABLE sending_policies ADD COLUMN max_per_hour integer CHECK (max_per_hour BETWEEN 100 AND 1000000);

ALTER TABLE campaigns ADD COLUMN track_clicks boolean NOT NULL DEFAULT true;
ALTER TABLE campaigns ADD COLUMN track_opens boolean NOT NULL DEFAULT false;
-- 'organization': everyone at scheduled_at. 'contact_local': each contact at the same clock time as
-- scheduled_at shows in the organization's time zone, in their own time zone.
ALTER TABLE campaigns ADD COLUMN send_time text NOT NULL DEFAULT 'organization'
  CHECK (send_time IN ('organization', 'contact_local'));
-- When the recipient's email is due (contact-local sending); null: as soon as possible.
ALTER TABLE campaign_recipients ADD COLUMN send_at timestamptz;
CREATE INDEX campaign_recipients_due_idx ON campaign_recipients (campaign_id, send_at) WHERE status = 'pending';

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['tracked_links', 'link_clicks']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (organization_id = app_current_org()) WITH CHECK (organization_id = app_current_org())', t);
    EXECUTE format('CREATE POLICY owner_access ON %I TO %I USING (true) WITH CHECK (true)', t, current_user);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO veyra_marketing_app', t);
  END LOOP;
END $$;
