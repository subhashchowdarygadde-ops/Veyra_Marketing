# ADR-0002: Technology stack

Status: **Accepted** (17 Dec 2026, product owner: D-02).

> **Product-owner direction:** use the same TypeScript stack as VEYRA Sales wherever practical; reuse its proven architectural patterns and development conventions; keep VEYRA Marketing independently deployable with no direct dependency on VEYRA Sales code.

**Context.** The brief asks to inspect existing VEYRA code and not to copy it blindly [§20]. VEYRA Desk is not available. VEYRA Sales (inspected read-only at `4453e64`) uses TypeScript, pnpm workspaces, Next.js 16, Fastify 5 + Zod, node-postgres with hand-written SQL, PostgreSQL 16 with forced RLS, Vitest, Playwright, GitHub Actions, AWS ECS Fargate + RDS (design). Its ADR-0002 already anticipates a typed query builder "later".

**Options.**
- (a) Copy the Sales stack exactly.
- (b) Sales stack family with Marketing-specific additions (typed query builder, separate worker with a Postgres job queue, partitioned event tables).
- (c) Different stack (e.g. NestJS + Prisma, or Elixir/Phoenix for concurrency, or Go for the dispatcher).

**Decision.** (b).

| Concern | Choice | Why |
|---|---|---|
| Language | TypeScript (strict) everywhere | One language across UI, API, contracts, renderers; same as Sales, so people and patterns move between apps |
| Frontend | Next.js (App Router) + React, CSS variables + CSS modules, `packages/ui` | Matches Sales; server rendering for public pages and runtime; no Tailwind/UI-kit lock-in, tokens shared with VEYRA design system |
| Canvas | React Flow (`@xyflow/react`, MIT) for journeys | Mature node/edge canvas; we own node rendering and validation |
| Drag and drop | `dnd-kit` for email/page/form builders | Accessible, headless |
| Backend | Fastify 5 + Zod (`fastify-type-provider-zod`), OpenAPI generated | Matches Sales; fast, explicit, low magic |
| DB | PostgreSQL 16 (RDS), forced RLS | Proven in Sales; JSONB, partitioning, trigram search, `SKIP LOCKED` |
| Data access | **Kysely** + generated types; SQL migrations | Segment compiler needs composable, parameterised, type-checked queries; avoids ORM magic and keeps RLS/locking explicit |
| Jobs | **Graphile Worker** in `apps/worker` | Postgres-backed: transactional enqueue, run-at delays for journey waits, cron, job keys for idempotency; no Redis needed |
| Workflow execution | In-house journey engine on Graphile Worker (ADR-0008) | Temporal/Step Functions not justified yet [§12] |
| Templates | LiquidJS (strict), MJML | Safe personalization; proven responsive email rendering |
| Validation | Zod schemas in `packages/contracts`, shared by web and api | Single source for DTOs, OpenAPI, event JSON Schemas |
| Auth | Local auth provider (Argon2id, sessions, CSRF, TOTP) behind the VEYRA `AuthProvider` contract; Hub OIDC later | Same contract as Sales |
| Files | S3 via `platform/files` port; presigned uploads/downloads | |
| Email | Amazon SES adapter + local capture adapter (Mailpit) (ADR-0010) | |
| Observability | OpenTelemetry, pino, CloudWatch; Sentry-compatible error tracking | |
| Testing | Vitest (unit, DB, API), Playwright (E2E), Testcontainers/CI Postgres, k6 (load), axe (a11y) | |
| CI/CD | GitHub Actions; Docker images; ECS deploy (after approval) | |
| Package manager | pnpm workspaces, Node 22 LTS | Matches Sales |

**Reasoning.** Shared language and conventions with Sales reduce cost for a small team and make the future shared `packages/ui` and contracts practical, while the additions address workloads Sales does not have.

**Trade-offs.** Graphile Worker on the primary database adds load to it; thresholds for moving to SQS are recorded in ARCHITECTURE §6. Kysely is a new dependency relative to Sales.

**Consequences.** Revisit when Desk is inspected; differences go into the integration guidelines, not a rewrite.

## Reuse from VEYRA Sales without a code dependency

Patterns are re-implemented in this repository (copied and adapted, with attribution in the module README), never imported from Sales packages or linked as a submodule. Nothing in the build, runtime or tests requires the Sales repository.

| Sales pattern (inspected at `4453e64`) | Reused in Marketing as |
|---|---|
| pnpm workspaces, Node 22, TypeScript strict, ESLint + Prettier, Vitest, Playwright, GitHub Actions with a Postgres service | Same tooling and versions at Phase 1 start |
| `withTenant` / `withoutTenant` transactions with `SET LOCAL app.org_id`; `app_current_org()`; forced RLS policy loop in migrations | Same functions and migration pattern (Kysely wraps the transaction client) |
| Plain SQL migrations `NNNN_name.up/down.sql` with a small migrator; backup drill role | Same layout under `database/` |
| Fastify + Zod type provider, OpenAPI generation, error envelope and codes, cursor pagination, idempotency keys | Same API conventions (API_DOCUMENTATION.md) |
| Transactional outbox, checked event catalogue, `outbox_consumptions` | Same envelope and mechanism (ADR-0004) |
| Argon2id local auth, cookie sessions, CSRF, rate limits; permission catalogue with scopes; default + custom roles | Same approach in `identity` and `organization` |
| Design tokens and v1 components | Same tokens with the Marketing accent (DESIGN_SYSTEM.md) |
| Docker images: one image for api/worker, separate migrate target, non-root user | Same, with a dedicated `worker` command |

Where Marketing differs (Kysely, Graphile Worker, a separate worker process, partitioned event tables) it is because Sales has no equivalent workload; each difference is listed in the table above under "Decision". These are additions on the same stack, not a different stack.
