-- Reverts 0024_page_domains (pages fall back to the platform address).
DROP FUNCTION IF EXISTS app_find_domain_page(text, text);
ALTER TABLE landing_pages DROP CONSTRAINT IF EXISTS landing_pages_domain_fkey;
DROP INDEX IF EXISTS landing_pages_domain_idx;
ALTER TABLE landing_pages DROP COLUMN IF EXISTS domain_id;
DROP TABLE IF EXISTS page_domains;
