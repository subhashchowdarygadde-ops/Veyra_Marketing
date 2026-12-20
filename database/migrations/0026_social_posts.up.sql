-- 0026 social posts (Phase 6, SOC-01; social module): drafts, review and the calendar.
--
-- A post is written once for one or more networks, checked against each network's rules, sent for
-- review and approved by someone who may publish. Publishing needs connected accounts, which need
-- each network's app review: until then an approved post waits, and nothing is ever marked
-- published unless the network confirms it (later slice).

CREATE TABLE social_posts (
  id               uuid PRIMARY KEY,
  organization_id  uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  brand_id         uuid NOT NULL,
  networks         text[] NOT NULL CHECK (
                     cardinality(networks) BETWEEN 1 AND 4
                     AND networks <@ ARRAY['linkedin', 'facebook', 'instagram', 'x']::text[]),
  body             text NOT NULL DEFAULT '' CHECK (char_length(body) <= 63206),
  media_file_ids   uuid[] NOT NULL DEFAULT '{}' CHECK (cardinality(media_file_ids) <= 10),
  link_url         text CHECK (char_length(link_url) <= 2000),
  scheduled_at     timestamptz,
  status           text NOT NULL DEFAULT 'draft'
                     CHECK (status IN ('draft', 'in_review', 'approved', 'archived')),
  issue_count      integer NOT NULL DEFAULT 0,
  review_note      text CHECK (char_length(review_note) <= 1000),
  submitted_by     uuid,
  submitted_at     timestamptz,
  approved_by      uuid,
  approved_at      timestamptz,
  version          integer NOT NULL DEFAULT 1,
  created_by       uuid,
  updated_by       uuid,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, brand_id) REFERENCES brands (organization_id, id),
  CHECK ((status = 'approved') = (approved_at IS NOT NULL))
);
CREATE TRIGGER social_posts_updated_at BEFORE UPDATE ON social_posts FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE INDEX social_posts_calendar_idx ON social_posts (organization_id, scheduled_at) WHERE status <> 'archived';

ALTER TABLE social_posts ENABLE ROW LEVEL SECURITY;
ALTER TABLE social_posts FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON social_posts USING (organization_id = app_current_org()) WITH CHECK (organization_id = app_current_org());
DO $$ BEGIN
  EXECUTE format('CREATE POLICY owner_access ON social_posts TO %I USING (true) WITH CHECK (true)', current_user);
END $$;
GRANT SELECT, INSERT, UPDATE, DELETE ON social_posts TO veyra_marketing_app;
