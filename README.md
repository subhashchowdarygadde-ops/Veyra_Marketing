# VEYRA Marketing

*Marketing and Customer Engagement Platform. Part of the VEYRA suite.*

VEYRA Marketing is a browser-based, multi-tenant SaaS application where businesses plan, create, send, automate and measure their marketing on one audience record: **one platform to plan marketing, engage audiences, generate leads and measure growth.**

Technical identifier: `veyra-marketing`. It is independently deployable and integrates with other VEYRA applications (VEYRA Sales, VEYRA Hub) only through versioned APIs and events.

## Status

**Phases 1 to 4 are implemented and tested:** accounts, organizations and brands, audience and forms, email campaigns with delivery and reporting, and journeys (builder, triggers, playbooks, monitoring and report). Next is the hardening slice before the MVP launch, then Phases 5 to 8. Start with [docs/BLUEPRINT.md](docs/BLUEPRINT.md) and the [developer guide](docs/development/DEVELOPER_GUIDE.md); progress is tracked in [DEVELOPMENT_PROGRESS.md](DEVELOPMENT_PROGRESS.md).

### Run it on your computer

Needs Node 22, Docker (running) and git. Nothing is really emailed: campaign and journey emails go to the app's Test inbox, account emails to the local mailbox at http://localhost:8025.

```bash
git clone https://github.com/subhashchowdarygadde-ops/Veyra_Marketing.git
cd Veyra_Marketing                      # every command below runs in this folder
corepack enable && pnpm install
cp .env.example .env
set -a && . ./.env && set +a            # again in every new terminal window
docker compose -f infrastructure/local/docker-compose.yml up -d --wait
pnpm build:deps && pnpm db:migrate
pnpm dev                                # web, API and worker; open http://localhost:3000
```

Sign up at http://localhost:3000/signup and confirm your email from the local mailbox. Sending domains ending in `.test` count as verified, so campaigns and journeys can be tried at once.

**Another app already uses port 3000, 4000, 5432 or 8025** (for example VEYRA Sales): before the `set -a` line, edit `.env` and change `WEB_PORT`, `API_PORT`, `POSTGRES_PORT` or the Mailpit ports, together with the URLs that use them (`WEB_PUBLIC_URL`, `API_PUBLIC_URL`, `API_INTERNAL_URL`, `DATABASE_URL`, `DATABASE_OWNER_URL`, `SMTP_URL`), as the comments in `.env.example` say.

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
