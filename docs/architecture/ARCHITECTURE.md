# Technical Architecture

Status: Phase 0 design; stack (D-02), region (D-01) and tenancy/brands (D-03) **accepted** 17 Dec 2026. Decisions are recorded as ADRs in [../decisions/](../decisions/).

## 1. System context

```mermaid
flowchart LR
  subgraph Users
    Staff[Customer staff<br/>browser]
    Contacts[Our customers' contacts<br/>email / browser]
    Dev[Customer developers<br/>servers]
  end
  subgraph VEYRA_Marketing[VEYRA Marketing]
    Web[apps/web<br/>Next.js]
    API[apps/api<br/>Fastify]
    Worker[apps/worker<br/>jobs + schedulers]
    DB[(PostgreSQL 16<br/>RLS)]
    S3[(S3<br/>assets, exports)]
  end
  Staff --> Web --> API
  Contacts -- clicks, forms, pages, preference centre --> Web
  Contacts -- tracking, form submit --> API
  Dev -- REST, track/identify --> API
  API <--> DB
  Worker <--> DB
  API --> S3
  Worker --> S3
  Worker -- send --> ESP[Email provider<br/>Amazon SES]
  ESP -- delivery/bounce/complaint webhooks --> API
  Worker -- SMS/WhatsApp (P1) --> MsgProv[Messaging providers]
  Worker -- publish (P1) --> Social[Social network APIs]
  Worker -- outbound webhooks / events --> Sales[VEYRA Sales<br/>other apps]
  Sales -- conversion events --> API
  Hub[VEYRA Hub<br/>future OIDC + entitlements] -. SSO, org identity .-> API
```

VEYRA Marketing never reads another VEYRA application's database and runs fully without VEYRA Sales or Hub being present [Confirmed §3].

## 2. Deployables (one repository, three processes)

| Deployable | Responsibility | Scales on |
|---|---|---|
| `apps/web` | Next.js (App Router). Authenticated app (`(app)` routes), auth pages, and the public runtime pages (`(runtime)`: hosted forms, landing pages, preference centre, unsubscribe confirmations). Server components call the API; no direct DB access. | Requests |
| `apps/api` | Fastify HTTP API: app API (`/api/v1`), public API for integrations, public runtime endpoints (click redirect, pixel, form submit, track), provider webhooks. Writes to DB and enqueues jobs transactionally. | Requests |
| `apps/worker` | Graphile Worker job runners and cron: audience preparation, dispatch, rendering, provider calls, webhook processing, journey steps, segment refresh, imports/exports, rollups, outbox relay, retention. | Queue depth |

All three share the same `packages/*` and module code; the worker imports module application services, never HTTP routes. The same container image runs `api` or `worker` by command, as in VEYRA Sales.

## 3. Layers [Confirmed §21]

| Layer | Lives in | May depend on | Never |
|---|---|---|---|
| Presentation (web) | `apps/web/src/modules/<module>` | `packages/ui`, `packages/api-client`, `packages/validation` | Import API module code or SQL |
| Presentation (API) | `apps/api/src/modules/<module>/presentation` (routes, DTO schemas) | Its module's application layer | Contain business rules or SQL |
| Application | `.../<module>/application` (commands, queries, services, ports) | Its domain, other modules' **public interface** (`index.ts`), shared kernel | Import another module's internals |
| Domain | `.../<module>/domain` (entities, value objects, rules, state machines, domain events) | Nothing but the shared kernel | I/O of any kind |
| Infrastructure | `.../<module>/infrastructure` (repositories, provider adapters, queue adapters) | Kysely, SDKs | Leak SDK types upward |

Trace for every feature: **UI page → api-client → route → command/query → domain rule → repository → table**. Each module README lists these paths.

## 4. Backend modules and dependency rules

Full catalogue: [MODULE_CATALOG.md](MODULE_CATALOG.md).

```mermaid
flowchart TB
  identity --> organization
  organization --> audit
  subgraph Core
    audience[audience<br/>contacts, fields, tags, lists]
    consent
    segmentation
    events[tracking & events]
  end
  organization --> audience
  audience --> consent
  audience --> segmentation
  events --> audience
  segmentation --> events
  content[content<br/>templates, blocks, assets, brands]
  messaging[messaging<br/>pipeline + channel adapters]
  messaging --> consent
  messaging --> content
  campaigns --> segmentation
  campaigns --> messaging
  journeys --> messaging
  journeys --> segmentation
  forms[forms & pages] --> audience
  forms --> consent
  social --> content
  analytics -. reads rollups .-> events
  integrations -. subscribes to outbox .-> Core
```

Rules (checked in CI by `eslint-plugin-boundaries` / dependency-cruiser):
1. A module imports another module only through its `index.ts` public interface.
2. No cycles. Where two modules need each other, the lower one publishes a **domain event** and the higher one reacts (e.g. `messaging` emits `message.clicked`; `journeys` and `segmentation` consume it).
3. Each table has exactly one owning module; only that module's repositories write it. Reads across modules go through the owner's query service or a read model built from events.
4. `analytics` reads only rollup/read-model tables, never transactional tables directly.

## 5. Data access and query architecture

- **Kysely** typed query builder over `pg`, with types generated from the migrated schema (`kysely-codegen`) in CI. Raw SQL allowed in repositories through Kysely's `sql` tag (parameterised) for CTEs, partitions and `FOR UPDATE SKIP LOCKED`.
- **Tenant context:** every request/job opens a transaction with `SET LOCAL app.org_id` (same `withTenant` pattern as VEYRA Sales). The application role is subject to `FORCE ROW LEVEL SECURITY`. Repositories also filter by `organization_id` explicitly (belt and braces, and index use).
- **Commands vs queries:** command handlers load aggregates through repositories and write in one transaction with outbox events and job enqueues; query services return DTOs with selected columns only, cursor pagination (`(sort_key, id)` keyset), server-side filter/sort.
- **Segment compiler:** segment rule JSON (validated by Zod) → typed AST → Kysely query. Only whitelisted fields/operators; custom fields map to typed JSONB paths with expression indexes created when a field is flagged "usable in segments". Never string-concatenated SQL.
- **Large sets:** never loaded into memory. Audience preparation streams with `INSERT … SELECT` into `campaign_recipients` in batches of 10k keyed by contact id ranges; exports stream with a server-side cursor to S3 multipart upload.
- **Search:** PostgreSQL `pg_trgm` GIN indexes on name/email and `tsvector` for content titles; a unified `/search` query fans out to modules' search ports with per-module limits. An external search engine is deferred until p95 search > 500 ms at the launch scale target ([ADR-0005](../decisions/ADR-0005-events-and-analytics-storage.md)).
- **Reporting:** rollup tables (`campaign_metrics_daily`, `journey_node_metrics_daily`, `audience_metrics_daily`, `form_metrics_daily`) updated incrementally by jobs from message/contact events; dashboards read only rollups.

## 6. Background processing

**Graphile Worker** on the same PostgreSQL ([ADR-0002](../decisions/ADR-0002-technology-stack.md)): transactional enqueue (a job commits with the business write), `job_key` de-duplication, run-at scheduling for waits, cron, exponential backoff, named queues for serialisation.

| Queue / task family | Examples | Concurrency control |
|---|---|---|
| `dispatch:*` | `campaign.prepare_audience`, `campaign.dispatch_batch`, `message.send` | Per-org token bucket + per-provider rate limit stored in `rate_limits` table; batch size adapts to provider throttling |
| `journey:*` | `journey.enter`, `journey.step` | `job_key = run_id:step_seq` makes each step idempotent |
| `ingest:*` | `provider_webhook.process`, `event.ingest_batch` | Raw payload stored first (`inbound_webhooks`), processing is retryable |
| `audience:*` | `import.process_chunk`, `segment.refresh`, `bulk.tag` | Chunked; progress rows for UI |
| `analytics:*` | `rollup.campaign`, `rollup.daily` | Cron + event-driven |
| `platform:*` | `outbox.relay`, `webhook.deliver`, `retention.purge`, `export.build` | Per-subscription ordering where needed |

Failures after max attempts move to a **dead-letter** status visible in Settings → Operations (internal ops view for VEYRA staff in Phase 8) with retry/discard actions. Backpressure: dispatchers check provider and org buckets and re-schedule with delay instead of failing.

Thresholds to revisit (documented, not built): move queueing to SQS if job throughput > 2,000 jobs/s sustained or Postgres CPU from queue > 30%.

## 7. Messaging pipeline ([ADR-0007](../decisions/ADR-0007-messaging-pipeline.md))

```mermaid
sequenceDiagram
  participant C as Campaign / Journey
  participant M as messaging.Pipeline
  participant E as Eligibility (consent, suppression, caps, quiet hours)
  participant R as Renderer (Liquid + MJML)
  participant L as Rate limiter
  participant A as Channel adapter (SES)
  participant P as Provider
  C->>M: createIntents(recipients, content ref, category)
  M->>E: check(contact, channel, purpose)
  E-->>M: eligible / skipped(reason)
  M->>R: render(content version, contact context)
  M->>L: acquire(org, provider)
  M->>A: send(normalised message, idempotency key)
  A->>P: provider API
  P-->>A: accepted (provider message id)
  A-->>M: ProviderResult{accepted|rejected|retryable}
  P-->>M: webhook → normalised MessageEvent (delivered, bounced, complained…)
```

Channel-specific logic stays in adapters: `EmailAdapter`, `SmsAdapter`, `WhatsAppAdapter`, `PushAdapter`, each implementing `send()`, `parseWebhook()`, `verifyWebhook()`, `capabilities()`. The campaign engine and journey engine only know `MessageIntent` and `MessageEvent`.

## 8. Journey engine ([ADR-0008](../decisions/ADR-0008-journey-engine.md))

- Definition (`journey_versions.definition` JSONB: nodes, edges, settings) is validated by a domain validator before publish and becomes immutable.
- Entry: trigger events are matched by a `journey_triggers` index (event type + org) → `journey.enter` job → `journey_runs` row (unique per journey version + contact unless re-entry allowed).
- Each step executes one node, writes a `journey_run_steps` row, and schedules the next job (immediately, or `run_at` for waits). Wait-for-event nodes register a `journey_waits` row consumed by the event router, with a timeout job.
- Goals and exit conditions are checked on every relevant event and before every step.
- Idempotency: `job_key` per step; actions with side effects pass an idempotency key down (`run_id:node_id:attempt-agnostic`).

## 9. Events: three kinds, three tables

| Kind | Purpose | Table | Retention default |
|---|---|---|---|
| **Domain/integration events** | Cross-module and cross-app facts (`contact.created`, `campaign.completed`) | `outbox_events` (+ `outbox_consumptions`) | 30 days after published |
| **Contact activity events** | Timeline, segmentation, journeys (`message.clicked`, `form.submitted`, custom `track` events, page views) | `contact_events` partitioned monthly by `occurred_at` | 13 months raw (configurable 3–25), rollups kept |
| **Message delivery events** | Provider lifecycle per message | `message_events` partitioned monthly | 13 months |

Ecosystem envelope and catalogue: [EVENT_CATALOG.md](../integration-contracts/EVENT_CATALOG.md).

## 10. Content rendering ([ADR-0009](../decisions/ADR-0009-content-model-and-rendering.md))

Block document (JSON, versioned schema in `packages/content-model`) → email: MJML → HTML + plain-text part; landing pages: React server render to static HTML cached at CDN. Personalization: **LiquidJS** in strict mode with a whitelisted context (`contact`, `org`, `campaign`, `unsubscribe_url`…), no custom tags, output auto-escaped, render timeout and size limits. HTML blocks are sanitised with an allow-list (no scripts, no event handlers).

## 11. Integration model

- Inbound: REST API with API keys (scoped), track/identify, provider webhooks (signature-verified, stored raw, processed async), VEYRA events (signed webhooks per ecosystem contract).
- Outbound: transactional outbox → relay → signed webhooks to subscriptions (customer endpoints, VEYRA Sales). Retries with exponential backoff for 72 h, delivery log, manual replay.
- Identity: local auth behind the `AuthProvider` interface from the VEYRA authentication contract; Hub OIDC becomes another provider without changing modules.

## 12. Observability

OpenTelemetry SDK in api and worker (traces + metrics), pino JSON logs with `request_id`, `job_id`, `org_id` (no PII; email addresses hashed in logs), CloudWatch as sink in AWS, error tracking via Sentry SaaS (free tier first) behind an adapter (accepted, D-07). Key SLOs/alerts: API 5xx rate, p95 latency, queue lag per family, dead-letter count, provider error rate, bounce/complaint rate per org, webhook processing lag, DB CPU/connections, partition creation job.

## 13. Brands (multi-brand without workspaces) — [ADR-0012](../decisions/ADR-0012-brands-now-workspaces-later.md)

- `organization` owns `brands` and `membership_brands`; every org gets a default brand during onboarding, in the same transaction that creates the organization. Organizations create and manage further brands without workspaces.
- **Brand isolation:** organization RLS is the hard tenant boundary; inside it, brand-scoped data is isolated by composite foreign keys (no cross-brand references) and by brand access on memberships and API keys, applied in one scope helper. A member without access to a brand gets 404 for its objects.
- Brand-scoped modules (`campaigns`, `journeys`, `content`, `forms`, `pages`, `messaging` senders/domains, `social`) take `brand_id` on create and expose `?filter[brand_id]=` on lists. Repositories apply the brand filter through one shared helper (`scopeFilter(query, ctx)`), which is also where a workspace predicate would be added later.
- The messaging pipeline resolves brand → sender identity, footer address, preference-centre theme and tracking domain at render time; the audience (contacts, consent, suppression) is organization-wide, so a person unsubscribing from all marketing is suppressed for every brand, while topic-level preferences can be brand-specific.
- The same scope helper is where a workspace predicate would be added later.

## 14. Region independence — [ADR-0011](../decisions/ADR-0011-hosting.md)

Initial cell: **AWS Mumbai (`ap-south-1`)**. Code never contains a region: AWS clients, bucket names, SES configuration sets, KMS keys and public hostnames come from configuration keyed by `CELL_ID`. Each organization records its `data_region`; jobs, files and email for that org use the cell's resources. Adding an EU cell means deploying the same stack with different configuration and enabling the sign-up router; no module changes.

## 15. Repository structure [Recommendation, adapted from brief §23]

```text
veyra-marketing/
├── apps/
│   ├── web/                  Next.js; src/app/(auth|app|runtime), src/modules/<module>/{pages,components,hooks,state,services,types,tests}
│   ├── api/                  Fastify; src/modules/<module>/{domain,application,infrastructure,presentation,tests,README.md}, src/shared, src/bootstrap
│   └── worker/               src/bootstrap, src/tasks (thin: each task calls a module application service), src/cron
├── packages/
│   ├── ui/                   Design-system components + tokens (Storybook)
│   ├── api-client/           Typed client generated from OpenAPI
│   ├── contracts/            Zod schemas for API DTOs and event payloads; generates OpenAPI + event JSON Schemas
│   ├── content-model/        Block document schema, MJML + HTML renderers, Liquid context
│   ├── segment-model/        Segment rule schema + validator (compiler lives in api module)
│   ├── i18n/                 Locale utilities, message catalogues
│   ├── config/               eslint, tsconfig, boundaries rules
│   └── testing/              Factories, tenant fixtures, fake providers
├── database/                 migrations/ (SQL), seeds/, scripts/ (migrate, partition maintenance), tests/ (RLS, schema)
├── infrastructure/           docker/ (images, compose for local), aws/ (IaC later, after approval)
├── docs/                     This blueprint and living docs
└── scripts/
```

Folders are created only when a module needs them [Confirmed §23].

## 16. Phase 1 implementation notes

What the platform foundation actually does, where it refines the design above:

- **Composition root.** `apps/api/src/app.ts` is the only file that knows every module. Modules talk through ports wired there: the organization module's `PlanLimits` is implemented by the platform module's `EntitlementService`, and the organization routes receive `setActiveOrganization` from identity. `scripts/check-boundaries.mjs` (run by `pnpm lint`) fails the build on deep imports between modules, writes to another module's tables, reads that are not on its allow-list, import cycles, and imports from other VEYRA apps.
- **Secure by default.** Every route needs a session or API key unless it is declared `{ config: { public: true } }`. A test walks the route table and checks that every non-public route answers `401` without credentials, and that every `:id` route answers `404` for another organization's objects.
- **Tenant context.** `req.tenant()` resolves once per request: the session's active organization (member permissions from the role, brand scope from `member_brands`) or the API key's organization, permissions and brands. Services take a `TenantContext`; every query runs in `withTenant` (`SET LOCAL app.org_id`).
- **Brand scope.** Lists use the single helper `scopeToBrands` (shared kernel); single objects use `assertBrandAccess`, which answers `404`. Composite foreign keys `(organization_id, brand_id) → brands (organization_id, id)` stop cross-organization links even for code that bypasses the helpers.
- **Forced RLS and the owner.** The migration owner is not a superuser (as on RDS). With `FORCE ROW LEVEL SECURITY` the owner would see nothing, so each tenant table has an `owner_access` policy for the owner, used only by the narrow `SECURITY DEFINER` lookups. Tests run with a non-superuser owner so this is exercised.
- **Jobs.** Graphile Worker task names use `area:verb` (`system_email:send`, `maintenance:cleanup`) because its crontab does not accept dots. Jobs are added in the business transaction (`graphile_worker.add_job`).
- **Browser → API.** The web app proxies `/api/v1/*` to `API_INTERNAL_URL` at runtime (`apps/web/src/app/api/v1/[...path]/route.ts`), so cookies are first-party and one web image serves every cell. In AWS the load balancer can route `/api/v1` straight to the API.
- **Uploads.** S3 in AWS (presigned PUT and GET, browser talks to S3 directly); local disk in development and tests, through `PUT /files/{id}/content` with a mandatory `Content-Length` equal to the declared size, checked before any byte is read.

## 17. Phase 2 implementation notes (slice 2a: audience and consent)

- **Two new modules.** `audience` (contacts, identifiers, custom fields, tags, lists, saved views) and `consent` (topics, ledger, current subscriptions, suppressions, the marketability rule). Audience depends on consent through the `ConsentPort` interface wired in `app.ts`; consent never imports audience and reads contact addresses with its own allow-listed queries. Table ownership and allowed reads are enforced by `scripts/check-boundaries.mjs`.
- **Identifiers are the de-duplication key.** `contact_identifiers` holds one row per (type, normalised value) per organization; creation, upsert, imports (2b) and forms (2d) all go through `ContactService.createInTx` / `upsertInTx`, so they cannot disagree. Normalisation lives in the shared kernel (`shared/identifiers.ts`) because suppression matching must use exactly the same rules.
- **Consent is a ledger plus a projection.** `consent_records` is append-only proof (the app role has no UPDATE or DELETE on it); `contact_subscriptions` is the current state that sending will read. Both change in one transaction, with the `contact.consent_changed` event. Opting in to a channel also subscribes to the brand's `default_for_new` topics, each with its own ledger row.
- **Suppressions outlive contacts.** They are keyed by a per-organization, per-channel hash of the address and show only a masked hint, so erasing a contact (hard delete) never re-enables sending to an address that bounced, complained or was blocked for legal reasons.
- **Erasure is a hard delete.** `DELETE /contacts/{id}` removes the contact, its identifiers, tags, list memberships and subscriptions; foreign keys `ON DELETE SET NULL (contact_id)` keep consent records and suppressions without the link. The data subject access export came in 2b (§18); a request log comes with the compliance centre.
- **Cross-module gauges.** The platform module's usage screen shows `marketable_contacts`, measured by the consent module through `EntitlementService.registerGauge`, so platform never reads consent tables.
- **System roles follow the code.** Permissions of system roles are resolved from `default-roles.ts` at request time, so permissions released later (such as `contact_fields.manage`) reach existing organizations without a data migration.

## 18. Phase 2 implementation notes (slice 2b: imports, merge, exports)

- **Long work runs in the worker, with the API's own services.** The API package exposes `@veyra-marketing/api/jobs` (`apps/api/src/jobs.ts`): job handlers built from the same module services the HTTP API uses, so an import follows exactly the rules of `POST /contacts/upsert` (tenant context, identifiers, consent, audit, events). `apps/worker` owns the runner, retries and schedules (`audience_import:run`, `audience_export:run`, hourly `audience:cleanup`) and knows nothing of the business rules. Both stay one deployable each; the worker image includes the compiled API package.
- **Imports are resumable.** Rows are processed in batches of 500, one transaction per batch, with a savepoint per row so one bad row never undoes the others. `imports.processed_rows` is saved with each batch: a worker that stops mid-file continues where it left off. Cancelling takes effect between batches. Data problems are row errors (kept, at most 10,000); infrastructure errors fail the job so Graphile Worker retries it with backoff.
- **No second copy of contact data.** The uploaded file stays in object storage; the error report is rebuilt from it on request. Import and export files are private to the person who made them; exports expire after 7 days.
- **Merge keeps an undo snapshot.** A merge stores the survivor and merged contacts (row, identifiers, memberships, consent state) for 30 days. The consent ledger moves through a narrow `SECURITY DEFINER` function, so the ledger stays append-only for the application role. Undo is allowed only while the survivor is unchanged, so it can never overwrite later edits or consent changes.
- **Files are owned by `platform`, used by `audience` through `FilesPort`** (open, store, download, remove), wired in `app.ts` like `ConsentPort`.

## 19. Phase 2 implementation notes (slice 2c: segments)

- **The `segmentation` module owns segments, never contacts.** Rules are validated in `domain/rules.ts` (pure) and compiled in `application/compiler.ts` into one SQL condition over `contacts`, with column names from a fixed allow-list and every value bound. Consent conditions come from the consent module (`consentCondition`), so what "marketable" means is defined in one place. Reads of audience tables (contacts, tags, lists, custom field definitions) are declared in `scripts/check-boundaries.mjs`.
- **Membership is materialised.** A refresh runs in one transaction: `INSERT … SELECT … RETURNING` for contacts that now match and `DELETE … RETURNING` for those that no longer do, then one `segment.entered` / `segment.exited` event per change through the outbox (`enqueueEvents`, chunks of 1000). A refresh that times out (300 s) or names a field that no longer exists keeps the previous membership and is logged as failed.
- **When segments refresh.** On save and on request (job key `segment:<id>` collapses repeats), and hourly (`segments:schedule`) for rules that depend on the date and for segments older than an hour. Refreshing on every contact change waits for outbox delivery (later phase); campaigns will refresh a segment right before sending.
- **Estimates are live and bounded.** `POST /segments/estimate` counts with a 10 s statement timeout and returns 10 sample contacts; nothing is saved.
- **Brands.** A segment is shared (all-brand members only) or belongs to one brand and may then use only shared lists and topics and those of its brand. Members follow the same 404 rules as lists.

## 20. Phase 2 implementation notes (slice 2d part 1: tracking and timeline)

- **One activity store.** `contact_events` (owned by `tracking`) holds both events sent with the tracking API and activity recorded by other modules, so the timeline is one indexed query. It is partitioned by month: retention drops whole months (13 kept), and the hourly maintenance creates partitions three months ahead. Events may be dated at most 30 days back, so they always land in an existing partition.
- **First outbox consumer.** Modules keep writing only their own tables and the outbox. Every minute the worker reads outbox events the `timeline` consumer has not processed (`app_outbox_pending`), and per organization, in one transaction, records the ones about a contact and marks all of them in `outbox_consumptions`. The outbox event id is the dedupe key, so a retry never duplicates an entry. The same mechanism will deliver events to webhooks and drive event-driven segment refreshes.
- **Anonymous visitors.** Events can carry an `anonymous_id` without a contact. `/identify` finds or creates the contact through the audience module (same rules as `/contacts/upsert`), links the anonymous id and gives it the visitor's earlier events; later events of that visitor go straight to the contact.
- **Audience reaches tracking only through `ActivityPort`** (merge moves activity to the survivor, the data subject export includes it), wired in `app.ts` like `ConsentPort`. Tracking uses `ContactService` (match, upsert, last activity) and never writes audience tables itself.

## 21. Phase 2 implementation notes (slice 2d part 2: forms, double opt-in, preference centre)

- **Working copy and published versions.** A form is edited freely; publishing copies its definition and settings into `form_versions`, and public pages only ever read the published version, so a half-finished edit never reaches visitors.
- **Anonymous routes.** Public form, double opt-in and preference routes are marked `anonymous` in `app.ts`: credentials are not just optional but ignored, so a visitor's own session cookie neither helps nor trips CSRF. They have their own per-address rate limit (`PUBLIC_RATE_LIMIT_PER_MINUTE`). The tenant comes from the form's public key or a token, looked up through narrow `SECURITY DEFINER` functions (`app_find_form`, `app_find_double_opt_in`); all other work runs under row-level security with a `contact` actor, so audit entries and consent records show the person as the actor.
- **Embedding without frames.** `embed.js` builds the form with DOM calls and `textContent`, and talks to the API with CORS. The API answers preflights only for the form's allowed origins (and the app's own origin) and refuses other origins on the server too.
- **Public submissions never overwrite.** Anyone can type anyone's email address, so a submission for an existing contact only fills in what is missing (`ContactService.fillMissingInTx`); identifiers belonging to another contact are skipped.
- **Consent.** A ticked box records the channel and, when it names one, its topic, with the wording, form version, page and hashed address as evidence. With double opt-in the boxes wait in `double_opt_in_tokens` until the person clicks the emailed link; the confirmation email goes through the transactional system email pipeline, not marketing. In "countries" mode, a contact whose country is unknown confirms too.
- **Preference centre links are stateless:** a payload (organization, contact, brand, expiry) signed with HMAC under a key derived from the server secret for this purpose only, valid 30 days.

## 22. Phase 3 implementation notes (slice 3a: email content)

- **One content model, shared by API and web.** `packages/content-model` holds the block document schema (Zod, `schema_version` 1), the brand kit, the variable catalogue and the renderer. The web editor validates with the same schema the API uses, and the renderer runs only on the server.
- **Rendering.** Documents compile to MJML and then to HTML that works in common email clients, plus a plain-text part. Liquid is protected with placeholder tokens while MJML runs, then rendered with values escaped for HTML (plain for the text part). Rendering is a pure function of the document, the brand settings and the values, so a campaign can render each recipient in the worker without database access per message.
- **Liquid is restricted.** Only allow-listed variables, filters and tags parse (no `include`, `render` or `layout`, no reaching into object prototypes), with limits on template size, render time and memory. Unknown variables are reported as issues while editing instead of failing at send time.
- **Issues, not refusals.** Saving keeps unfinished work: the API stores the document and reports its issues by path (the editor highlights the block). Campaigns (3c) will refuse to send a template with issues.
- **Images in emails** need addresses that work without a session, so image assets are served at a signed public address (HMAC of the file id with a key derived for this purpose only). Only uploaded image assets are served there.
- **Module boundaries.** `content` owns templates and saved sections and reads brands, organizations, files and custom field definitions. The brand kit stays in `organization`, which reads `files` to check the logo. Preview as a contact goes through a narrow port onto `ContactService`.

## 23. Phase 3 implementation notes (slice 3b part 1: sending setup and the pipeline)

- **Sending modes (ADR-0010).** `SENDING_MODE` is `capture` by default: the capture provider stores each email in the organization's test inbox and nothing leaves the system. `allowlist` sends through Amazon SES, only to `SENDING_ALLOWLIST`. `live` is refused at start-up until the product owner approves it. The mode is checked in the worker for every message, after suppression.
- **DKIM keys are ours.** Each sending domain gets its own 2048-bit key pair; the private key is sealed with a key derived for this purpose only and handed to SES as "bring your own DKIM". DNS records therefore do not change with the provider, and the check is a plain DNS lookup. The return path is a custom MAIL FROM subdomain (`bounce.{domain}`) pointing at SES in the hosting region from configuration, so SPF aligns.
- **Pipeline.** A send creates the message (with an idempotency key), its rendered payload and a `queued` event in one transaction, and queues `messaging:send`. The worker locks the message, checks suppression and the sending mode, hands it to the provider, and records accepted, rejected (with the reason) or, after the last retry, failed. The payload is deleted once the message has left. Provider SDK types stay inside the adapters.
- **Credentials.** SES is reached with the runtime's IAM role through the AWS SDK's default chain. No provider credentials are configured or stored.
- **Test sends** go only to members of the organization, so the feature cannot be used to send to arbitrary addresses.
- **Local development.** `DNS_TEST_DOMAINS=true` lets domains under the reserved `.test` TLD verify without DNS; refused in production.

## 24. Phase 3 implementation notes (slice 3b part 2: delivery events and the sending policy)

- **Store, then process.** SES reports through an SNS topic. The public webhook checks the SNS signature (certificate only from an `sns.*.amazonaws.com` address, cached), the configured topic and the message age, stores the event as received in `inbound_webhooks`, and queues `messaging:process_webhook`. The worker finds the message by the provider's id and applies the event in the organization's transaction, so a slow database never makes SNS give up, and a failed processing is retried.
- **One path for real and simulated events.** In capture mode, members simulate what a provider reports on emails in the test inbox; the simulation is stored and processed exactly like an SES event, so bounces, complaints, suppression and the pause can be tried end to end without sending mail.
- **Status rules.** Only a delivery event makes a message "delivered" (MSG-03). Outcomes are ranked, so a late "delivered" never hides a bounce or complaint.
- **Suppression within a minute (MSG-04).** Hard bounces and complaints suppress the address through `SuppressionService.suppressInTx`, in the same transaction as the event.
- **Policy (MSG-05, MSG-06).** Marketing messages are checked in the worker just before sending: the automatic pause, the frequency cap (messages to the same contact in the period), and quiet hours in the contact's time zone, else the organization's; a message inside quiet hours is re-queued for the end of the window. Test and transactional messages skip these checks; hard suppression applies to all. The pause is evaluated after each hard bounce or complaint from daily counts; only operators resume (`pnpm --filter @veyra-marketing/api run ops:resume-sending`), with a note that is audited.

## 25. Phase 3 implementation notes (slice 3c part 1: campaigns)

- **Module.** `campaigns` owns `campaign_settings`, `campaigns`, `campaign_recipients` and `campaign_reviews`. It reaches content (compile once, render per person), consent (email eligibility, signed links) and messaging (sender check, frequency cap, pause, queueing) only through `CampaignPorts`, built once in `apps/api/src/campaign-ports.ts` for both the API and the worker. It reads lists, segments, their memberships and contacts directly (declared in `scripts/check-boundaries.mjs`).
- **State machine (CMP-01).** `draft → in_review → scheduled → sending → completed`, with `paused`, `cancelled` and `failed`; the allowed actions per status are in `domain/campaign.ts` and every change goes through them. Only drafts are edited; editing a campaign in review returns it to draft, and any change clears an approval.
- **Readiness (CMP-04).** One check gives blocking items (no audience, an archived or foreign list or segment, empty audience, no or unusable sender, no subject, content issues, no footer (the unsubscribe link), no brand postal address, a scheduled time that has passed, organization sending paused, approval missing) and warnings (no test of the latest version, segment refreshing, under 50% of the audience reachable, more than twice the largest earlier campaign). Launch runs the same check in the same transaction.
- **Audience (CMP-03).** Members of the included lists and segments, once each, minus excluded lists and segments, contacts without an address or email consent, suppressed addresses (with the suppression's reason), contacts at the frequency cap, and repeated addresses. The same function gives the estimate before launch and the snapshot when sending starts; each contact gets a `campaign_recipients` row, excluded ones with their reason, and the counts stay on the campaign.
- **Launch and dispatch (CMP-05, CMP-06).** From the organization's threshold (10,000 by default) launching needs the recipient count typed. Launch queues `campaigns:dispatch` at the scheduled time (job key `campaign:{id}`); each run does one step in one transaction: start when due, take the snapshot, or render and queue the next 500 emails through `MessagingService.queueInTx` (idempotency key `campaign:{id}:{contact}`), then queue the next step. Pause and cancel take effect at the next step; emails already queued still go. If the organization's sending is paused, the campaign pauses itself. After the last retry the campaign is marked failed.
- **Unsubscribe (EML-03).** Every campaign email has the footer link to `/unsubscribe?token=…` (a page with a button, so scanners cannot unsubscribe people) and `List-Unsubscribe: <…/public/unsubscribe/one-click?token=…>` with `List-Unsubscribe-Post: List-Unsubscribe=One-Click` (RFC 8058). Tokens are HMAC-signed with a key of their own, name the organization, contact, brand and campaign, and do not expire. Unsubscribing writes `opted_out` to the consent ledger with source `unsubscribe_link`. The worker signs links, so it needs the API's `SESSION_SECRET` and public URLs.
- **Approvals (CMP-08).** Optional per organization. Whoever asked for review cannot approve; reviewers need `campaigns.approve`; rejecting needs a comment. The trail is in `campaign_reviews`.
- **Test sends (CMP-07).** Up to 10 addresses, inside or outside the organization, with sample values; suppression still applies when each is sent. A test records the content version it showed, so the readiness check can ask for a new one after changes.
- **Done in part 2 (§26).** Click and open tracking, sending at each contact's local time and the hourly send limit.

## 26. Phase 3 implementation notes (slice 3c part 2: engagement and send time)

- **Click tracking (EML-04).** When `queueInTx` queues an email with `tracking`, messaging replaces each http(s) link (except our own web, API and tracking hosts) with `{TRACKING_PUBLIC_URL}/api/v1/public/r/{token}`. Each distinct address of a campaign is one `tracked_links` row; the token (80 characters) holds the organization, message and link ids and a 96-bit HMAC with a key of its own. The address a click goes to is looked up, never read from the request, so a tracked link cannot be turned into an open redirect. Click tracking is on by default per campaign; UTM parameters are added before the link is tracked. Links in the plain-text part are not tracked.
- **Clicks and scanners.** A click records the first click on each link of an email in `message_events` (`clicked`, one per link), counts every click in `link_clicks`, sets `messages.first_clicked_at` and emits `message.clicked` (first click per link) for the timeline and, later, journeys and reports. HEAD requests, missing or known scanner user agents and clicks within 10 seconds of the email being sent are still redirected but recorded apart (`automated: true`) and not counted.
- **Opens (EML-04).** Optional per campaign, off by default: a 1×1 image at `/api/v1/public/o/{token}` (same token, no link). The first load records `opened`, sets `messages.first_opened_at` and emits `message.opened`. Privacy proxies (Apple Mail Privacy Protection) load images without the person, so opens are a hint; the screen says so.
- **Tracking domain.** `TRACKING_PUBLIC_URL` (a host such as `t.veyra-marketing.com` that routes to the API; empty means `API_PUBLIC_URL`) is the platform's tracking domain, the same for the API and the worker. A custom CNAME per organization (P1) needs managed TLS and arrives with custom domains in Phase 5.
- **Contact-local time (CMP-06).** With `send_time = contact_local`, the scheduled time read as a clock time in the organization's zone is the clock time each contact gets in their own zone (the organization's when they have none or it is not valid). Sending, and the audience snapshot, start when that clock time reaches UTC+14, so the readiness check asks for a time far enough ahead. Each recipient gets `campaign_recipients.send_at`; a dispatch run queues only those who are due and then waits for the next one. Consent and suppression are checked again for every batch, because an email can go up to a day after the snapshot.
- **Hourly limit (MSG-06).** `sending_policies.max_per_hour` (100 to 1,000,000, off by default): a dispatch run queues at most what is left in the rolling hour and otherwise tries again 5 minutes later. Quiet hours and the frequency cap still apply per message as before.
- **Moved to 3d.** Link reachability warnings in the readiness check (outbound requests from the worker need SSRF protection first), monthly partitions for `messages` (with the report rollups and retention), and per-organization custom tracking domains (Phase 5).

## 27. Phase 3 implementation notes (slice 3d part 1: campaign report)

- **Rollup, not live queries (ANL-02).** `source_metrics` (owned by messaging) holds one row per campaign (or, later, journey): counts by final message status, unique opens and clicks, total clicks, and by day (organization's time zone), by recipient domain (top 20) and by link (top 50) as JSON. It is recomputed from the messages each time, so it is idempotent and never drifts. Any change to a campaign message (accepted, rejected, delivery event, open, click) schedules `messaging:rollup_source` a minute later with the job key `rollup:{source}` in `preserve_run_at` mode, so a busy campaign is rolled up about once a minute. A report older than 10 minutes is recomputed on demand.
- **Counting rules.** Sent = accepted by the provider (any status after queued except rejected and failed); delivered = delivered or complained (a complaint follows a delivery); bounces and complaints are final statuses. Opens and clicks are unique per recipient (`first_opened_at`, `first_clicked_at`); scanner clicks are not in `link_clicks`. Unsubscribes come from the consent ledger (`source_ref = campaign:{id}`, through consent's `unsubscribeCount`), so the campaigns module reads neither messaging nor consent tables.
- **Metric catalogue (ANL-01).** `campaigns/domain/report.ts` defines every number on the report (label, formula, caveat); the API returns it with the report and the screen shows it as each number's explanation. Opens are labelled estimated; metrics whose tracking was off are null, not zero.
- **CSV (ANL-04).** `GET /campaigns/{id}/report.csv`: metrics with their definitions, exclusions and links; cells that start like a spreadsheet formula are prefixed with `'`.
- **Not yet.** Conversions (need goals: journeys and web tracking), comparison periods and the cross-campaign analytics pages (Phase 7 analytics), and `messages` partitions.

## 28. Phase 3 implementation notes (slice 3d part 2: outbound webhooks)

- **New module `integrations` (INT-03).** It owns `webhook_endpoints` and `webhook_deliveries` and reads only `outbox_events`. Endpoints are managed by people with `developers.manage` on all brands; at most 20 per organization.
- **Fan-out from the outbox.** `integrations:fan_out` runs every minute as the outbox consumer `webhooks` (marked in `outbox_consumptions`, looking back 24 hours). Each event becomes one delivery per active endpoint that subscribes to its type and was created before the event; the unique key (endpoint, event) makes the fan-out idempotent. Each delivery is its own job (`integrations:deliver`, job key `webhook-delivery:{id}`).
- **Signature.** The body is the event in the ecosystem envelope (Event Standards v0.2). Headers: `veyra-webhook-id` (the delivery), `veyra-event-id`, `veyra-event-type`, `veyra-timestamp` (Unix seconds) and `veyra-signature: t=<timestamp>,v1=<hex HMAC-SHA256 of "<timestamp>.<body>">`. Each endpoint has its own `whsec_…` secret, shown once when created or rotated and stored sealed (AES-256-GCM with a key derived from `SESSION_SECRET` for this purpose only). Receivers should reject a timestamp more than 5 minutes old and dedupe on `veyra-event-id`.
- **Retries.** Any answer other than 2xx, a timeout (10 s) or a connection error is retried after 1, 5, 15, 60, 180, 360 and then every 720 minutes, until 72 hours after the delivery was created; then it is `failed`. When a delivery fails for good and the endpoint has had no successful delivery in those 72 hours, the endpoint is switched off (`webhook_endpoint.auto_disabled` in the audit log). Enabling it again resets its failure count. Disabled endpoints get no new deliveries, and their pending ones are skipped.
- **Delivery log and replay.** Each delivery keeps its status, attempts, last answer code, the first 1 KB of the answer, the error and the time taken, for 30 days (`integrations:maintenance`, hourly). Replay sends a delivery again at once, whatever its status. A test sends a `webhook.test` event to one endpoint.
- **Protection against internal addresses (SSRF).** Endpoint addresses must be `https`, without credentials or fragments, and not an IP literal or `localhost`. At send time the host is resolved and the request is refused if any address is private, loopback, link-local (including cloud metadata), CGNAT, multicast or reserved, for IPv4 and IPv6; the connection is pinned to the checked address (no second lookup), redirects are not followed and answers are read up to 1 KB. `WEBHOOKS_ALLOW_PRIVATE=true` lifts the address checks for local development and tests and is refused in production.
- **Not yet.** Alerts to staff when an endpoint is switched off (notifications module), VEYRA app connections and inbound VEYRA events (Phase 7).

## 29. Phase 3 implementation notes (slice 3d part 3: Home v1)

- **Computed on request (HOME-01 to HOME-03).** The `home` module stores nothing yet: the planned `attention_items` read model waits until the rules get expensive or need dismissing and snoozing. Each request runs a handful of indexed queries in one tenant transaction.
- **Needs attention.** Rules, each with the permission that shows it: sending paused (critical) or sending health near the limits (warning from 2% hard bounces or 0.1% complaints over 7 days, once 100 emails were accepted; `PolicyService.statusInTx`); no sending domain, or a domain that is not verified (`channels.manage`); campaigns failed in the last 30 days, paused, waiting for the caller's review (`campaigns.approve`, not their own submission), sent back with changes asked for (the caller's own), or scheduled within 24 hours without a test of the latest content (`campaigns.read`, the caller's brands only, at most 5 per rule); imports failed in the last 7 days (`contacts.import`); webhook endpoints switched off or failing in the last 24 hours (`developers.manage` on all brands); journeys with failed runs in the last 24 hours (`journeys.read`, added in 4c, §34). Critical first, then warnings, then the rest. Each item links to the page where it is fixed.
- **KPI strip.** For 7, 30 or 90 days, with the period before: audience, new contacts and marketable contacts (`contacts.read`, the consent module's `countMarketable`); campaign and journey emails sent, delivery rate and click rate with the campaign report's counting rules (`analytics.read`, messages of the caller's brands). Conversions and leads are returned as not available until goals and the Sales connection exist, never as zero.
- **Coming up.** The next 10 scheduled campaigns and the campaigns waiting for review, of the caller's brands. Journeys and social posts join with their phases.
- **Module.** `home` reads `contacts`, `messages`, `campaigns`, `brands`, `sending_domains`, `imports` and `webhook_endpoints` (declared in `scripts/check-boundaries.mjs`) and reaches messaging and consent rules only through `HomePorts`.

## 30. Phase 3 implementation notes (slice 3d part 4: reputation protection)

- **Send tiers (MSG-06, SECURITY.md §4).** Every organization may queue at most its tier's number of marketing emails in any 24 hours: 500, 2,000, 10,000, 50,000, 200,000 or 1,000,000 (`SEND_TIERS` in `messaging/domain/delivery.ts`). New organizations start at 500. `PolicyService.allowance` returns the lower of that and the organization's own hourly limit; campaign dispatch queues no more than it and waits 15 minutes when the daily limit is reached (5 minutes for the hourly one). Readiness warns when an audience is larger than the daily limit, with the number of days it will take. Home shows when the limit is reached.
- **Daily review.** `messaging:review_send_tiers` (02:13 daily; `app_send_tiers_due` lists organizations not reviewed for 20 hours, so a missed run is caught up) applies `reviewTier`: down one tier when hard bounces reach 2% or complaints 0.1% over 7 days (with at least 100 emails accepted); up one when the 7 days had at least twice the current daily limit accepted below those rates, up to 200,000 a day. A tier is held at least 3 days, and nothing changes while sending is paused. Every change is audited (`sending.tier_changed`) with its reason, shown in Settings › Sending policy.
- **Operators.** `pnpm --filter @veyra-marketing/api run ops:set-send-tier -- <organization id> <tier> "<note>"` sets any tier, including the last one; members cannot change their tier through the API.
- **Free mailbox providers.** A sending domain of a free or consumer mailbox provider (gmail.com, yahoo.*, outlook.*, and others, with subdomains) is refused: nobody may send bulk mail as them and their DMARC policies reject it.
- **Not yet.** Sending reviews in an ops console, content checks against phishing lists, and role-account ratios on imports.

## 31. Phase 3 implementation notes (slice 3d part 5: link reachability)

- **Check on request (CMP-04).** `POST /campaigns/{id}/check-links` renders the content with sample values and checks its web links (at most 50, five at a time), leaving out our own hosts and the sample addresses of link variables (unsubscribe, preferences). Results are kept per organization and address in `link_checks` (owned by campaigns) and reused for 24 hours unless `fresh`. Readiness only reads stored results: broken links become a `broken_links` warning, never a block, and readiness itself makes no network request.
- **How a link is checked.** A GET that stops after the headers, following up to 5 redirects (each hop checked again), 8 seconds per hop, user agent `VEYRA-Marketing-LinkCheck/1.0`. 2xx is fine; 404, 410, server errors, a host that does not exist and private addresses are broken; other answers (401, 403, 405, 429: often bot protection), timeouts and too many redirects are "not confirmed".
- **One safe HTTP client.** Webhooks and link checks share `shared/safe-http.ts`: the host is resolved, private, loopback, link-local, CGNAT, multicast and reserved addresses are refused, the connection is pinned to the checked address, redirects are never followed by the client itself, and answers are read only as far as needed. `WEBHOOKS_ALLOW_PRIVATE` (development and tests only, refused in production) lifts the address check for both.
- **`messages` partitions moved to Phase 8.** A partitioned `messages` cannot keep a database-enforced unique `(organization_id, idempotency_key)` (unique indexes must include the partition key), which is what guarantees that a retried campaign batch never sends a contact the same email twice, nor the foreign keys from payloads, events, captured emails and clicks. Partitioning therefore needs a separate global key table, a provider-id lookup table and application-checked references. That trade is worth making when the Phase 8 load tests show it is needed; until then, the 13-month retention for messages (still to build, with the compliance centre) deletes old rows in batches, which `messages_created_idx` supports.

## 32. Phase 4 implementation notes (slice 4a: journey engine and API)

- **New module `journeys` (JRN-02 to JRN-07, ADR-0008).** It owns `journeys`, `journey_versions`, `journey_runs`, `journey_run_steps` and `journey_waits` (migration 0017). It reads contacts, their tags, lists and segment memberships, tags, lists, segments, forms, campaigns, email templates, organizations and the messages its runs sent (declared in `scripts/check-boundaries.mjs`), and writes to other modules only through `JourneyPorts` (`journey-ports.ts`): content renders, consent decides eligibility and signs unsubscribe links, messaging applies sending pauses, send limits and the frequency cap and queues the email, audience changes tags, lists and fields (with the source `journey`, its audit entries and its domain events).
- **Definition.** A journey's draft is a JSON document checked by `journeys/domain/definition.ts`: a trigger, an entry rule (once, every time, once per N days), an optional goal and exit condition, the first step and up to 100 steps. Steps: send email (template and sender), add or remove a tag, add to or remove from a list, set the lifecycle stage, update a field, wait (1 minute to 365 days), wait until a time of day on chosen weekdays (the contact's time zone, else the organization's), wait for an event (email clicked or opened in this journey, form submitted, tag added) with a timeout path, if/else, a split of up to 5 branches with an "else", and exit. Conditions: all, any, not, lifecycle stage, has tag, in list, in segment, clicked or opened an email of this run (one step or any), a contact field (set, not set, equals, not equals, contains; case and outer spaces ignored) and "may receive email marketing"; nested at most 4 deep. Triggers: contact created, form submitted, list joined, tag added (new event `contact.tag_added`), segment entered or exited, campaign email clicked (one campaign or any) and lifecycle stage changed (to one stage or any).
- **Validation.** Structural issues (no trigger or first step, links to missing steps, loops, steps nothing leads to, conditions that name something other than an email step of the journey) and references (tags; lists and segments of the brand or shared; forms, campaigns and templates of the brand; templates that render with a subject; senders that may send for the brand) are listed with the step they belong to. Publishing is refused while any remain.
- **Versions (JRN-06).** Publishing copies the draft, with each email's subject, preheader and document taken from its template at that moment, into a new immutable `journey_versions` row and points the journey at it. A run stays on the version it entered for its whole life; new entrants start on the latest. Later template changes need a new publish to reach a journey. Moving runs onto a new version is slice 4c.
- **Router.** `journeys:route` runs every minute as the outbox consumer `journeys` (2 days of look-back). An event that matches the trigger of an active journey, and happened after its version was published, starts a run if the entry rule allows it and the contact still exists. A contact is in a journey at most once at a time (partial unique index) and enters at most once per event (`trigger_event_id`). Events that a waiting run listens for resume it on its "happened" path.
- **Steps.** `journeys:step` (job key `journey-run:{run id}`, so a run has one pending job) moves a run forward in one transaction: goal and exit condition first, then the step, logged in `journey_run_steps` with outcome (done, skipped, waiting, failed, goal, exited), reason, next step and the email's message id. Immediate steps follow each other in the same job, up to 50; waits set `wake_at` and schedule the job for then, event waits also register in `journey_waits` with the timeout. Emails go through the same checks as campaigns and are queued with the idempotency key `journey:{run}:{step}`; a contact who may not receive it, or reached the frequency cap, skips it with the reason, and the run continues. When sending is paused or a send limit is reached the run waits at the step and tries again in 5 or 15 minutes. A sender that can no longer send or content that no longer renders stops the run as failed. Any other error rolls the whole job back and is retried by the worker (5 attempts, exponential backoff); after the last one the run stops as failed with the error in its trace and `journey.step_failed`.
- **Pause, resume, archive.** Pausing stops entries and holds every run where it is (step jobs that come due do nothing); resuming schedules every run again, due ones at once. Only a paused or draft journey can be archived; its runs end as cancelled. A single run can be cancelled from its trace.
- **Permissions.** `journeys.read` to see journeys and traces, `journeys.write` to edit drafts, `journeys.publish` to publish, pause, resume, archive and cancel runs. Journeys belong to a brand; people see only their brands' journeys.
- **Not yet.** The canvas builder (4b); monitoring counts per step, alerts, test mode, run retry and version migration (4c); playbooks and the journey report came in 4d part 2 (§36). Date-based and custom-event triggers and team notifications came in 4d part 1 (§35).

## 33. Phase 4 implementation notes (slice 4b: journey builder)

- **Pages.** Journeys (list with status, trigger and how many contacts are in each journey now; new journey by name and brand) and a journey page with four tabs: Steps (the canvas and the step panel), Trigger and rules (name, trigger, entry rule, goal, exit condition), Contacts (runs with status filter, each run's steps with outcome and reason, and taking a contact out) and Versions.
- **Canvas (JRN-01).** The definition is drawn, not stored as positions: each step's row is its longest path from the first step, so every link goes down and paths that join (for example after an if/else) meet at one step; a step with several paths has them labelled (Yes, No, branch names, It happened, Timed out). Ends are dashed. Zoom from 40% to 160%; scrolling pans. Steps are buttons in reading order, and the same steps are offered as a plain list, so the whole builder works from the keyboard.
- **Editing.** Selecting a step opens its panel: its settings, its issues, "add a step" on each of its paths, and remove (whatever led to the removed step then leads where it led). Step types that need something missing (a template of the brand, a sender on a verified domain, a tag, a list) are disabled with the reason. Conditions are edited as rules that must all or any hold, each of which can be negated; deeper nesting made through the API is kept and shown as not editable here. Saving checks the draft's version; the issues list is refreshed by the server's validation after each save, and publishing saves first.
- **Not yet.** Playbooks and the journey report (4d).

## 34. Phase 4 implementation notes (slice 4c: monitoring, retries, versions and test mode)

- **Counts per step (JRN-08).** `GET /journeys/{id}/stats` counts, for the published version or `?version=`, the runs by status and, for each step, the runs at it now and the step log's outcomes (passed, skipped, failed), with one grouped query each. The canvas shows them under each step and the page shows the totals above it. Computed on request; a read model comes when volumes need it (Phase 8).
- **Failure alert on Home.** The rule `journey_failing` (warning, `journeys.read`, the caller's brands) lists journeys with runs that failed in the last 24 hours and links to the journey's Contacts tab filtered on failed runs (`?tab=contacts&status=failed`). `home` reads `journeys` and `journey_runs`.
- **Retry.** `POST /journey-runs/{id}/retry` restarts a failed run at the step that failed (kept in `current_node` when it fails): the step log gets a `retried` line (migration `0018`), the run becomes active and the step job is scheduled with its usual attempts. Only failed runs; a contact who has since started the journey again → `409`.
- **Moving contacts to a new version (JRN-06).** `POST /journeys/{id}/migrate` moves runs in progress on older versions to the published one, each only if the step it is at exists in the new version with the same type; the others finish on their version. The publish dialog says how many contacts are in the journey and that they stay where they are until moved.
- **Diff on publish.** Publish first saves the draft, then lists what changes against the latest version: trigger, entry rule, goal, exit condition, first step, each step added, changed or removed, and that email content is copied from the templates as they are now.
- **Test mode (JRN-09).** `POST /journeys/{id}/test-run` follows the saved draft for one contact with that contact's data, in memory: nothing is written, waits are passed over, and a wait for an event goes the way the tester chose (it happens, or it times out). With `send_emails`, each email is rendered for that contact and sent only to the tester's own sign-in address, through the messaging module's test send, like a campaign test; an API key cannot send them. The test is audited.

## 35. Phase 4 implementation notes (slice 4d part 1: date and custom-event triggers, team notifications)

- **Custom-event trigger (JRN-02).** The tracking module now publishes `contact.event_tracked` (contact, event name, the `contact_events` row) for each event `/track` records for a known contact; duplicates and anonymous visitors publish nothing, and properties stay in `contact_events`. A journey can start on an event name, and a wait for an event can wait for one. Both go through the usual router, so the entry rule and the 2-day look-back apply. This adds one outbox row per tracked event of a known contact; if volumes call for it, the router can read `contact_events` instead.
- **Date trigger (JRN-02).** A journey can start on a contact's date: when it was created or a custom field of type date or datetime (datetimes are read in the organization's time zone), either every year on that day (29 February falls on 28 February in other years) or once on the date, from 365 days before to 365 days after, at a time of day in the organization's time zone. `journeys:dates` runs every 5 minutes: for each active date journey (found across tenants by `app_journeys_with_trigger`, migration 0019) it looks at today and yesterday, so a missed run catches up, but never at a moment before the version was published. Each contact enters at most once per journey and day (the trigger id is an MD5 of journey, contact and day), and the entry rule is part of the query, so a big day is worked through 2,000 contacts per journey per run. No index on custom field values yet: the query reads the organization's contacts each run (Phase 8 adds expression indexes if needed).
- **Team notification step (JRN-03).** "Notify the team" emails up to 10 organization members about the contact: a subject and a plain-text message with fixed placeholders (`{{ contact.email }}`, first and last name, company, job title, `{{ journey.name }}`; anything else is left as written and nothing is evaluated), followed by a link to the contact. It is a system email (`journey_notification`, sent by the worker like invitations), not marketing, and goes only to members who are active, can see the journey's brand and whose role has `contacts.read`; this is checked when the step runs and when the journey is validated (organization module, `MemberService.recipientsInTx`, through `JourneyPorts.recipients`). If nobody qualifies the step is skipped with the reason.
- **Screens.** The Trigger and rules tab has the event name and the date settings (which date, each year or once, days before or after, time); the step panel has the people to notify, subject and message, and a wait for a tracked event.

## 45. Phase 8 implementation notes (key rotation)

- **Previous keys, not key ids.** Sealed values keep their `v1` format. `SecretBox` tries the current key, then each previous one (AES-GCM's tag tells a wrong key apart), and always seals with the current key. `reseal` returns a new value only for secrets opened by a previous key, so the operator script is idempotent.
- **Links in sent emails.** Unsubscribe links never expire and must keep working (EML-03), so the unsubscribe, preference, tracking and image signatures are verified against the current and previous `SESSION_SECRET` (`signatureMatches`), and always created with the current one.
- **Operator script, not an endpoint.** `ops:reseal-secrets` runs as the app role: authenticator secrets have no tenant; DKIM keys and webhook secrets are updated inside each tenant found through `app_orgs_with_sealed_secrets()`. It prints counts and the ids of rows no key opens, never values.

## 44. Phase 7 implementation notes (A/B subject-line tests)

- **Groups at snapshot time.** `variantFor` hashes campaign id and contact id (SHA-256, 10,000 buckets): the same contact always lands in the same group, and each test group is half of `test_percent`. The rest are stored as `held`. Under 100 recipients no test runs and the reason is stored.
- **One dispatch job drives it.** After both test groups are queued, the job sets `ab_decide_at` (sending start + `wait_hours`) and is scheduled for that time. Then `decideAbTest` compares the groups' open or click rate over delivered emails (`ab-stats.ts`, from the messages each recipient became), stores the winner and the counts, releases the held recipients and writes the audit event `campaign.ab_decided`. A tie or no delivered emails keeps A.
- **Readiness** blocks a subject B equal to A and a test by opens or clicks when that tracking is off; it warns when the audience is under 100. Cancelling also skips held recipients.

## 43. Phase 7 implementation notes (Analytics part 2: conversions and attribution)

- **Generic inbound API, not a Sales dependency.** `POST /conversions` takes outcomes from any system with an API key holding `conversions.write`. VEYRA Sales' `deal.won` (contract flow S5) maps onto it with `source = veyra-sales`; Marketing reads nothing from Sales and Sales' relay is a Sales-side change (D-11).
- **Idempotency** by (`organization`, `source`, `external_id`): a retry returns the first record, including under a concurrent race (`ON CONFLICT DO NOTHING`, then read).
- **Attribution at record time** (`domain/attribution.ts`): the contact's marketing emails clicked by a person in the 30 days before the conversion; the earliest is first touch and the latest last touch. Stored on the row, so reports are simple sums and do not change when messages are cleaned up. Opens are not used (they are unreliable).
- **Values per currency**: never converted or summed across currencies.

## 42. Phase 7 implementation notes (Analytics part 1)

- **New `analytics` module** that owns no tables yet: it reads messages, their unsubscribe events, campaign and journey names, contacts, sending domains and the organization's time zone (declared in `check-boundaries.mjs`), and gets marketable contacts from consent through a port.
- **Counted on request** from `messages` (indexed by organization and time) rather than from the per-campaign rollups, so a period can cut across campaigns and brands. Brand-limited members see only their brands' messages. Days are grouped in the organization's time zone.
- **Health** (`domain/health.ts`) rates six signs over 30 days against common thresholds (for example hard bounces under 2%, complaints under 0.1%), leaves signs without enough data out of the score, and gives the action that helps. Thresholds are in one pure function with tests, so they can be tuned in one place.

## 41. Phase 6 implementation notes (AI writing assist)

- **Port and adapter.** `content/application/assist-service.ts` depends on a `WritingModel` port; `infrastructure/claude-writer.ts` implements it with the official Anthropic SDK (`messages.parse` with a Zod output format, low effort, a fixed cached system prompt). Tests use a stand-in model; no test calls a provider.
- **Off by default.** `AI_PROVIDER=off` builds no model: `/assist/status` says unavailable and the web shows no AI controls. Switching it on is a configuration change that needs approval of the provider and its per-use cost.
- **Data minimisation.** Only the author's draft, the brand name, the task and the tone are sent, marked as text to rewrite; never contacts, segments or other organizations' data. The audit log records task, provider and outcome, never the text.
- **Guarding the output.** Suggestions are plain text, at most three, within each task's length, and may only use personalization variables already in the draft (no new variables, no Liquid tags), so a suggestion cannot reach data the author did not choose. Nothing is applied without a click.

## 40. Phase 6 implementation notes (SMS and WhatsApp part 1)

- **In messaging.** Text templates and their test inbox live in the messaging module, which owns channels. Personalization is the email engine's Liquid allow-list (plain output, no escaping), so a text can read only the same variables, never code.
- **Counting like the network.** `domain/texts.ts` counts GSM-7 septets (extension characters as two) and falls back to UCS-2 in UTF-16 units (an emoji is two), with 160 / 153 and 70 / 67 per part. The count is of the text rendered with sample values, so the editor asks the API.
- **Rules.** An SMS must say how to opt out (the word STOP), stay within 10 parts; WhatsApp bodies within 1,024 characters. A template with issues can be saved but not test-sent.
- **No provider.** Test sends are stored in `captured_texts` and shown in the test inbox; nothing is handed to a carrier or to WhatsApp. Connecting a provider (and WhatsApp's template approval) is an approval decision; until then nothing is shown as delivered.

## 39. Phase 6 implementation notes (Social part 1: posts, review and calendar)

- **New `social` module** owning `social_posts`; it reads `brands` and `files` (uploaded asset images of the post's brand or shared) and nothing else.
- **Rules are pure** (`domain/rules.ts`): each network's published limits for organic posts; a post for several networks must meet all of them. X counts every link as 23 characters. The editor asks the API to count, so there is one implementation.
- **Review.** Draft → in review (only without issues) → approved by a member with `social.publish` other than the submitter (four eyes); "request changes" returns it to draft with a note. Any edit to a post in review or approved sends it back to draft, so what was approved is what would be published.
- **No publishing yet.** Posting needs connected accounts through each network's official API and each network's app review, which is an approval decision. Until then nothing is marked published and the screen says so.

## 38. Phase 6 implementation notes (Content Studio part 1: asset library)

- **Files stay in the platform module.** An asset is an uploaded file with purpose `asset`; the content module adds a library row (`assets`) with its folder, name, alt text, tags and size. Files uploaded before the library, or by the API without registering, still appear (`in_library: false`) and get a row on first edit. Brand scoping follows the file's `brand_id`; a file goes only in a folder of its own brand or a shared one.
- **Image size without decoding.** `domain/image-size.ts` reads the header of PNG, JPEG, GIF and WebP files (the first 64 KB, through the files port), so no image library or native code is needed. Re-encoding and resized variants (optimisation) are not done yet: they need an image library in the worker and are a follow-up.
- **Brand kit social links.** `BrandKit.social_links` (≤ 8, https only) lives in the brand's `kit` JSON like the logo and colours, so no migration is needed: older kits resolve to an empty list. The `social` block renders them as text links in the kit's primary colour (no remote icons, which would be tracking pixels by another name) and is an issue while the kit has none.
- **Where used.** File ids are UUIDs, so a text search of each stored document is exact: email templates, saved sections, landing pages (document and share image), brand kit logos, and campaigns through a campaigns-module port. Deletion is refused (409, one detail per place) while anything uses the file, which also protects images in emails that were already sent from a campaign.

## 37. Phase 5 implementation notes (slice 5a: landing pages)

- **Same blocks, two targets.** Landing pages use the block document of emails (ADR-0009). `BLOCK_TARGETS` in the content model says where each block may be used: the unsubscribe footer only in emails, the new `form` block only on pages. `PageDocument` is the email document with content up to 1200 px wide. Validation reports a block in the wrong place as an issue; the email compiler renders a form block as nothing.
- **No personalization on pages.** Visitors are anonymous, so Liquid in a page is an issue ("remove {{ … }}") and is printed as text if it ever reaches the renderer. Author HTML passes the same allow-lists as emails; links in buttons are only written when they are https, http, mailto or tel, even in previews of pages with issues.
- **Render once, at publish.** `renderPage` turns the document into one HTML fragment with its own scoped styles (`.vp-*`, responsive at 640 px). Publishing stores it in `landing_page_versions` with the search fields, the share image's address and the forms' public keys; visitors always get a stored version, never the working copy. Versions are insert-only for the application role.
- **Serving.** The web app serves `/p/{organization slug}/{page slug}` as a server-rendered page (`app/p/[org]/[slug]`), with title, description, canonical, robots and Open Graph tags from the version, and fills each `data-veyra-form` placeholder with the published form (a small client island using the public form API, so spam checks, consent and double opt-in work as on hosted forms). The API finds the live version through `app_find_published_page` (SECURITY DEFINER, ids only). `PAGES_PUBLIC_URL` sets the public base; in production it must be a host other than the app's, so customer pages never share the app's origin (D-10).
- **Lifecycle.** Draft → published ⇄ unpublished (offline) → archived; one live address per slug in an organization (archived pages free theirs). Restoring a version copies it into the working copy; it goes live only when published.
- **Page analytics without cookies (5b).** The live page posts one view when it loads. The API counts a view, a visitor (once per page and day, by an HMAC of the day, page, address and browser under a key derived from `SESSION_SECRET` and the day; the hashes are deleted the next day by the hourly maintenance) and a source (UTM source, else the referring site, else direct). Nothing is stored in the visitor's browser and no visitor can be followed across days, so no consent banner is needed for these counts. Crawlers, link previews and headless browsers are not counted. Forms on a landing page send the page id with the submission (`form_submissions.landing_page_id`), and `GET /landing-pages/{id}/report` divides submissions by visitors. The id comes from the browser, so it only ever counts within the form's own organization.
- **Website tracking (5b part 2).** A tracking site (tracking module) is one of the customer's websites: a public snippet key, the addresses allowed to use it and a consent mode. The snippet (`apps/web/public/t.js`, served by the web app) queues a page view on load and on client-side navigation, and custom events from `veyra("track", name, props)`. In opt-in mode (the default) it sends nothing and sets no cookie until the site's own banner calls `veyra("consent", "granted")`, and the API refuses events without that flag; in opt-out mode it sends until `veyra("consent", "denied")`, which also deletes its cookie. Browsers with Global Privacy Control or Do Not Track are never tracked (the snippet does not send; the API also ignores `Sec-GPC: 1`). The only state is `_vm_aid`, a random first-party visitor id, and the consent choice in local storage. `POST /public/collect/{key}` checks the Origin against the site's addresses (CORS plus a server check), keeps only the page path, title, referring host and UTM tags, and records events as `source = browser` in `contact_events` under the visitor's anonymous id (contact attached at once if the visitor is already linked). `embed.js` forms send `_vm_aid` with a submission, and the forms module calls the tracking module's `linkVisitor` port in the same transaction, which links the anonymous profile and attributes earlier events to the contact. Browser events are not published as `contact.event_tracked`, so they do not start journeys yet (Phase 7 decides which website behaviour should).
- **Custom domains (5c).** An organization adds a host under Forms & Pages › Domains (content module, `page_domains`) and proves control with a TXT record at `_veyra-pages.<host>`; a verified host belongs to one organization (partial unique index), and a page can then use it (`landing_pages.domain_id`). Serving: the web app's `src/proxy.ts` treats any host not in `APP_HOSTS` (and with a dot) as a customer domain, rewrites `/{page address}` to the internal `/d/{host}/{page address}` route, lets only Next's assets and `/api/v1/public/*` through, and answers 404 for everything else (so sign-in and app screens never open on a customer's domain, and `/d/*` is refused on the app's own hosts). The API finds the live page with `app_find_domain_page`. Forms accept submissions from the organization's verified domains through a content-module port, without the domain being listed as an embed site. The CNAME points at the pages host; certificates for customer hosts are issued by the hosting layer (for example on-demand TLS at the edge), which is infrastructure and is documented in PRODUCTION_READINESS as not yet deployed. Domains are checked when someone presses Verify; there is no periodic re-check yet.
- **Multi-step and conditional forms (5c).** A field has a `step` (steps follow the order of the fields) and an optional `show_if` on an earlier choice field. The forms domain's `isShown` is the single rule: `parseSubmission` skips fields whose condition is not met (not required, not saved), and the two browser renderers (`public-form.tsx` and `embed.js`) apply the same rule to show fields, check each step's required answers before moving on, and jump back to the step with an error the API reports.

## 36. Phase 4 implementation notes (slice 4d part 2: playbooks, journey report, J4)

- **Playbooks.** Five starting points in `journeys/domain/playbooks.ts`: welcome series (contact created; tips or a reminder depending on opens and clicks), lead nurture (becomes a lead; three emails, then clickers are set to marketing qualified and the creator is notified; goal: sales qualified or later), e-book follow-up (the brief's J4: form submitted, tag, e-book email, after 2 days a branch on "clicked", 3 days later an offer; goal: customer), re-engagement (enters a segment; "we miss you", then a last email to those who do not click within 7 days) and webinar (form submitted; confirmation, the creator is notified, a reminder the next day and a follow-up). `GET /journey-playbooks` lists them with what each needs (a form, a tag or a segment). `POST /journeys` with `playbook` creates each email as a new template of the brand (content module, `TemplateInput.copy`: the brand's starting document with the playbook's heading and text, without the button and, when the brand has no logo, without the logo) and a draft that uses them and the chosen sender. Nothing is published or sent. Creating from a playbook needs `content.write` too. The templates are created before the journey; if the journey then cannot be created (for example the journey limit), they stay as ordinary templates.
- **Journey report.** `GET /journeys/{id}/report?days=7|30|90` describes the contacts who entered in the period: entries and goals by day (organization time zone), how their runs ended and the conversion rate (goal reached ÷ entered), how many reached each step of the published version and with what outcome, and for each email step sent, delivered, bounced, complained, opened and clicked with the campaign report's counting rules, read from the messages the runs sent. Computed on request. The Report tab shows it as tables.
- **J4 end to end.** `e2e/journey-playbook.spec.ts` runs the brief's journey in the browser: the e-book playbook with a form and tag, publish with the change list, a visitor submitting the hosted form, the worker starting the run, the contact's steps (tag added, e-book email queued, waiting) and the report. The version-change and failure scenarios of J4 are covered at the API level (journeys suite, 4a and 4c).
