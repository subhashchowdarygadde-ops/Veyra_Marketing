# tracking

**Responsibility.** The tracking API (`/track`, `/identify`), anonymous visitors, the contact activity timeline (`contact_events`) and the projection of other modules' domain events onto it. Website tracking sites and the public collect endpoint for the browser snippet (`/t.js`, 5b). Later: behaviour conditions for segments and journeys.

| Layer | Files |
|---|---|
| Domain | `domain/events.ts` (event names, reserved prefixes, property and time limits, which domain events go on the timeline) |
| Application | `application/tracking-service.ts` (track, identify, timeline, event names, timeline projection, partition maintenance, `ActivityPort` for audience); `application/site-service.ts` (tracking sites, collect, `linkVisitor` port for forms) |
| Presentation | `presentation/routes.ts` (`/track`, `/identify`, `/contacts/{id}/timeline`, `/event-definitions`); `presentation/site-routes.ts` (`/tracking-sites`, `/public/collect/{key}`) |
| Jobs | `tracking:project_timeline` (every minute), `tracking:maintenance` (hourly); handlers in `apps/api/src/jobs.ts`, run by `apps/worker` |
| Tests | `apps/api/test/tracking.test.ts`, `unit/tracking-rules.test.ts`, `tenant-isolation.test.ts`, `apps/worker/test/tasks.test.ts`, `apps/web/e2e/tracking.spec.ts`, `tracking-sites.test.ts`, `apps/web/e2e/website-tracking.spec.ts` |

**Owns tables:** `contact_events` (partitioned by month), `anonymous_profiles`, `event_definitions`, `tracking_sites`. Reads `contacts` (projected activity only for contacts that exist). Consumes `outbox_events` as consumer `timeline`.

**Depends on:** `audience` through `ContactService` (match by identifier, upsert for identify, last activity). Serves `audience` through `ActivityPort` (merge, data subject export).

**Rules.**
- Events need a contact (id, email, phone or external id of an existing contact) or an anonymous id. A batch of up to 100 is recorded whole or not at all. Names `^[a-z][a-z0-9_.]{0,63}$`; system prefixes are reserved. At most 50 properties and 8 KB, dated within the last 30 days. `event_id` plus `occurred_at` makes a retry count once.
- Each recorded event of a known contact is also published as `contact.event_tracked` (name only, not the properties), which starts and resumes journeys (4d). Events of anonymous visitors that are attributed later by `/identify` are not published again.
- `/identify` creates or updates the contact like `/contacts/upsert` and attributes the visitor's anonymous events to it.
- Domain events about one contact (see `TIMELINE_EVENTS`) are copied onto the timeline within a minute, once each.
- Erasing a contact deletes its activity and anonymous profiles (cascade). A merge moves them to the survivor; undoing the merge leaves them there.

Known limitations: browser events do not start journeys yet; events older than 30 days cannot be sent; projected activity is limited to outbox events from the last 7 days (older ones were never projected because this module did not exist yet).
