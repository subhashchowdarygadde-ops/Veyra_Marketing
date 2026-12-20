-- 0022 landing page analytics (Phase 5, slice 5b; content module).
--
-- Cookieless counts: nothing is stored in the visitor's browser and no visitor id outlives the day.
-- A visitor is counted once per page and day by a keyed hash of the day, page, address and browser,
-- kept only for that day (the key changes daily). Sources are the UTM source or the referring site.

CREATE TABLE landing_page_stats_daily (
  organization_id  uuid NOT NULL,
  page_id          uuid NOT NULL,
  day              date NOT NULL,
  views            integer NOT NULL DEFAULT 0,
  visitors         integer NOT NULL DEFAULT 0,
  PRIMARY KEY (page_id, day),
  FOREIGN KEY (organization_id, page_id) REFERENCES landing_pages (organization_id, id) ON DELETE CASCADE
);
CREATE INDEX landing_page_stats_org_idx ON landing_page_stats_daily (organization_id, day);

CREATE TABLE landing_page_sources_daily (
  organization_id  uuid NOT NULL,
  page_id          uuid NOT NULL,
  day              date NOT NULL,
  source           text NOT NULL CHECK (char_length(source) BETWEEN 1 AND 100),
  views            integer NOT NULL DEFAULT 0,
  PRIMARY KEY (page_id, day, source),
  FOREIGN KEY (organization_id, page_id) REFERENCES landing_pages (organization_id, id) ON DELETE CASCADE
);

-- Today's visitor hashes only; older rows are deleted by the hourly maintenance.
CREATE TABLE landing_page_visitors (
  organization_id  uuid NOT NULL,
  page_id          uuid NOT NULL,
  day              date NOT NULL,
  visitor_hash     bytea NOT NULL CHECK (length(visitor_hash) = 16),
  PRIMARY KEY (page_id, day, visitor_hash),
  FOREIGN KEY (organization_id, page_id) REFERENCES landing_pages (organization_id, id) ON DELETE CASCADE
);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['landing_page_stats_daily', 'landing_page_sources_daily', 'landing_page_visitors']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (organization_id = app_current_org()) WITH CHECK (organization_id = app_current_org())', t);
    EXECUTE format('CREATE POLICY owner_access ON %I TO %I USING (true) WITH CHECK (true)', t, current_user);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO veyra_marketing_app', t);
  END LOOP;
END $$;

-- Hourly maintenance (no tenant): drops visitor hashes of past days.
CREATE FUNCTION app_purge_page_visitors(p_before date) RETURNS integer
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = public AS $$
  WITH d AS (DELETE FROM landing_page_visitors WHERE day < p_before RETURNING 1) SELECT count(*)::integer FROM d
$$;
REVOKE ALL ON FUNCTION app_purge_page_visitors(date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_purge_page_visitors(date) TO veyra_marketing_app;

-- Submissions are counted per landing page from the form submission (which page it was sent on).
ALTER TABLE form_submissions ADD COLUMN landing_page_id uuid;
CREATE INDEX form_submissions_page_idx ON form_submissions (organization_id, landing_page_id, created_at)
  WHERE landing_page_id IS NOT NULL;
