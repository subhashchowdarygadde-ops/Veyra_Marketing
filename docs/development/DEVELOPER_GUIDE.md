# Developer guide

How to run, test and extend VEYRA Marketing. Architecture background: [ARCHITECTURE.md](../architecture/ARCHITECTURE.md).

## 1. Prerequisites

Node 22, pnpm 10 (`corepack enable`), Docker (for PostgreSQL 16 and Mailpit), and for end-to-end tests a Chromium that Playwright can use (`pnpm --filter @veyra-marketing/web exec playwright install chromium`).

## 2. First run

```bash
pnpm install
cp .env.example .env && set -a && . ./.env && set +a              # ports and URLs: see the top of .env.example
docker compose -f infrastructure/local/docker-compose.yml up -d --wait   # PostgreSQL 16 + Mailpit
pnpm build:deps     # content-model, contracts and the API (the worker loads the API's job handlers)
pnpm db:migrate     # as veyra_marketing_owner
pnpm dev            # all three below at once, or one per terminal:
pnpm dev:api        # http://localhost:4000  (health: /health/ready)
pnpm dev:worker     # imports, exports; sends system emails to Mailpit: http://localhost:8025
pnpm dev:web        # http://localhost:3000 (WEB_PORT)
```

Sign up at http://localhost:3000/signup, open the confirmation email in Mailpit, then create your organization (its default brand is created with it).

**Database roles.** `infrastructure/local/postgres-init.sql` creates `veyra_marketing_owner` (owns the schema, runs migrations, *not* a superuser) and the migrations create `veyra_marketing_app` (used by the API and worker, subject to row-level security). Never point the apps at a superuser: superusers skip RLS and hide isolation bugs. If you use your own PostgreSQL instead of Compose, run the same SQL there.

## 3. Commands

| Command | What it does |
|---|---|
| `pnpm lint` | ESLint (incl. no region literals, no imports from other VEYRA apps) + module boundary check |
| `pnpm format` / `pnpm format:check` | Prettier |
| `pnpm typecheck` | TypeScript in every package |
| `pnpm build` | Builds contracts, database scripts, API, worker and web |
| `pnpm test` | Unit, database, API and worker tests (needs PostgreSQL; see §4) |
| `pnpm --filter @veyra-marketing/web e2e` | Playwright end-to-end tests: resets the E2E database, starts the API, the worker and the web app (builds must exist: `pnpm --filter @veyra-marketing/api build` and `pnpm --filter @veyra-marketing/web build`) |
| `pnpm db:migrate`, `pnpm db:reset` | Apply migrations; drop and recreate a `veyra_marketing*` database |
| `bash infrastructure/docker/smoke-test.sh` | Runs the four production images together (after building them, see §7) |

## 4. Tests

| Suite | Where | Database |
|---|---|---|
| Unit (TOTP vectors, policies, plans, naming, identifier normalisation, custom field values, marketability, CSV rules) | `apps/api/test/unit` | none |
| API integration: identity, organizations, brands, platform, audience, consent, imports, merges, exports | `apps/api/test/*.test.ts` | `veyra_marketing_test` (reset per run) |
| Tenant isolation (every route, RLS catalogue, cross-tenant writes) | `apps/api/test/tenant-isolation.test.ts` | same |
| Brand isolation (members and API keys limited to brands, composite keys) | `apps/api/test/brand-isolation.test.ts` | same |
| Schema types (`db-schema.ts` matches the database) | `apps/api/test/schema-types.test.ts` | same |
| Migrations (up/down/up, checksum guard, reset guard) | `database/test` | `veyra_marketing_migrations_test` |
| Worker tasks | `apps/worker/test` | `veyra_marketing_worker_test` |
| Event contracts | `packages/contracts/test` | none |
| End to end (browser) | `apps/web/e2e` | `veyra_marketing_e2e` |

Tests connect with `TEST_DATABASE_OWNER_URL` (default `postgres://veyra_marketing_owner:owner_dev@localhost:5432/veyra_marketing_test`); E2E uses `E2E_DATABASE_OWNER_URL`. Imports and exports are run in API tests by calling the service's `run` (the worker's own test runs one through Graphile Worker). Time is controlled with `TestClock`; emails are read from the job queue, so no mail server is needed. Set `TEST_LOG_LEVEL=error` to see API errors while debugging a test.

## 5. Adding to a module

Each module lives in `apps/api/src/modules/<name>/` with `domain/`, `application/`, `presentation/` (and `infrastructure/` when it talks to the outside world) and exports its public API from `index.ts`.

1. **Table.** Add a new migration `database/migrations/NNNN_name.up.sql` + `.down.sql` (never edit an applied one). Every tenant table has `organization_id`, is added to the RLS loop (forced RLS, `tenant_isolation` and `owner_access` policies), and brand-scoped tables get `brand_id` with a composite FK to `brands (organization_id, id)`. Add the table to `src/shared/db-schema.ts` (the schema-types test fails until you do) and to `OWNERSHIP` in `scripts/check-boundaries.mjs`.
2. **Service.** Take a `TenantContext`; call `requirePermission`; run queries in `withTenant`; use `scopeToBrands` for lists and `assertBrandAccess` for single objects; write `audit(...)` and `enqueueEvent(...)` in the same transaction.
3. **Route.** Zod schemas for params, query and body; return `ok(req, data)`; never mark a route public unless it must work signed out.
4. **Permission.** Add it to `domain/permission-catalogue.ts` (with `available: true` once something checks it) and to the system roles that should hold it.
5. **Event.** Add the type and its Zod schema to `packages/contracts/src/events.ts` and to `docs/integration-contracts/EVENT_CATALOG.md`.
6. **Job.** Name it `area:verb`, enqueue it with `enqueueJob` inside the transaction. Business work goes into a handler in `apps/api/src/jobs.ts` (built from the module's services; tests call the service directly); the worker registers it as a task (`apps/worker/src/tasks/`, listed in `main.ts`).
7. **Tests.** Add API tests, and add the new `:id` routes' fixtures to `tenant-isolation.test.ts` (the test fails for routes it has no fixture for).
8. **Docs.** Update the module README, API documentation, DATABASE_SCHEMA and DEVELOPMENT_PROGRESS in the same PR.

## 6. Configuration and regions

All configuration is environment variables, validated at start-up (`apps/api/src/config/env.ts`, `apps/worker/src/config.ts`); `.env.example` lists them. `AWS_REGION` and `CELL_ID` say where a deployment runs; code never names a region (ESLint enforces it). A new organization records `data_region` from its cell. See [EU_REGION_PLAN.md](../deployment/EU_REGION_PLAN.md).

## 7. Container images

```bash
docker build -f infrastructure/docker/node.Dockerfile --target api -t veyra-marketing-api .
docker build -f infrastructure/docker/node.Dockerfile --target worker -t veyra-marketing-worker .
docker build -f infrastructure/docker/node.Dockerfile --target migrate -t veyra-marketing-migrate .
docker build -f infrastructure/docker/web.Dockerfile -t veyra-marketing-web .
```

Behind a TLS-inspecting proxy, pass its CA bundle as a build secret: `--secret id=extra_ca,src=/path/to/ca.pem`. Nothing is deployed to AWS from this repository yet (see [DEPLOYMENT.md](../deployment/DEPLOYMENT.md)); provisioning waits for approval.
