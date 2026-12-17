# ADR-0002: Technology stack

Status: **Proposed** (17 Dec 2026). Needs product-owner confirmation ([Open] D-02).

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
