-- 0018 journey retries (Phase 4, slice 4c): a failed run can be retried from the step it stopped on;
-- the trace records it as its own outcome.
ALTER TABLE journey_run_steps DROP CONSTRAINT journey_run_steps_outcome_check;
ALTER TABLE journey_run_steps ADD CONSTRAINT journey_run_steps_outcome_check
  CHECK (outcome IN ('done', 'skipped', 'waiting', 'failed', 'goal', 'exited', 'retried'));
