-- Reverts 0029_ab_tests. Held recipients (waiting for a test result) are skipped first.
UPDATE campaign_recipients SET status = 'skipped', reason = 'cancelled' WHERE status = 'held';
ALTER TABLE campaign_recipients DROP CONSTRAINT campaign_recipients_status_check;
ALTER TABLE campaign_recipients ADD CONSTRAINT campaign_recipients_status_check
  CHECK (status IN ('pending', 'queued', 'excluded', 'skipped'));
ALTER TABLE campaign_recipients DROP COLUMN IF EXISTS variant;
ALTER TABLE campaigns
  DROP COLUMN IF EXISTS ab_result,
  DROP COLUMN IF EXISTS ab_decided_at,
  DROP COLUMN IF EXISTS ab_winner,
  DROP COLUMN IF EXISTS ab_decide_at,
  DROP COLUMN IF EXISTS ab_test;
