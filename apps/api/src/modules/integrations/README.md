# integrations

**Responsibility.** Outbound webhooks (INT-03): endpoints subscribed to event types, deliveries from the outbox, signatures, retries for 72 hours, the delivery log, replay and test sends. Later: VEYRA app connections and inbound VEYRA events (Phase 7).

| Layer | Files |
|---|---|
| Domain | `domain/webhooks.ts` (limits, event types, secrets, signature, retry schedule, address checks) |
| Application | `application/webhook-service.ts` (endpoints, fan-out, delivery, log, replay, maintenance) |
| Infrastructure | `infrastructure/webhook-sender.ts` (HTTP client: DNS check, pinned connection, no redirects, 10 s, 1 KB) |
| Presentation | `presentation/routes.ts` (`/webhook-event-types`, `/webhook-endpoints…`, `/webhook-deliveries…`) |
| Jobs | `integrations:fan_out` (every minute), `integrations:deliver` (one per delivery), `integrations:maintenance` (hourly); handlers in `apps/api/src/jobs.ts`, run by `apps/worker` |
| Tests | `apps/api/test/webhooks.test.ts`, `tenant-isolation.test.ts`, `apps/worker/test/tasks.test.ts`, `apps/web/e2e/webhooks.spec.ts` |

**Owns tables:** `webhook_endpoints`, `webhook_deliveries`. Reads `outbox_events` (as the outbox consumer `webhooks`).

**Depends on:** shared kernel only (outbox, jobs, audit, crypto).

**Rules.**
- Managing endpoints needs `developers.manage` on all brands; every change is audited. At most 20 endpoints per organization.
- The secret is shown once (create, rotate) and stored sealed; the API only returns its last four characters.
- An endpoint gets only events that happened after it was created. One delivery per (endpoint, event).
- Only 2xx counts as delivered. Retries after 1, 5, 15, 60, 180, 360, then every 720 minutes, until 72 hours; then `failed`. An endpoint with no success in those 72 hours is switched off.
- Endpoints must be public `https` addresses, checked when saved and at send time; `WEBHOOKS_ALLOW_PRIVATE` (tests) is refused in production.

Known limitations: no staff alert when an endpoint is switched off (comes with notifications).
