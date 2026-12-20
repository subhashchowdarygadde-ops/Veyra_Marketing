-- 0017 journeys (Phase 4, slice 4a; journeys module): journey drafts and their immutable published
-- versions, runs (one contact on one version), the append-only step log and event waits.
-- Requirements JRN-02 to JRN-07; ADR-0008; ARCHITECTURE.md §32.

CREATE TABLE journeys (
  id                    uuid PRIMARY KEY,
  organization_id       uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  brand_id              uuid NOT NULL,
  name                  text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 120),
  description           text CHECK (char_length(description) <= 500),
  status                text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'active', 'paused', 'archived')),
  -- The draft definition, validated by the application (journeys/domain/definition.ts).
  draft                 jsonb NOT NULL CHECK (jsonb_typeof(draft) = 'object'),
  published_version_id  uuid,
  -- The published version's trigger, so the event router finds the journeys an event starts.
  trigger_type          text,
  version               integer NOT NULL DEFAULT 1,
  created_by            uuid,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  archived_at           timestamptz,
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, brand_id) REFERENCES brands (organization_id, id)
);
CREATE TRIGGER journeys_updated_at BEFORE UPDATE ON journeys FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE INDEX journeys_updated_idx ON journeys (organization_id, updated_at DESC, id DESC);
CREATE INDEX journeys_trigger_idx ON journeys (organization_id, trigger_type) WHERE status = 'active';

CREATE TABLE journey_versions (
  id               uuid PRIMARY KEY,
  organization_id  uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  journey_id       uuid NOT NULL,
  number           integer NOT NULL CHECK (number >= 1),
  -- The definition as published, with each email's content copied in: never changed afterwards.
  definition       jsonb NOT NULL CHECK (jsonb_typeof(definition) = 'object'),
  published_by     uuid,
  published_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, id),
  UNIQUE (journey_id, number),
  FOREIGN KEY (organization_id, journey_id) REFERENCES journeys (organization_id, id) ON DELETE CASCADE
);
ALTER TABLE journeys ADD FOREIGN KEY (organization_id, published_version_id)
  REFERENCES journey_versions (organization_id, id) ON DELETE SET NULL (published_version_id) DEFERRABLE INITIALLY DEFERRED;

-- One contact going through one version of a journey.
CREATE TABLE journey_runs (
  id                uuid PRIMARY KEY,
  organization_id   uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  journey_id        uuid NOT NULL,
  version_id        uuid NOT NULL,
  contact_id        uuid NOT NULL,
  status            text NOT NULL DEFAULT 'active' CHECK (status IN
                      ('active', 'waiting', 'completed', 'exited', 'goal_reached', 'failed', 'cancelled')),
  current_node      text CHECK (char_length(current_node) <= 64),
  step_seq          integer NOT NULL DEFAULT 0,
  -- When a waiting run continues (a wait, or the timeout of an event wait).
  wake_at           timestamptz,
  -- The domain event that started it (null for test runs): entering twice on one event is impossible.
  trigger_event_id  uuid,
  end_reason        text CHECK (char_length(end_reason) <= 500),
  entered_at        timestamptz NOT NULL DEFAULT now(),
  ended_at          timestamptz,
  updated_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, id),
  UNIQUE (journey_id, trigger_event_id),
  FOREIGN KEY (organization_id, journey_id) REFERENCES journeys (organization_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organization_id, version_id) REFERENCES journey_versions (organization_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organization_id, contact_id) REFERENCES contacts (organization_id, id) ON DELETE CASCADE
);
CREATE TRIGGER journey_runs_updated_at BEFORE UPDATE ON journey_runs FOR EACH ROW EXECUTE FUNCTION set_updated_at();
-- At most one run in progress per contact and journey.
CREATE UNIQUE INDEX journey_runs_live_key ON journey_runs (journey_id, contact_id) WHERE status IN ('active', 'waiting');
CREATE INDEX journey_runs_contact_idx ON journey_runs (organization_id, contact_id, entered_at DESC);
CREATE INDEX journey_runs_journey_idx ON journey_runs (journey_id, status, entered_at DESC);

-- What each step did (append-only): the per-contact trace (JRN-07).
CREATE TABLE journey_run_steps (
  id               uuid PRIMARY KEY,
  organization_id  uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  run_id           uuid NOT NULL,
  seq              integer NOT NULL,
  node_id          text NOT NULL CHECK (char_length(node_id) <= 64),
  node_type        text NOT NULL CHECK (char_length(node_type) <= 40),
  outcome          text NOT NULL CHECK (outcome IN ('done', 'skipped', 'waiting', 'failed', 'goal', 'exited')),
  reason           text CHECK (char_length(reason) <= 500),
  next_node        text CHECK (char_length(next_node) <= 64),
  message_id       uuid,
  attempt          integer NOT NULL DEFAULT 1,
  occurred_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (run_id, seq),
  FOREIGN KEY (organization_id, run_id) REFERENCES journey_runs (organization_id, id) ON DELETE CASCADE
);

-- A run waiting for an event (wait for event, JRN-04), until it happens or the timeout.
CREATE TABLE journey_waits (
  run_id           uuid PRIMARY KEY,
  organization_id  uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  contact_id       uuid NOT NULL,
  node_id          text NOT NULL CHECK (char_length(node_id) <= 64),
  event_type       text NOT NULL CHECK (char_length(event_type) <= 100),
  timeout_at       timestamptz NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organization_id, run_id) REFERENCES journey_runs (organization_id, id) ON DELETE CASCADE
);
CREATE INDEX journey_waits_event_idx ON journey_waits (organization_id, event_type, contact_id);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['journeys', 'journey_versions', 'journey_runs', 'journey_run_steps', 'journey_waits']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (organization_id = app_current_org()) WITH CHECK (organization_id = app_current_org())', t);
    EXECUTE format('CREATE POLICY owner_access ON %I TO %I USING (true) WITH CHECK (true)', t, current_user);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO veyra_marketing_app', t);
  END LOOP;
END $$;
