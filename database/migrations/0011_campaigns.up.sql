-- 0011 campaigns (Phase 3, slice 3c part 1; campaigns module): email campaigns with their checklist,
-- approvals, the audience snapshot taken when sending starts, and the organization's campaign
-- settings. Requirements CMP-01 to CMP-08, EML-03; ARCHITECTURE.md §25.

-- One row per organization, created with defaults the first time it is read.
CREATE TABLE campaign_settings (
  organization_id     uuid PRIMARY KEY REFERENCES organizations(id) ON DELETE CASCADE,
  -- When true, a campaign needs a reviewer's approval before it can be launched (CMP-08).
  approval_required   boolean NOT NULL DEFAULT false,
  -- From this many recipients, launching asks the person to type the recipient count (CMP-05).
  confirm_threshold   integer NOT NULL DEFAULT 10000 CHECK (confirm_threshold BETWEEN 1 AND 100000000),
  updated_by          uuid,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER campaign_settings_updated_at BEFORE UPDATE ON campaign_settings FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE campaigns (
  id                   uuid PRIMARY KEY,
  organization_id      uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  brand_id             uuid NOT NULL,
  name                 text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 120),
  objective            text CHECK (char_length(objective) <= 500),
  channel              text NOT NULL DEFAULT 'email' CHECK (channel IN ('email')),
  status               text NOT NULL DEFAULT 'draft' CHECK (status IN
                         ('draft', 'in_review', 'scheduled', 'sending', 'paused', 'completed', 'cancelled', 'failed')),
  status_reason        text CHECK (char_length(status_reason) <= 500),
  -- The checklist (CMP-02).
  sender_identity_id   uuid,
  subject              text NOT NULL DEFAULT '' CHECK (char_length(subject) <= 200),
  preheader            text NOT NULL DEFAULT '' CHECK (char_length(preheader) <= 200),
  document             jsonb NOT NULL CHECK (jsonb_typeof(document) = 'object'),
  template_id          uuid,
  -- {"include_lists": [], "include_segments": [], "exclude_lists": [], "exclude_segments": []}
  audience             jsonb NOT NULL CHECK (jsonb_typeof(audience) = 'object'),
  -- {"source": "...", "medium": "...", "campaign": "..."} added to links, or null.
  utm                  jsonb CHECK (utm IS NULL OR jsonb_typeof(utm) = 'object'),
  -- Null: send when launched.
  scheduled_at         timestamptz,
  -- Approvals (CMP-08). Any change to the campaign clears an approval.
  approval_status      text CHECK (approval_status IN ('pending', 'approved', 'rejected')),
  submitted_by         uuid,
  approved_by          uuid,
  -- Bumped by every change to what recipients receive; a test send records the version it sent.
  content_version      integer NOT NULL DEFAULT 1,
  tested_version       integer,
  -- The snapshot (CMP-03), taken when sending starts.
  recipient_count      integer,
  excluded_count       integer,
  exclusions           jsonb,
  queued_count         integer NOT NULL DEFAULT 0,
  launched_by          uuid,
  launched_at          timestamptz,
  sending_started_at   timestamptz,
  finished_at          timestamptz,
  archived_at          timestamptz,
  version              integer NOT NULL DEFAULT 1,
  created_by           uuid,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, brand_id) REFERENCES brands (organization_id, id),
  FOREIGN KEY (organization_id, sender_identity_id) REFERENCES sender_identities (organization_id, id)
    ON DELETE SET NULL (sender_identity_id),
  FOREIGN KEY (organization_id, template_id) REFERENCES email_templates (organization_id, id)
    ON DELETE SET NULL (template_id)
);
CREATE TRIGGER campaigns_updated_at BEFORE UPDATE ON campaigns FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE INDEX campaigns_updated_idx ON campaigns (organization_id, updated_at DESC, id DESC);
CREATE INDEX campaigns_status_idx ON campaigns (organization_id, status);

-- Who gets the campaign: one row per contact in the audience, eligible (pending, then queued) or
-- excluded with the reason. Erasing a contact removes its row; the counts stay on the campaign.
CREATE TABLE campaign_recipients (
  organization_id  uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  campaign_id      uuid NOT NULL,
  contact_id       uuid NOT NULL,
  email            citext,
  status           text NOT NULL CHECK (status IN ('pending', 'queued', 'excluded', 'skipped')),
  reason           text CHECK (char_length(reason) <= 100),
  message_id       uuid,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (campaign_id, contact_id),
  FOREIGN KEY (organization_id, campaign_id) REFERENCES campaigns (organization_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organization_id, contact_id) REFERENCES contacts (organization_id, id) ON DELETE CASCADE
);
CREATE TRIGGER campaign_recipients_updated_at BEFORE UPDATE ON campaign_recipients FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE INDEX campaign_recipients_status_idx ON campaign_recipients (campaign_id, status, contact_id);
CREATE INDEX campaign_recipients_contact_idx ON campaign_recipients (organization_id, contact_id);

-- The review trail: submissions, approvals, rejections (with comments) and withdrawals.
CREATE TABLE campaign_reviews (
  id               uuid PRIMARY KEY,
  organization_id  uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  campaign_id      uuid NOT NULL,
  action           text NOT NULL CHECK (action IN ('submitted', 'approved', 'rejected', 'withdrawn')),
  comment          text CHECK (char_length(comment) <= 2000),
  user_id          uuid,
  created_at       timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organization_id, campaign_id) REFERENCES campaigns (organization_id, id) ON DELETE CASCADE
);
CREATE INDEX campaign_reviews_campaign_idx ON campaign_reviews (campaign_id, created_at);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['campaign_settings', 'campaigns', 'campaign_recipients', 'campaign_reviews']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (organization_id = app_current_org()) WITH CHECK (organization_id = app_current_org())', t);
    EXECUTE format('CREATE POLICY owner_access ON %I TO %I USING (true) WITH CHECK (true)', t, current_user);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO veyra_marketing_app', t);
  END LOOP;
END $$;
