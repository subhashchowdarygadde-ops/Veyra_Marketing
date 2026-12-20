DELETE FROM journey_run_steps WHERE outcome = 'retried';
ALTER TABLE journey_run_steps DROP CONSTRAINT journey_run_steps_outcome_check;
ALTER TABLE journey_run_steps ADD CONSTRAINT journey_run_steps_outcome_check
  CHECK (outcome IN ('done', 'skipped', 'waiting', 'failed', 'goal', 'exited'));
