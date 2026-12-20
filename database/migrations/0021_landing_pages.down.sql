-- Reverts 0021_landing_pages.
DROP FUNCTION IF EXISTS app_find_published_page(text, text);
ALTER TABLE IF EXISTS landing_pages DROP CONSTRAINT IF EXISTS landing_pages_published_version_fk;
DROP TABLE IF EXISTS landing_page_versions;
DROP TABLE IF EXISTS landing_pages;
