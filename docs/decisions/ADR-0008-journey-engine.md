# ADR-0008: Journey engine as a durable state machine on Postgres

Status: **Proposed** (17 Dec 2026)

**Context.** Journeys need reliable delays (days), event waits, branching, idempotency, retries, versioning and debuggability [§12], without a distributed workflow platform.

**Options.** (a) In-house engine on Postgres + Graphile Worker. (b) Temporal. (c) AWS Step Functions per run.

**Decision.** (a).
- `journey_versions` hold immutable validated definitions. Drafts are editable; publishing snapshots.
- `journey_runs` = one contact on one version: status (active, waiting, completed, exited, goal_reached, failed, cancelled), current node, context.
- `journey_run_steps` = append-only execution log (node, outcome, reason, timings, attempt, linked message id).
- Execution = one job per step with `job_key = run_id:step_seq`; waits use `run_at`; event waits register in `journey_waits` and are resolved by the event router or a timeout job.
- Retries with exponential backoff per action type; after max attempts the run is `failed` with error detail and appears in monitoring and Home.
- Pause journey = stop entries and hold step jobs (re-scheduled on resume); runs keep their position.
- Migrating active runs to a new version is explicit and only at nodes whose ids exist in both versions.

**Reasoning.** Step Functions costs per state transition and splits state from our DB; Temporal adds a cluster to operate. Expected scale at launch (≤ 10M step executions/month) is comfortably within Postgres + worker capacity.

**Re-evaluate** if step executions exceed ~50M/month or p95 step latency for "immediate" steps exceeds 60 s.
