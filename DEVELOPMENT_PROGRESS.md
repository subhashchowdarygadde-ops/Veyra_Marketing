# VEYRA Marketing: Development Progress

Statuses: **Not Started** · **Planned** · **In Progress** · **Implemented** · **Testing** · **Verified** · **Blocked**
"Verified" means the listed tests were executed in CI and passed. "Implemented" without tests is never shown as Verified.

Last updated: 17 Dec 2026 (Phase 1 decisions accepted)

## How to update this tracker
- One row per feature (requirement ids from `docs/product/PRODUCT_REQUIREMENTS.md`).
- Update status, tests (written / executed / passed), docs and known limitations in the same PR that changes the feature.
- Planned, implemented and verified work must stay distinguishable; never delete a Blocked row, add the blocker.

## Phase 0: Discovery and blueprint — Implemented (awaiting product-owner review)

| Deliverable | Status | Location |
|---|---|---|
| Inspect VEYRA Sales | Implemented | docs/BLUEPRINT.md §Discovery |
| Inspect VEYRA Desk | **Blocked**: Desk source not available | docs/BLUEPRINT.md |
| Product vision and positioning | Implemented | docs/product/PRODUCT_VISION.md |
| Competitor analysis | Implemented | docs/product/COMPETITOR_ANALYSIS.md |
| Product requirements | Implemented | docs/product/PRODUCT_REQUIREMENTS.md |
| Information architecture | Implemented | docs/product/INFORMATION_ARCHITECTURE.md |
| Technical architecture + ADRs + module catalogue | Implemented (ADRs Proposed) | docs/architecture/, docs/decisions/ |
| Database architecture | Implemented | docs/database/DATABASE_SCHEMA.md |
| UX/UI design direction | Implemented | docs/design-system/DESIGN_SYSTEM.md |
| API and event contracts | Implemented | docs/api/, docs/integration-contracts/ |
| Security and global readiness | Implemented | docs/security/ |
| Hosting and cost estimates | Implemented (estimates to confirm in AWS calculator) | docs/deployment/DEPLOYMENT.md |
| Roadmap | Implemented | docs/product/PRODUCT_ROADMAP.md |
| Open decisions | Implemented; all 11 accepted 17 Dec 2026 | docs/OPEN_DECISIONS.md |
| Decisions recorded in ADRs (0002, 0003, 0011 accepted; 0012 added) | Implemented | docs/decisions/ |
| Progress framework | Implemented | this file |

## Phase 1: Platform foundation — Planned (unblocked)

| Feature | Req | Status | Modules | Tests (w/e/p) | Docs | Known limitations |
|---|---|---|---|---|---|---|
| Monorepo, CI, lint boundaries | — | Planned | root | — | DEVELOPER_GUIDE | — |
| Local dev stack (Compose) | — | Planned | infrastructure/docker | — | DEVELOPER_GUIDE | — |
| Migrations, RLS, partition tooling | — | Planned | database | — | DATABASE_SCHEMA | — |
| Sign-up, verification, login, sessions, CSRF | PLT-01, PLT-03 | Planned | identity | — | API, SECURITY | — |
| MFA (TOTP) | PLT-02 | Planned | identity | — | SECURITY | — |
| Organizations and settings | PLT-04 | Planned | organization | — | API | — |
| Brands (default brand on onboarding, management, brand access, isolation) | PLT-11, PLT-12, ADR-0012 | Planned | organization | — | DATABASE_SCHEMA | Brand permission scope reserved, not enforced |
| Cell/region configuration (`ap-south-1` default, region-literal lint) | ADR-0011 | Planned | platform, infrastructure | — | DEPLOYMENT | Single cell only |
| Members, invitations, roles, custom roles | PLT-05, PLT-06 | Planned | organization | — | SECURITY | — |
| Audit log | PLT-07 | Planned | audit | — | DATABASE_SCHEMA | — |
| Entitlements and usage meters | PLT-08 | Planned | platform | — | — | — |
| API keys | PLT-09 | Planned | platform | — | API | — |
| Org deletion | PLT-10 | Planned | organization, platform | — | — | — |
| Worker, jobs, cron, dead letters | — | Planned | apps/worker, platform | — | ARCHITECTURE | — |
| File storage (S3/MinIO) | — | Planned | platform | — | — | — |
| Outbox + relay | — | Planned | platform | — | EVENT_CATALOG | — |
| App shell, navigation, design system v1 | — | Planned | apps/web, packages/ui | — | DESIGN_SYSTEM | — |
| i18n framework | — | Planned | packages/i18n | — | GLOBAL_READINESS | — |
| Tenant isolation suite | — | Planned | all | — | SECURITY | — |

## Phase 2: Audience + basic forms — Planned
| Feature | Req | Status |
|---|---|---|
| Contacts, identifiers | AUD-01, AUD-02 | Planned |
| Custom fields | AUD-03 | Planned |
| Tags, lists | AUD-04, AUD-05 | Planned |
| CSV import | AUD-06 | Planned |
| Dedupe and merge | AUD-07 | Planned |
| Search and saved views | AUD-08 | Planned |
| Segments | AUD-09, AUD-10 | Planned |
| Consent ledger, topics, preference centre | AUD-11, AUD-12 | Planned |
| Suppression | AUD-13 | Planned |
| Timeline, tracking API | AUD-14, INT-02 | Planned |
| Export, DSR | AUD-15, AUD-16 | Planned |
| Forms | FRM-01 … FRM-06 | Planned |

## Phase 3: Email campaigns — Planned
| Feature | Req | Status |
|---|---|---|
| Content model, email editor, templates | EML-01, CNT-01 | Planned |
| Personalization | EML-02 | Planned |
| Domains and sender identities | EML-05 | Planned |
| Messaging pipeline, caps, quiet hours, reputation | MSG-01 … MSG-06 | Planned |
| SES + capture adapters, sending mode switch | MSG-02 | Planned |
| Tracking and unsubscribe | EML-03, EML-04 | Planned |
| Campaign lifecycle, readiness, approvals, scheduling | CMP-01 … CMP-08 | Planned |
| Campaign reporting, metric catalogue | ANL-01, ANL-02 | Planned |
| Outbound webhooks | INT-03 | Planned |
| Home v1 | HOME-01 … HOME-03 | Planned |

## Phase 4: Journeys — Planned
| Feature | Req | Status |
|---|---|---|
| Builder and validation | JRN-01 | Planned |
| Triggers, actions, flow nodes | JRN-02 … JRN-04 | Planned |
| Entry/exit/goal settings | JRN-05 | Planned |
| Versions | JRN-06 | Planned |
| Execution engine, retries, trace | JRN-07 | Planned |
| Monitoring, test mode | JRN-08, JRN-09 | Planned |

## Phases 5–8 — Not Started
Landing pages (LP-01), web tracking, Content Studio (CNT-01 P1), Social (SOC-01), AI (AI-01), A/B (CMP-09), attribution (ANL-05), Sales integration (INT-04), hardening. Rows are added when each phase is planned.
