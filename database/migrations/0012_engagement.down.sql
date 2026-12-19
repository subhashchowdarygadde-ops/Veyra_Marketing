-- Reverts 0012_engagement.
DROP INDEX IF EXISTS campaign_recipients_due_idx;
ALTER TABLE campaign_recipients DROP COLUMN IF EXISTS send_at;
ALTER TABLE campaigns DROP COLUMN IF EXISTS send_time, DROP COLUMN IF EXISTS track_opens, DROP COLUMN IF EXISTS track_clicks;
ALTER TABLE sending_policies DROP COLUMN IF EXISTS max_per_hour;
ALTER TABLE messages DROP COLUMN IF EXISTS first_clicked_at, DROP COLUMN IF EXISTS first_opened_at;
DROP TABLE IF EXISTS link_clicks, tracked_links CASCADE;
