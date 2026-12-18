-- Reverts 0008_content.
DROP FUNCTION IF EXISTS app_find_file(uuid);
DROP TABLE IF EXISTS saved_sections, email_templates CASCADE;
ALTER TABLE brands DROP COLUMN IF EXISTS kit;
