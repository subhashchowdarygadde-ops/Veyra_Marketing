# VEYRA Marketing: Development Progress

Statuses: **Not Started** · **Planned** · **In Progress** · **Implemented** · **Testing** · **Verified** · **Blocked**
"Verified" means the listed tests were executed in CI and passed. "Implemented" without tests is never shown as Verified.

Last updated: 17 Dec 2026 (Phase 1 platform foundation implemented)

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

## Phase 1: Platform foundation — Testing (all tests pass locally; first CI run pending on the Phase 1 PR)

Status **Testing** = implemented, tests written and passing locally. It becomes **Verified** only when the same tests pass in CI.
Test counts: unit/integration 88 (API 76, worker 5, database 4, contracts 3) and end-to-end 4, all passing on 17 Dec 2026.

| Feature | Req | Status | Modules | Tests (written / executed / passed) | Docs | Known limitations |
|---|---|---|---|---|---|---|
| Monorepo, lint, module boundaries | — | Testing | root, scripts | boundary check + ESLint run clean | DEVELOPER_GUIDE | — |
| CI (lint, format, build, typecheck, tests, audit, E2E, container smoke test) | — | Implemented (first run on the PR) | .github/workflows | — | DEVELOPER_GUIDE | — |
| Local dev stack (Compose: PostgreSQL 16, Mailpit) | — | Implemented | infrastructure/local | — | DEVELOPER_GUIDE | — |
| Container images (API, worker, migrate, web) | — | Testing | infrastructure/docker | smoke test passed locally | DEVELOPER_GUIDE | Not deployed (no AWS provisioning without approval) |
| Migrations, forced RLS, owner/app roles | — | Testing | database | 4 / 4 / 4 + RLS suite | DATABASE_SCHEMA | Partition tooling comes with the first partitioned table (Phase 2) |
| Sign-up, email verification, login, sessions, CSRF, lockout, password reset | PLT-01, PLT-03 | Testing | identity | 13 / 13 / 13 + E2E | API, identity README | Breached-password check is an interface only |
| MFA (TOTP + recovery codes) | PLT-02 | Testing | identity | in identity suite + RFC 6238 vectors | identity README | Org policy to require MFA is planned |
| Organizations and settings (global-first, no country defaults) | PLT-04 | Testing | organization | 15 / 15 / 15 (organization suite) + E2E | API | — |
| Brands: default brand on onboarding, management, brand access, isolation | PLT-11, PLT-12, ADR-0012 | Testing | organization, platform | brand isolation 10 / 10 / 10 + E2E | DATABASE_SCHEMA, ARCHITECTURE §13, §16 | Only files are brand-scoped objects so far; campaigns etc. follow their phases |
| Cell/region configuration (`ap-south-1`, region-literal lint, `data_region`) | ADR-0011 | Testing | platform, config | onboarding test checks `data_region` | DEPLOYMENT, EU_REGION_PLAN | Single cell only |
| Members, invitations, roles, custom roles (no escalation) | PLT-05, PLT-06 | Testing | organization | in organization suite + E2E | API, SECURITY | Teams and approvals planned |
| Audit log (append-only, filters, brand-scoped reads) | PLT-07 | Testing | platform (read), shared (write) | in platform, isolation suites | API | Sign-in events go to the app log, not the org audit log |
| Entitlements and usage meters | PLT-08 | Testing | platform | in platform suite | API | Billing not connected (D-09) |
| API keys (hashed, scoped, brand-limited, expiring) | PLT-09 | Testing | platform | in platform, isolation suites | API, platform README | — |
| Org deletion | PLT-10 | Planned | organization, platform | — | — | Not built in Phase 1 |
| Worker: system emails, hourly cleanup | — | Testing | apps/worker | 5 / 5 / 5 | worker README | Dead-letter view planned |
| File storage (S3 presigned / local) | — | Testing | platform | in platform, brand suites | API, platform README | No malware scan yet; pending uploads not cleaned up |
| Outbox (write side, catalogue-validated) | — | Testing | shared, contracts | contracts 3 / 3 / 3; onboarding checks events | EVENT_CATALOG | Relay to webhooks/VEYRA apps is Phase 3 |
| App shell, navigation, Planned pages, design tokens | — | Testing | apps/web | E2E 4 / 4 / 4 | DESIGN_SYSTEM, web README | Tokens in the app (no `packages/ui` yet); dark theme planned |
| i18n framework | — | Planned | — | — | GLOBAL_READINESS | UI strings are English; locale-aware dates, numbers, country and currency names already |
| Tenant isolation suite (every route, RLS catalogue, cross-tenant writes) | — | Testing | all | 9 / 9 / 9 | SECURITY, ARCHITECTURE §16 | — |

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
