# VEYRA Marketing

*Marketing and Customer Engagement Platform. Part of the VEYRA suite.*

VEYRA Marketing is a browser-based, multi-tenant SaaS application where businesses plan, create, send, automate and measure their marketing on one audience record: **one platform to plan marketing, engage audiences, generate leads and measure growth.**

Technical identifier: `veyra-marketing`. It is independently deployable and integrates with other VEYRA applications (VEYRA Sales, VEYRA Hub) only through versioned APIs and events.

## Status

**Phase 1 (platform foundation): implemented and tested locally.** Accounts, organizations with a default brand, multiple brands with isolation, members, roles, API keys, audit log, plan limits, files, background jobs and the web app shell. Marketing modules (audience, campaigns, journeys, …) follow in Phases 2–7. Start with [docs/BLUEPRINT.md](docs/BLUEPRINT.md) and the [developer guide](docs/development/DEVELOPER_GUIDE.md); progress is tracked in [DEVELOPMENT_PROGRESS.md](DEVELOPMENT_PROGRESS.md).

```bash
pnpm install
docker compose -f infrastructure/local/docker-compose.yml up -d
cp .env.example .env && set -a && . ./.env && set +a
pnpm --filter @veyra-marketing/contracts build && pnpm db:migrate
pnpm dev:api & pnpm dev:worker & pnpm dev:web   # http://localhost:3000
```

## Documentation map

| Area | Document |
|---|---|
| Blueprint (start here) | [docs/BLUEPRINT.md](docs/BLUEPRINT.md) |
| Product | [Vision](docs/product/PRODUCT_VISION.md) · [Competitors](docs/product/COMPETITOR_ANALYSIS.md) · [Requirements](docs/product/PRODUCT_REQUIREMENTS.md) · [Information architecture](docs/product/INFORMATION_ARCHITECTURE.md) · [Roadmap](docs/product/PRODUCT_ROADMAP.md) |
| Architecture | [Architecture](docs/architecture/ARCHITECTURE.md) · [Module catalogue](docs/architecture/MODULE_CATALOG.md) · [Decisions (ADRs)](docs/decisions/README.md) |
| Data | [Database schema](docs/database/DATABASE_SCHEMA.md) |
| Contracts | [API](docs/api/API_DOCUMENTATION.md) · [Event catalogue](docs/integration-contracts/EVENT_CATALOG.md) · [VEYRA integration contract](docs/integration-contracts/VEYRA_INTEGRATION_CONTRACT.md) |
| Design | [Design system](docs/design-system/DESIGN_SYSTEM.md) |
| Security & compliance | [Security](docs/security/SECURITY.md) · [Global readiness](docs/security/GLOBAL_READINESS.md) |
| Operations | [Deployment & costs](docs/deployment/DEPLOYMENT.md) · [EU region plan](docs/deployment/EU_REGION_PLAN.md) · [Testing](docs/testing/TESTING.md) |
| Development | [Developer guide](docs/development/DEVELOPER_GUIDE.md) |

Stack (ADR-0002, accepted): TypeScript, Next.js, Fastify + Zod, PostgreSQL 16 with forced row-level security, Kysely, Graphile Worker; Amazon SES and AWS ECS Fargate + RDS in `ap-south-1` once infrastructure is approved.
