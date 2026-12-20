-- 0029 A/B tests of subject lines (Phase 7, CMP-09; campaigns module). A share of the audience gets
-- subject A, an equal share subject B; after the waiting time the subject with the better open or
-- click rate goes to everyone else.

ALTER TABLE campaigns
  ADD COLUMN ab_test jsonb CHECK (ab_test IS NULL OR jsonb_typeof(ab_test) = 'object'),
  ADD COLUMN ab_decide_at timestamptz,
  ADD COLUMN ab_winner text CHECK (ab_winner IN ('a', 'b')),
  ADD COLUMN ab_decided_at timestamptz,
  ADD COLUMN ab_result jsonb;

ALTER TABLE campaign_recipients
  ADD COLUMN variant text CHECK (variant IN ('a', 'b', 'rest'));
ALTER TABLE campaign_recipients DROP CONSTRAINT campaign_recipients_status_check;
ALTER TABLE campaign_recipients ADD CONSTRAINT campaign_recipients_status_check
  CHECK (status IN ('pending', 'held', 'queued', 'excluded', 'skipped'));
