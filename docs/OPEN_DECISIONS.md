# Open Decisions

Only decisions that genuinely need the product owner. **All 11 decisions are accepted** (D-01 to D-03 and D-04 to D-11, 17 Dec 2026). New decisions are added to the table below as they arise. Each has a recommendation; if you agree, reply "accept D-xx" (or "accept all") and the ADRs move to Accepted.

| Id | Decision | Options | Recommendation | Why | Blocks |
|---|---|---|---|---|---|
| — | No open decisions | | | | |

## Accepted decisions

| Id | Decision | Accepted (17 Dec 2026) | Recorded in |
|---|---|---|---|
| D-01 | Hosting region | AWS Mumbai (`ap-south-1`) for the initial deployment, prioritising cost efficiency. The architecture stays region-independent so EU hosting and data residency can be added later without major restructuring. | [ADR-0011](decisions/ADR-0011-hosting.md), [DEPLOYMENT.md](deployment/DEPLOYMENT.md), [GLOBAL_READINESS.md](security/GLOBAL_READINESS.md) §4 |
| D-02 | Technology stack | The same TypeScript stack as VEYRA Sales wherever practical, reusing its proven patterns and conventions, while VEYRA Marketing stays independently deployable with no dependency on VEYRA Sales code. | [ADR-0002](decisions/ADR-0002-technology-stack.md) |
| D-03 | Workspaces | No separate workspaces in v1. Brands support businesses with several brands under one organization. The data model stays extensible so workspace-level separation can be added later if genuinely required. | [ADR-0012](decisions/ADR-0012-brands-now-workspaces-later.md), [ADR-0003](decisions/ADR-0003-tenant-isolation.md), [DATABASE_SCHEMA.md](database/DATABASE_SCHEMA.md) |
| D-04 | First commercial launch scope | Launch after Phase 4: audience, forms, email campaigns and journeys, plus the hardening slice. | [PRODUCT_ROADMAP.md](product/PRODUCT_ROADMAP.md) |
| D-05 | Email provider | Amazon SES in the VEYRA AWS account, behind the email adapter. The product owner applies for SES production access when Phase 3 starts; until then sending mode stays `capture`. | [ADR-0010](decisions/ADR-0010-email-provider.md) |
| D-06 | Email and page editor | Build on our own block model, time-boxed to 4 weeks in Phase 3; fall back to licensing Unlayer or Beefree if exceeded. | [ADR-0009](decisions/ADR-0009-content-model-and-rendering.md) |
| D-07 | Error tracking | Sentry SaaS (free tier first) behind an adapter. | [ARCHITECTURE.md](architecture/ARCHITECTURE.md) §12 |
| D-08 | Packaging principle | Bill by marketable contacts (never unsubscribed or suppressed ones), sends included per tier, SMS/WhatsApp/AI/dedicated IPs as usage add-ons. Prices are set later. | [COMPETITOR_ANALYSIS.md](product/COMPETITOR_ANALYSIS.md) §3 |
| D-09 | VEYRA's own subscription billing | Phase 1 builds entitlements and usage metering only; payment collection comes later through a payment provider or VEYRA Hub. | [MODULE_CATALOG.md](architecture/MODULE_CATALOG.md) |
| D-10 | Domains | App `marketing.veyra.com`, API `api.marketing.veyra.com`, tracking on a separate registrable domain (proposed `veyra-mail.com`), hosted pages on `veyra.site`. The product owner registers the separate domains before Phase 3 (tracking) and Phase 5 (pages); final names can still change. | [INFORMATION_ARCHITECTURE.md](product/INFORMATION_ARCHITECTURE.md) §1 |
| D-11 | VEYRA Sales changes for integration | Raise the three Sales-side requests (outbound event relay, lead source/`external_refs` fields, inbound `lead.qualified` endpoint) when Phase 7 is planned; no Sales changes before then. | [VEYRA_INTEGRATION_CONTRACT.md](integration-contracts/VEYRA_INTEGRATION_CONTRACT.md) §3.3 |
