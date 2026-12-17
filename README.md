# VEYRA Marketing

*Marketing and Customer Engagement Platform. Part of the VEYRA suite.*

VEYRA Marketing is a browser-based, multi-tenant SaaS application where businesses plan, create, send, automate and measure their marketing on one audience record: **one platform to plan marketing, engage audiences, generate leads and measure growth.**

Technical identifier: `veyra-marketing`. It is independently deployable and integrates with other VEYRA applications (VEYRA Sales, VEYRA Hub) only through versioned APIs and events.

## Status

**Phase 0 (discovery and blueprint): awaiting product-owner review.** No application code exists yet. Start with [docs/BLUEPRINT.md](docs/BLUEPRINT.md); progress is tracked in [DEVELOPMENT_PROGRESS.md](DEVELOPMENT_PROGRESS.md) and decisions needing the owner are in [docs/OPEN_DECISIONS.md](docs/OPEN_DECISIONS.md).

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
| Operations | [Deployment & costs](docs/deployment/DEPLOYMENT.md) · [Testing](docs/testing/TESTING.md) |

Planned stack (pending confirmation, see ADR-0002): TypeScript, Next.js, Fastify + Zod, PostgreSQL 16 with row-level security, Kysely, Graphile Worker, Amazon SES, AWS ECS Fargate + RDS.

The developer guide (setup, adding a module, an API, a provider or a journey action) is written in Phase 1 together with the code it describes.
