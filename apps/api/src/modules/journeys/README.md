# journeys

**Responsibility.** Automated journeys (JRN-02 to JRN-07, ADR-0008): drafts of a definition (trigger, entry rule, goal, exit condition, steps), validation, publishing immutable versions, pause, resume and archive, and the engine that moves each contact through the version they entered, with a per-contact trace.

| Layer | Files |
|---|---|
| Domain | `domain/definition.ts` (schema of the definition, validator, references, next time of day), `domain/evaluate.ts` (conditions over a contact's facts) |
| Application | `application/journey-service.ts` (drafts, validation, publish, pause, resume, archive, versions, runs, trace, cancel), `application/engine.ts` (router and steps, worker), `application/runs.ts` (step log, ending a run, job scheduling), `application/ports.ts` |
| Presentation | `presentation/routes.ts` (`/journeys…`, `/journey-runs…`) |
| Jobs | `journeys:route` (every minute, outbox consumer `journeys`), `journeys:step` (job key `journey-run:{id}`, 5 attempts); handlers in `apps/api/src/jobs.ts`, run by `apps/worker` |
| Tests | `apps/api/test/journeys.test.ts`, `tenant-isolation.test.ts` |

**Owns tables:** `journeys`, `journey_versions`, `journey_runs`, `journey_run_steps`, `journey_waits`. Reads contacts with their tags, lists and segment memberships (entry, conditions, personalization), tags, lists, segments, forms, campaigns and email templates (references), the messages its runs sent (clicked and opened conditions), `organizations` (time zone) and `users` (who published).

**Depends on:** `content`, `consent`, `messaging` and `audience` through `JourneyPorts` (`apps/api/src/journey-ports.ts`).

**Rules.**
- A run stays on the version it entered; publishing never changes running contacts.
- At most one run in progress per contact and journey, and one entry per triggering event; entry rules once, every time or once per N days.
- The goal and the exit condition are checked before every step, and at the end.
- Emails follow the campaign rules: sending pause, daily and hourly limits (the run waits), frequency cap, consent and suppression (the email is skipped with the reason), unsubscribe link and one-click headers; idempotency key `journey:{run}:{step}`.
- A job is one transaction: a failing step leaves nothing half done and is retried; after the last attempt the run is failed with the error in its trace.
- A paused journey takes no new contacts and holds its runs; resuming continues them.

Since 4c: counts per step (`stats`), retry of failed runs, moving runs to the published version (`migrate`) and test runs of the draft (`application/test-run.ts`, which writes nothing).

Since 4d part 1: custom-event and date triggers (`journeys:dates`, every 5 minutes), waits for a tracked event and the team notification step (`domain/notify.ts`).

Since 4d part 2: playbooks (`domain/playbooks.ts`, `GET /journey-playbooks`, `POST /journeys` with `playbook`) and the journey report (`GET /journeys/{id}/report`).

Known limitations: the report is computed on request and has no charts.
