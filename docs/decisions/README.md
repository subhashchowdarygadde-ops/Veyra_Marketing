# Architecture Decision Records

Format: Context · Options · Decision · Reasoning · Trade-offs · Consequences. Status is **Proposed** until the product owner confirms the blueprint; then **Accepted**. Superseded ADRs stay in place with a link to their replacement.

| ADR | Title | Status |
|---|---|---|
| [0001](ADR-0001-modular-monolith.md) | Modular monolith with three deployables | Proposed |
| [0002](ADR-0002-technology-stack.md) | Technology stack | **Accepted** (D-02) |
| [0003](ADR-0003-tenant-isolation.md) | Tenant isolation: organization as tenant, app checks + forced RLS | **Accepted** (D-03) |
| [0004](ADR-0004-events-and-outbox.md) | Ecosystem event envelope and transactional outbox | Proposed |
| [0005](ADR-0005-events-and-analytics-storage.md) | Event storage, analytics and search without extra infrastructure | Proposed |
| [0006](ADR-0006-audience-and-consent.md) | Unified audience model and consent ledger | Proposed |
| [0007](ADR-0007-messaging-pipeline.md) | One messaging pipeline with channel adapters | Proposed |
| [0008](ADR-0008-journey-engine.md) | Journey engine as a durable state machine on Postgres | Proposed |
| [0009](ADR-0009-content-model-and-rendering.md) | Block content model, MJML and Liquid | **Accepted** (D-06) |
| [0010](ADR-0010-email-provider.md) | Email provider: Amazon SES behind an adapter | **Accepted** (D-05) |
| [0011](ADR-0011-hosting.md) | Hosting on AWS ECS Fargate + RDS | **Accepted** (D-01, ap-south-1) |
| [0012](ADR-0012-brands-now-workspaces-later.md) | Brands now, workspaces later | **Accepted** (D-03) |
