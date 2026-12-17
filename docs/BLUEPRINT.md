# VEYRA Marketing: Phase 0 Blueprint

*Marketing and Customer Engagement Platform. Part of the VEYRA ecosystem.*

Status: **Reviewed; Phase 1 decisions accepted**, 17 Dec 2026. Nothing in this repository is implemented yet; every item below is at status **Planned** (see [DEVELOPMENT_PROGRESS.md](../DEVELOPMENT_PROGRESS.md)).

> **Accepted 17 Dec 2026 (product owner):** all recommendations in [OPEN_DECISIONS.md](OPEN_DECISIONS.md), including D-01 hosting in **AWS Mumbai (`ap-south-1`)** with a region-independent architecture; D-02 the **VEYRA Sales TypeScript stack** wherever practical, with no dependency on Sales code; D-03 **no workspaces in v1, Brands** for multi-brand organizations with a data model that can add workspaces later. Details in [OPEN_DECISIONS.md](OPEN_DECISIONS.md#accepted-decisions).

Legend used across these documents: **[Confirmed]** stated in the master brief; **[Recommendation]** my proposal, change it if wrong; **[Open]** needs a product-owner decision ([OPEN_DECISIONS.md](OPEN_DECISIONS.md)).

## How to read this blueprint

| # | Deliverable asked for in the brief (§48) | Document |
|---|---|---|
| 1 | Product vision and positioning | [product/PRODUCT_VISION.md](product/PRODUCT_VISION.md) |
| 2 | Competitor analysis | [product/COMPETITOR_ANALYSIS.md](product/COMPETITOR_ANALYSIS.md) |
| 3 | Product requirements | [product/PRODUCT_REQUIREMENTS.md](product/PRODUCT_REQUIREMENTS.md) |
| 4 | Information architecture | [product/INFORMATION_ARCHITECTURE.md](product/INFORMATION_ARCHITECTURE.md) |
| 5 | Technical architecture | [architecture/ARCHITECTURE.md](architecture/ARCHITECTURE.md), [decisions/](decisions/) (ADRs), [architecture/MODULE_CATALOG.md](architecture/MODULE_CATALOG.md) |
| 6 | Database architecture | [database/DATABASE_SCHEMA.md](database/DATABASE_SCHEMA.md) |
| 7 | UX/UI design direction | [design-system/DESIGN_SYSTEM.md](design-system/DESIGN_SYSTEM.md) |
| 8 | API and event contracts | [api/API_DOCUMENTATION.md](api/API_DOCUMENTATION.md), [integration-contracts/EVENT_CATALOG.md](integration-contracts/EVENT_CATALOG.md), [integration-contracts/VEYRA_INTEGRATION_CONTRACT.md](integration-contracts/VEYRA_INTEGRATION_CONTRACT.md) |
| 9 | Security and global readiness | [security/SECURITY.md](security/SECURITY.md), [security/GLOBAL_READINESS.md](security/GLOBAL_READINESS.md) |
| 10 | Development roadmap | [product/PRODUCT_ROADMAP.md](product/PRODUCT_ROADMAP.md) |
| 11 | Open decisions | [OPEN_DECISIONS.md](OPEN_DECISIONS.md) |
| 12 | Progress framework | [../DEVELOPMENT_PROGRESS.md](../DEVELOPMENT_PROGRESS.md) |
| + | Hosting and cost estimates | [deployment/DEPLOYMENT.md](deployment/DEPLOYMENT.md), [deployment/EU_REGION_PLAN.md](deployment/EU_REGION_PLAN.md) |
| + | Testing strategy | [testing/TESTING.md](testing/TESTING.md) |

## Discovery: what I inspected

- **VEYRA Sales** (`subhashchowdarygadde-ops/Veyra-Sales`, commit `4453e64`, read only). It is a TypeScript pnpm monorepo: Next.js 16 web app, Fastify 5 + Zod API built as a modular monolith, PostgreSQL 16 with forced row-level security keyed on `organization_id`, hand-written SQL migrations, a transactional outbox with a checked event catalogue, Vitest and Playwright, GitHub Actions CI, and an AWS Mumbai target design on ECS Fargate + RDS. It also publishes the ecosystem contracts (`docs/integration-contracts/`: organization identity, user identity, authentication, authorization, API standards, event standards, audit standards, Hub readiness). Nothing in Sales was changed.
- **VEYRA Desk**: not available. It is not on GitHub under the accounts this session can see, and the only folder on the connected Mac is `VEYRA_SALES`. This matches the Sales repository's own note (ADR-0002: "Desk not available yet"). The plan below does not depend on Desk.
- **VEYRA_Marketing repository**: empty when inspected.

## The ten decisions that shape everything else

1. **Same stack as VEYRA Sales wherever practical (accepted, D-02), with three additions Sales has no workload for** ([ADR-0002](decisions/ADR-0002-technology-stack.md)). TypeScript end to end, Next.js web, Fastify + Zod API, PostgreSQL 16 with RLS. Differences: a **separate worker process** with a Postgres-backed job queue (Graphile Worker) instead of in-process timers, because sending and journeys are Marketing's core workload; **Kysely** as a typed query builder, because segments compile user-defined conditions into SQL and string-built SQL is where injection and tenant leaks happen; and **monthly-partitioned event tables** from day one.
2. **Modular monolith, three deployables** (web, api, worker) from one repository ([ADR-0001](decisions/ADR-0001-modular-monolith.md)).
3. **Tenant = organization; Brands, not workspaces, in v1 (accepted, D-03)** ([ADR-0012](decisions/ADR-0012-brands-now-workspaces-later.md)). Tenant isolation is enforced twice: application authorization and PostgreSQL forced RLS, exactly as Sales does, so Hub can issue the same `org_id` to both apps ([ADR-0003](decisions/ADR-0003-tenant-isolation.md)).
4. **One audience model, not an email list.** A contact has many identifiers (email, phone, external ids, anonymous ids) and a separate consent ledger per channel and purpose. Nothing is marketable without a consent basis ([ADR-0006](decisions/ADR-0006-audience-and-consent.md)).
5. **One message pipeline for every channel.** Campaigns and journeys both produce *message intents*; a single dispatcher applies suppression, consent, frequency caps, quiet hours and provider rate limits, then hands off to channel adapters ([ADR-0007](decisions/ADR-0007-messaging-pipeline.md)).
6. **Journeys are a durable state machine on Postgres**, not a distributed workflow platform. Published versions are immutable snapshots; each contact's run advances step by step through idempotent jobs ([ADR-0008](decisions/ADR-0008-journey-engine.md)).
7. **Content is a block document (JSON)**, rendered to email HTML through MJML and to landing pages through a static renderer, with Liquid for personalization: no user code ever executes ([ADR-0009](decisions/ADR-0009-content-model-and-rendering.md)).
8. **Events go in a partitioned Postgres table with rollups for analytics.** No Kafka, ClickHouse or Elasticsearch until measured volume justifies them; the thresholds are written down ([ADR-0005](decisions/ADR-0005-events-and-analytics-storage.md)).
9. **Amazon SES first, behind an adapter**, with a local capture provider for development and a safety switch that makes real sending impossible until the owner turns it on ([ADR-0010](decisions/ADR-0010-email-provider.md)).
10. **Follow the existing VEYRA ecosystem contracts** (envelope, error format, API standards) published by Sales, instead of the event names proposed in the brief (`marketing.contact.created`): the ecosystem standard already identifies the producer with `source: "veyra-marketing"` and uses `entity.verb_past` names ([ADR-0004](decisions/ADR-0004-events-and-outbox.md)).

## Where I challenge the brief

| Brief says | My recommendation | Why |
|---|---|---|
| Phase order: Email (3) → Automation (4) → Forms (5) | Move **basic forms** (hosted + embeddable, consent capture, double opt-in) into the Audience phase; keep the landing-page builder in Phase 5 | Forms are how audiences legally grow, and the brief's own example journey starts with a form submission. Without forms, automation has no realistic trigger in testing. |
| Top-level navigation of 9 items incl. Integrations | 8 items: **Home, Audience, Campaigns, Journeys, Content, Forms & Pages, Social, Analytics**; Integrations moves under Settings → *Apps & developers* | Integrations is set up once and visited rarely; Audience comes before Campaigns because everything starts from it. ([INFORMATION_ARCHITECTURE.md](product/INFORMATION_ARCHITECTURE.md)) |
| Workspaces as a tenant layer under organization | **No workspace layer in v1.** Organization is the tenant; multi-brand needs are covered by *brands* (brand kit + sender identities + footer address) | **Accepted (D-03).** A second scoping layer touches every query, permission and URL. Brand-scoped objects carry `brand_id` so workspaces can be added later ([ADR-0012](decisions/ADR-0012-brands-now-workspaces-later.md)). |
| Event names `marketing.contact.created` | `contact.created` with `source: "veyra-marketing"` | Matches the envelope VEYRA Sales already ships. |
| Measure opens | Show opens, but label them **"Opens (estimated)"** and exclude machine opens where detectable; success metrics default to clicks and conversions | Apple Mail Privacy Protection and image proxies inflate opens. |
| (not in brief) | **Sending-reputation protection for a multi-tenant sender**: new-tenant sending limits, domain authentication before bulk sends, automatic pause on high bounce/complaint rates, acceptable-use policy | One bad tenant can damage deliverability for every tenant on shared infrastructure. This is the biggest operational risk of the product. |
| (not in brief) | **Mandatory sender-domain authentication** (SPF/DKIM aligned, DMARC present) before any bulk send, plus RFC 8058 one-click unsubscribe headers | Gmail and Yahoo require these for bulk senders and keep complaint rates under 0.3%. |
| (not in brief) | **Global frequency cap and quiet hours** across campaigns *and* journeys, in the contact's time zone | Prevents a contact getting three emails in one day from different teams. |
| (not in brief) | **SaaS plan limits and usage metering** (contacts, sends, AI credits) in Phase 1 foundation, billing integration later | Needed to run the product commercially and to cap costs from abuse. |
| (not in brief) | **Pricing principle: never bill for unsubscribed or suppressed contacts** | A common complaint about Mailchimp; a simple, honest differentiator. [Open] D-08 |

## Proposed release plan (summary)

Full detail in [PRODUCT_ROADMAP.md](product/PRODUCT_ROADMAP.md).

| Release | Contains | Rough effort |
|---|---|---|
| **Foundation** (Phase 1) | Shell, auth, orgs, roles, design system, jobs, files, audit, usage limits | 3–4 weeks |
| **Audience** (Phase 2) | Contacts, fields, tags, lists, import, dedupe, segments, consent, timeline, **basic forms** | 5–6 weeks |
| **Email** (Phase 3) | Editor, templates, campaigns, SES, tracking, suppression, reporting | 5–6 weeks |
| **Journeys** (Phase 4) | Builder, engine, triggers, actions, versions, monitoring | 5–6 weeks |
| **→ First commercial launch (MVP)** | Phases 1–4 + production hardening slice | |
| Phase 5 | Landing pages, custom domains, web tracking | 4 weeks |
| Phase 6 | Content Studio, brand kit, social calendar and first publishing integrations | 4–5 weeks |
| Phase 7 | Attribution, A/B, health score, AI assistant, Sales integration | 6+ weeks |
| Phase 8 | Hardening, load tests, DR drill, runbooks (continuous, with a final gate) | 3–4 weeks |

Estimates are calendar weeks for one engineer working with Claude Code at the pace the VEYRA Sales repository shows; they are planning figures, not commitments.

## Decisions I need from you

Listed with a recommendation each in [OPEN_DECISIONS.md](OPEN_DECISIONS.md). All 11 decisions (D-01 to D-11) are accepted as recommended, so nothing blocks Phase 1. Two actions fall to the product owner later: apply for SES production access at the start of Phase 3 (D-05) and register the tracking and pages domains before Phases 3 and 5 (D-10).
