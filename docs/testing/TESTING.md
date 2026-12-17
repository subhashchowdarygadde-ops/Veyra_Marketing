# Testing Strategy

Testing is mandatory and a feature is **Verified** only when its tests have run and passed in CI [§40, §45]. A green suite is not a security or legal certification.

| Level | Tooling | Scope | Runs |
|---|---|---|---|
| Unit | Vitest | Domain rules: campaign/journey state machines, eligibility (consent × suppression × caps × quiet hours), segment rule validation and compilation (AST → SQL snapshot), Liquid rendering and fallbacks, MJML output, provider response normalisation, time-zone scheduling, phone/locale utilities | Every push |
| Database | Vitest + real PostgreSQL 16 | Migrations up/down, RLS present and forced on every tenant table (catalogue query), constraints, partition maintenance, segment SQL against seeded data | Every push |
| API / integration | Vitest + Fastify inject + Postgres + fake providers | Endpoints, authn/authz matrix per role, **tenant isolation over the full route table**, idempotency, webhooks (signature, dedupe, out-of-order), jobs (retry, dead-letter, idempotent steps) | Every push |
| End-to-end | Playwright against local stack (Mailpit capture provider) | Journeys J1–J7 from the PRD: campaign, audience, automation, forms, consent, security | Every PR |
| Contract | Generated OpenAPI + event JSON Schema diff tests | Published contracts match code | Every push |
| Accessibility | axe-core in Playwright; manual screen-reader passes per milestone | App pages, generated forms and landing pages | Every PR / milestone |
| Visual regression | Playwright screenshots of Storybook | Design-system components | Every PR |
| Load / performance | k6 + seeded 1M-contact org | Dispatch throughput, segment refresh, event ingestion, API p95 | Per milestone + Phase 8 |
| Resilience | Fault injection in provider fakes (timeouts, 429, duplicates, out-of-order webhooks) | Retry, backpressure, dedupe | Per milestone |
| Security | ZAP baseline vs staging, dependency audit, secret scanning, XSS/template-injection corpus, SSRF tests | | CI + Phase 8 pen test |
| Localisation / time | Pseudo-locale build, RTL snapshot, DST and time-zone matrix tests for schedules and quiet hours | | Every push |

**Test data.** Factories in `packages/testing`, two-org fixtures by default (every test can assert isolation), deterministic clock, fake providers for email/SMS/WhatsApp/social/AI, no real sends ever from tests.

**Reporting.** Each milestone handover lists tests written / executed / passed / failed and known limitations, linked from DEVELOPMENT_PROGRESS.md.

## Implemented suites (Phase 1 and Phase 2 slice 2a)

The suites that exist today, the databases they use and how to run them are listed in the [developer guide](../development/DEVELOPER_GUIDE.md) §4. CI runs them on every pull request (`.github/workflows/ci.yml`), together with the end-to-end tests and a smoke test of the production container images.

## Load test

The 1M-contact load test for import and segment refresh (the Phase 2 exit criterion), how to run it and its latest results are in [LOAD_TEST.md](LOAD_TEST.md).
