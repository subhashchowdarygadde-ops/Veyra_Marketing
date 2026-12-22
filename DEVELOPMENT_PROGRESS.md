# VEYRA Marketing: Development Progress

Statuses: **Not Started** · **Planned** · **In Progress** · **Implemented** · **Testing** · **Verified** · **Blocked**
"Verified" means the listed tests were executed in CI and passed. "Implemented" without tests is never shown as Verified.

Last updated: 20 Dec 2026 (MVP launch hardening slice)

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

## Phase 1: Platform foundation — Verified (CI passed on PR #3: verify, e2e and containers jobs)

Rows marked **Verified** have tests that passed in CI (`.github/workflows/ci.yml`) on 17 Dec 2026.
Test counts: unit/integration 88 (API 76, worker 5, database 4, contracts 3) and end-to-end 4, all passing on 17 Dec 2026.

| Feature | Req | Status | Modules | Tests (written / executed / passed) | Docs | Known limitations |
|---|---|---|---|---|---|---|
| Monorepo, lint, module boundaries | — | Verified | root, scripts | boundary check + ESLint run clean | DEVELOPER_GUIDE | — |
| CI (lint, format, build, typecheck, tests, audit, E2E, container smoke test) | — | Verified | .github/workflows | — | DEVELOPER_GUIDE | — |
| Local dev stack (Compose: PostgreSQL 16, Mailpit) | — | Implemented | infrastructure/local | — | DEVELOPER_GUIDE | — |
| Container images (API, worker, migrate, web) | — | Verified | infrastructure/docker | smoke test passed locally and in CI | DEVELOPER_GUIDE | Not deployed (no AWS provisioning without approval) |
| Migrations, forced RLS, owner/app roles | — | Verified | database | 4 / 4 / 4 + RLS suite | DATABASE_SCHEMA | Partition tooling comes with the first partitioned table (Phase 2) |
| Sign-up, email verification, login, sessions, CSRF, lockout, password reset | PLT-01, PLT-03 | Verified | identity | 13 / 13 / 13 + E2E | API, identity README | Breached-password check is an interface only |
| MFA (TOTP + recovery codes) | PLT-02 | Verified | identity | in identity suite + RFC 6238 vectors | identity README | Org policy to require MFA is planned |
| Organizations and settings (global-first, no country defaults) | PLT-04 | Verified | organization | 15 / 15 / 15 (organization suite) + E2E | API | — |
| Brands: default brand on onboarding, management, brand access, isolation | PLT-11, PLT-12, ADR-0012 | Verified | organization, platform | brand isolation 10 / 10 / 10 + E2E | DATABASE_SCHEMA, ARCHITECTURE §13, §16 | Only files are brand-scoped objects so far; campaigns etc. follow their phases |
| Cell/region configuration (`ap-south-1`, region-literal lint, `data_region`) | ADR-0011 | Verified | platform, config | onboarding test checks `data_region` | DEPLOYMENT, EU_REGION_PLAN | Single cell only |
| Members, invitations, roles, custom roles (no escalation) | PLT-05, PLT-06 | Verified | organization | in organization suite + E2E | API, SECURITY | Teams and approvals planned |
| Audit log (append-only, filters, brand-scoped reads) | PLT-07 | Verified | platform (read), shared (write) | in platform, isolation suites | API | Sign-in events go to the app log, not the org audit log |
| Entitlements and usage meters | PLT-08 | Verified | platform | in platform suite | API | Billing not connected (D-09) |
| API keys (hashed, scoped, brand-limited, expiring) | PLT-09 | Verified | platform | in platform, isolation suites | API, platform README | — |
| Org deletion | PLT-10 | Planned | organization, platform | — | — | Not built in Phase 1 |
| Worker: system emails, hourly cleanup | — | Verified | apps/worker | 5 / 5 / 5 | worker README | Dead-letter view planned |
| File storage (S3 presigned / local) | — | Verified | platform | in platform, brand suites | API, platform README | No malware scan yet; pending uploads not cleaned up |
| Outbox (write side, catalogue-validated) | — | Verified | shared, contracts | contracts 3 / 3 / 3; onboarding checks events | EVENT_CATALOG | Relay to webhooks/VEYRA apps is Phase 3 |
| App shell, navigation, Planned pages, design tokens | — | Verified | apps/web | E2E 4 / 4 / 4 | DESIGN_SYSTEM, web README | Tokens in the app (no `packages/ui` yet); dark theme planned |
| i18n framework | — | Planned | — | — | GLOBAL_READINESS | UI strings are English; locale-aware dates, numbers, country and currency names already |
| Tenant isolation suite (every route, RLS catalogue, cross-tenant writes) | — | Verified | all | 9 / 9 / 9 | SECURITY, ARCHITECTURE §16 | — |

## Phase 2: Audience + basic forms — Verified (all four slices merged after CI passed; exit load test passed)

Slice 2a (PR #4) passed CI and was merged: its rows are **Verified**.

Slice 2b (PR #5) passed CI and was merged: its rows are **Verified**.

Slice 2c (PR #6) passed CI and was merged: its rows are **Verified**.

Slice 2d is delivered in three pull requests: tracking and timeline, then forms with double opt-in and the preference centre, then the 1M-contact load test. Part 1 (tracking and timeline, PR #7) passed CI and was merged: its rows are **Verified**.

Part 2 (forms, double opt-in, preference centre, PR #8) passed CI and was merged: its rows are **Verified**.

Part 3 (1M-contact load test) imported 1,000,000 contacts and refreshed four segments over them with every step passing; results and the fixes it led to are in [LOAD_TEST.md](docs/testing/LOAD_TEST.md). Tests: 189 unit/integration (API 173, worker 9, database 4, contracts 3; new: bulk import matches one-by-one import, exact email search) and end-to-end 9, all passing locally on 17 Dec 2026. It passed CI on PR #9 and was merged: its row is **Verified**. Afterwards, import files got their own 100 MB limit (other uploads stay at 25 MB), so a 1M-row CSV can be uploaded.

| Feature | Req | Status | Modules | Tests (written / executed / passed) | Docs | Known limitations |
|---|---|---|---|---|---|---|
| Contacts, identifiers (email, phone E.164, external id), upsert, optimistic locking, erasure | AUD-01, AUD-02 | Verified | audience | audience suite 11 / 11 / 11 + isolation + E2E | API, DATABASE_SCHEMA, audience README | Anonymous and VEYRA Sales identifiers come with 2d / Phase 7; one email and one phone per contact for now |
| Custom fields (8 types, options, archive) | AUD-03 | Verified | audience | in audience suite + unit rules + E2E | API | Validation rules beyond type (min/max, pattern) are planned |
| Tags, lists, bulk tag/list changes | AUD-04, AUD-05 | Verified | audience | in audience suite + brand isolation + E2E | API | Bulk changes over a whole segment are planned (filter contacts by segment and select a page today) |
| CSV import (upload, header detection, suggested mapping, modes, tags, list, attested consent, resumable batches, row errors and error report) | AUD-06 | Verified | audience, consent, worker | import suite 6 / 6 / 6 + worker + isolation + E2E | API, DATABASE_SCHEMA, SECURITY, audience README | UTF-8 CSV only (no Excel files); up to 1,000,000 rows and 100 MB per file (other uploads 25 MB); an imported opt-in never overrides an opt-out |
| Dedupe and merge (exact identifier dedupe; manual merge of up to 10 contacts; most restrictive consent wins; undo for 30 days) | AUD-07 | Verified | audience, consent | merge suite 3 / 3 / 3 + isolation + E2E | API, audience README | No automatic duplicate suggestions yet (search to find them); undo is refused once the surviving contact has changed |
| Search and saved views | AUD-08 | Verified | audience | in audience suite + E2E | API | Sorting is newest first only; totals capped at 10,000 |
| Segments: rules over fields, custom fields, tags, lists and consent; nested all/any groups (3 levels, 50 conditions); live estimate with a sample; versions; materialised membership with entered/exited events; refresh on save, on request and hourly for date rules; contacts and exports filtered by segment | AUD-09, AUD-10 | Verified | segmentation, consent, audience, worker | segments 10 / 10 / 10 + rule unit 5 / 5 / 5 + worker + isolation + E2E | API, DATABASE_SCHEMA, EVENT_CATALOG, segmentation README | Conditions on messages, form submissions and custom events come with 2d and Phase 3; refresh is periodic (hourly) rather than on every contact change until outbox delivery exists; estimates stop after 10 s |
| Segment web screens (list, rule builder with nested groups, estimate, members, refresh history) | — | Verified | apps/web | E2E 1 / 1 / 1 (with the real worker) | — | — |
| Consent ledger (append-only), topics | AUD-11, AUD-12 | Verified | consent | consent suite 8 / 8 / 8 + E2E | API, DATABASE_SCHEMA, SECURITY | Hosted preference centre comes with forms (2d) |
| Suppression (manual, legal, imported; expiry; survives erasure) | AUD-13 | Verified | consent | in consent suite + E2E | API | Bounces and complaints are added by providers in Phase 3 |
| Marketable-contacts gauge on Plan & usage | PLT-08 | Verified | consent, platform | in consent suite | ARCHITECTURE §17 | Limit is shown, not enforced, until sending exists (Phase 3) |
| Tracking API (`/track` single and batch, `/identify` with anonymous visitors), contact activity timeline (tracked events plus activity projected from other modules), event names, monthly partitions with 13-month retention | AUD-14, INT-02 | Verified | tracking, audience, worker | tracking 8 / 8 / 8 + rule unit 4 / 4 / 4 + worker + isolation + E2E | API, DATABASE_SCHEMA, ARCHITECTURE §20, tracking README | Server-side only (browser key P1); projected activity appears within a minute; after a merge undo, activity stays with the surviving contact; segment conditions on events come later |
| Export (CSV, filters, formula-safe, private to the requester, 7-day expiry), data subject access export (JSON), erasure | AUD-15, AUD-16 | Verified | audience, consent, worker | export suite 2 / 2 / 2 + brand isolation + E2E | API, SECURITY | Column choice is API-only in the web app (all columns); a request log for data subject requests is planned with the compliance centre |
| Forms: builder (10 field types, contact and custom field mapping, consent boxes per channel and topic), published versions, hosted page and embed script (listed sites only), spam screening, lists and tags, submissions with CSV export | FRM-01 … FRM-05 | Verified | forms, audience, consent, apps/web | forms 17 / 17 / 17 + rule unit 8 / 8 / 8 + brand and tenant isolation + E2E | API, DATABASE_SCHEMA, ARCHITECTURE §21, SECURITY, forms README | No CAPTCHA yet (honeypot and timing only); no file upload fields; no conditional fields; submissions are kept until the contact is erased or the organization is deleted (retention settings come with the compliance centre) |
| Double opt-in (always, never or by country; unknown country confirms), transactional confirmation email, verified email on confirmation | FRM-06, AUD-12 | Verified | forms, consent, worker | forms suite (2 double opt-in tests) + E2E | API, SECURITY | Confirmation emails are sent through the system email transport; no reminder email; the wording is fixed in English |
| Hosted preference centre (signed 30-day links, channel and topic choices, unsubscribe from everything), link from the contact page | AUD-12 | Verified | consent, apps/web | forms suite (2 preference tests) + E2E | API, SECURITY | Links are created by members for now; campaign emails will carry them from Phase 3 |
| Audience web screens (contacts, contact detail with consent, lists, tags, suppressions, contact fields, topics) | — | Verified | apps/web | E2E 1 / 1 / 1 | — | — |
| Import, export and merge web screens | — | Verified | apps/web | E2E 1 / 1 / 1 (with the real worker) | — | — |
| 1M-contact load test: import and segment refresh (Phase 2 exit) | — | Verified | audience, segmentation, consent | load test script, run at 1,000,000 contacts | LOAD_TEST | One organization at a time; pattern searches read the whole table (254 ms at 1M) |

## Phase 3: Email campaigns — In Progress
| Feature | Req | Status | Modules | Tests (written / executed / passed) | Docs | Known limitations |
|---|---|---|---|---|---|---|
| Content model, block email editor (click and drag, columns, saved sections), templates, brand kit basics, previews (desktop, mobile, plain text, as a contact) | EML-01, CNT-01 | Verified (PR #11, CI passed) | content, organization, platform, content-model, apps/web | content-model 8 / 8 / 8 + content 4 / 4 / 4 + isolation + E2E | API, DATABASE_SCHEMA, ARCHITECTURE §22, content README | No content versions until campaigns; no asset library (Phase 6) |
| Personalization (Liquid allow-list, issues by path) | EML-02 | Verified (PR #11, CI passed) |
| Sending domains (own DKIM key, return path, DMARC check, hourly re-checks) and sender addresses | EML-05 | Verified (PR #12, CI passed) | messaging, apps/web | messaging 13 / 13 / 13 + isolation + E2E | API, DATABASE_SCHEMA, ARCHITECTURE §23, messaging README | Provider status shown only when SES is the provider |
| Messaging pipeline part 1: messages, idempotency, suppression and sending-mode checks, capture and SES adapters, `SENDING_MODE` (live refused), test sends and test inbox | MSG-01, MSG-02 | Verified (PR #12, CI passed) | messaging, worker | messaging suite + worker 1 / 1 / 1 + E2E | SECURITY, ARCHITECTURE §23 | No delivery events, caps, quiet hours or reputation pause yet (part 2) | content-model, content | in content-model and content suites | SECURITY, API | Web-safe fonts only |

| Feature (rest of Phase 3) | Req | Status |
|---|---|---|
| Delivery events (SES through signed SNS webhooks, simulated in capture mode), status rules, bounces and complaints to suppression, frequency cap, quiet hours, automatic pause with operator resume; sending policy and message log screens | MSG-03 … MSG-06 | Testing |
| Campaign lifecycle (state machine), checklist, readiness, audience snapshot with exclusion reasons, launch with typed count, scheduling in the organization's time zone, pause / resume / cancel, duplicate, archive, test sends, approvals | CMP-01 … CMP-08 | Part 1 Verified (PR #14, CI passed). Part 2 (contact-local time, CMP-06) Verified (PR #15, CI passed). Link reachability (CMP-04 warning) Testing: link-checks 4 / 4 and campaigns E2E passed locally; CI pending |
| Unsubscribe link and RFC 8058 one-click headers | EML-03 | Verified (PR #14, CI passed) |
| Click tracking, open pixel, platform tracking domain (`TRACKING_PUBLIC_URL`), scanner clicks kept apart, `message.clicked` / `message.opened` on the timeline | EML-04 | Verified (PR #15, CI passed: campaigns suite, engagement unit tests 12 / 12 / 12, worker, isolation, E2E). Limitations: custom tracking CNAME per organization in Phase 5; plain-text links are not tracked |
| Hourly send limit for campaign emails (sending policy) | MSG-06 | Verified (PR #15, CI passed: campaigns suite and E2E) |
| Send tiers (daily limits that rise and fall with bounces and complaints, operator override), readiness warning and Home item, free-mail sending domains refused | MSG-06 | Verified (PR #19, CI passed: reputation 6 / 6, campaigns daily-limit test, home, E2E). Limitations: no ops console yet; phishing content checks and import ratio checks later |
| Campaign report (rollups, rates, by day, domain and link, CSV) and its metric catalogue | ANL-01, ANL-02 | Verified (PR #16, CI passed: campaigns report test, isolation, E2E). Limitations: no conversions until goals exist; cross-campaign analytics in Phase 7 |
| Outbound webhooks (endpoints, signature, fan-out from the outbox, retries for 72 h, auto switch-off, delivery log, replay, tests, secret rotation, protection against internal addresses) and Settings › Webhooks | INT-03 | Verified (PR #17, CI passed: webhooks 9 / 9, isolation, worker config, E2E). Limitations: no staff alert when an endpoint is switched off yet (notifications) |
| Home v1: needs-attention rules (sending pause and health, domains, campaigns failed, paused, waiting for review, changes asked, untested before sending, failed imports, failing webhooks), KPI strip for 7, 30 or 90 days with the period before, upcoming and in-review campaigns | HOME-01 … HOME-03 | Verified (PR #18, CI passed: home 5 / 5, tenant and brand isolation, E2E). Limitations: conversions and leads shown as not available until goals and the Sales connection; journeys and social posts arrive with their phases; items are computed on request, not stored |

## Phase 4: Journeys — Complete
| Feature | Req | Status | Modules | Tests (written / executed / passed) | Docs | Known limitations |
|---|---|---|---|---|---|---|
| Journey definition (triggers, entry rules, goal, exit condition, 11 step types, nested conditions) and validator (structure and references) | JRN-02 … JRN-05 | Verified (PR #22, CI passed: journeys 10 / 10, isolation) | journeys | journeys suite, isolation | API, ARCHITECTURE §32 | Date-based and custom-event triggers, notifications, webhooks and random split come in 4d or later |
| Drafts, immutable published versions with email content copied in, pause, resume, archive | JRN-06 | Verified (PR #22, CI passed) | journeys | journeys suite (version-change scenario), isolation | API, DATABASE_SCHEMA 0017 | Moving runs to a new version is 4c |
| Engine: event router, entry rules, step jobs, waits, event waits with timeouts, goals, consent and limit checks on emails, retries, failed runs, per-contact trace, cancel | JRN-07 | Verified (PR #22, CI passed) | journeys, worker | journeys suite (J4 at the API level, waits, failures, pause) | ARCHITECTURE §32, EVENT_CATALOG | Retry of a failed run, monitoring counts and alerts are 4c |
| Builder: journey list, canvas (rows by longest path, labelled paths, zoom, keyboard list), step panel, trigger and rules, issues on steps, publish, pause, resume, archive, contacts with their steps, versions | JRN-01 | Verified (PR #23, CI passed: E2E journeys spec) | apps/web | E2E `journeys.spec.ts` (build, publish, a contact through it via the worker) | ARCHITECTURE §33 | No drag and drop of steps; positions are computed |
| Monitoring: counts per step on the canvas, totals, failed-run alert on Home, Contacts tab filtered from Home | JRN-08 | Verified (PR #24, CI passed: journeys 13 / 13, E2E journeys spec) | journeys, home, apps/web | journeys suite (4c), E2E `journeys.spec.ts` | ARCHITECTURE §34, API | Computed on request; no read model yet |
| Retry of failed runs, moving contacts to the published version, diff on publish | JRN-06 | Verified (PR #24, CI passed) | journeys, apps/web | journeys suite (4c), migrations test (0018), E2E `journeys.spec.ts` | ARCHITECTURE §34, DATABASE_SCHEMA 0018, API | A contact moves only if its step exists in the new version with the same type |
| Test mode: the draft for one contact, no writes, optional emails to the tester | JRN-09 | Verified (PR #24, CI passed) | journeys, messaging (test send) | journeys suite (4c), E2E `journeys.spec.ts` | ARCHITECTURE §34, API | Waits are passed over; event waits follow the tester's choice |
| Custom-event and date triggers, wait for a tracked event, team notification step | JRN-02, JRN-03 | Verified (PR #25, CI passed: journeys 16 / 16, E2E journey-triggers spec) | journeys, tracking, organization, apps/web, worker | journeys suite (4d), migrations test (0019), E2E `journey-triggers.spec.ts` | ARCHITECTURE §35, EVENT_CATALOG, API, DATABASE_SCHEMA 0019 | Date triggers read the organization's contacts each run (no expression index yet); notifications are email only |
| Five playbooks (welcome, lead nurture, e-book, re-engagement, webinar), journey report, J4 end to end in the browser | J4 | Verified (PR #26, CI passed: journeys 18 / 18, E2E journey-playbook spec) | journeys, content, apps/web | journeys suite (4d), E2E `journey-playbook.spec.ts` | ARCHITECTURE §36, API | Report tables only (no charts); playbook templates are created before the journey and stay if it fails |

## MVP launch hardening slice — Complete (in-repo work; staging, pen test and legal items wait for approval)
| Feature | Req | Status | Modules | Tests (written / executed / passed) | Docs | Known limitations |
|---|---|---|---|---|---|---|
| Web security headers (CSP, HSTS in production), local ports and setup fixes | — | Verified (PR #27, CI passed: full E2E with the CSP) | apps/web, config | E2E suite | SECURITY, README, DEVELOPER_GUIDE | `script-src` keeps `'unsafe-inline'` (Next.js inline bootstrap) |
| Sign-in and tenant isolation review: wrong-code limit on two-step sign-in, new session token after the second factor, other reset links cancelled on reset, check on every SECURITY DEFINER function | — | Verified (PR #28, CI passed) | identity, database | identity 4 new, isolation 1 new; identity and isolation suites 26 / 26 / 26 locally | SECURITY_REVIEW_2026-12, DATABASE_SCHEMA 0020 | External penetration test still required (R-01) |
| Platform health metrics (`ops:health`) and alarm definitions (not deployed) | — | Verified (PR #28, CI passed; alarms themselves untested until staging) | worker, database | worker 2 new (15 / 15 / 15 locally); `cfn-lint` clean | ALARMS, RUNBOOKS | Alarms untested until staging exists (R-06) |
| Backup and restore drill script, first drills | — | Verified (PR #28; drills run locally, see BACKUP_RESTORE) | scripts | drill passed on the e2e and load-test databases (13.2 M rows, restore 76 s) | BACKUP_RESTORE | RDS drill waits for staging (R-08) |
| Runbooks and production readiness review | — | Done (documents) | docs | — | RUNBOOKS, PRODUCTION_READINESS | Readiness verdict: not ready; blocked items need approval, budget or legal input |

## Phase 5: Landing pages and web tracking — Complete
| Feature | Req | Status | Modules | Tests (written / executed / passed) | Docs | Known limitations |
|---|---|---|---|---|---|---|
| Landing pages: block editor with a Form block, address and search fields, publish to frozen versions, offline, archive, edit from a version, server-rendered public page with search and sharing tags and a working form | LP-01 | Verified (PR #29, CI passed) | content-model, content, apps/web | content-model page 6 / 6 / 6; API pages 8 / 8 / 8, isolation (new routes) passed; E2E `landing-pages.spec.ts` passed locally | ARCHITECTURE §37, API, DATABASE_SCHEMA 0021, content README | Pages on the platform address only (custom domains in 5c); no page analytics yet (5b); no page templates beyond the starter page |
| Landing page analytics without cookies: views, visitors, sources, submissions on the page, conversion | LP-01, ANL-03 | Verified (PR #29, CI passed) | content, forms, worker, apps/web | API pages (analytics) 9 / 9 / 9; E2E `landing-pages.spec.ts` (analytics tab) passed locally | ARCHITECTURE §37, API, DATABASE_SCHEMA 0022 | Day-level counts only; a visitor on two days counts twice by design |
| Website tracking snippet with consent mode (opt-in default, opt-out, GPC/DNT), tracking sites in Settings, page views and custom events on the timeline, visitors linked by VEYRA forms | LP-01, ANL-03 | Verified (PR #29, CI passed) | tracking, forms, apps/web | API tracking-sites 6 / 6 / 6, isolation (new routes) passed; E2E `website-tracking.spec.ts` passed locally | ARCHITECTURE §37, API, DATABASE_SCHEMA 0023, tracking README | Browser events do not start journeys yet; no consent banner is provided (the customer's own banner calls the snippet) |
| Custom domains for landing pages: add, verify by TXT record, choose per page, served on the domain by host; app screens refused on customer domains | LP-01 | Verified (PR #30, CI passed) | content, forms, apps/web | API page-domains 4 / 4 / 4, isolation (new routes) passed; E2E `page-domains.spec.ts` passed locally | ARCHITECTURE §37, API, DATABASE_SCHEMA 0024 | Certificates for customer domains need the pages hosting (not deployed); no periodic re-verification |
| Multi-step and conditional forms (hosted, landing pages, embed) | LP-01 | Verified (PR #30, CI passed) | forms, apps/web | unit form-rules 3 new (11 / 11 / 11); E2E `form-steps.spec.ts` passed locally | ARCHITECTURE §37, API | Conditions use one earlier choice field (no and/or rules) |

## Phase 6: Content Studio and Social — Complete
| Feature | Req | Status | Modules | Tests (written / executed / passed) | Docs | Known limitations |
|---|---|---|---|---|---|---|
| Asset library: folders, names, alt text, tags, image size, search, where used, delete guarded by usages, library picker in the editors | CNT-01 | Verified (PR #31, CI passed) | content, platform, campaigns, apps/web | API assets 4 / 4 / 4, unit image-size 2 / 2 / 2, isolation (new routes) passed; E2E `assets.spec.ts` passed in CI | ARCHITECTURE §38, API, DATABASE_SCHEMA 0025 | No image optimisation (resizing, re-encoding) yet; usages in journeys are found through their templates |
| Brand kit social links and a Social links block (emails and pages) | CNT-01 | Verified (PR #31, CI passed) | content-model, organization, apps/web | content-model 3 new (17 / 17 / 17); API content 1 new; E2E `brand-social.spec.ts` passed in CI | ARCHITECTURE §38 | No custom (uploaded) fonts: emails need fonts every mail app has; per-person signatures are not part of marketing emails |
| Social posts: one draft for LinkedIn, Facebook, Instagram and X, checked against each network's limits (X counts links as 23), review and four-eyes approval, request changes, calendar in the organization's time zone, archive | SOC-01 | Verified (PR #31, CI passed) | social (new), organization (permissions), apps/web | unit social-rules 3 / 3 / 3, API social 4 / 4 / 4, isolation (new routes), platform; E2E `social.spec.ts` passed in CI | social README, API, DATABASE_SCHEMA 0026, ARCHITECTURE §39 | Publishing needs connected accounts and each network's app review (decision pending): approved posts wait and nothing is shown as published |
| SMS and WhatsApp templates: personalization, SMS parts (GSM-7 and UCS-2), opt-out check, WhatsApp category and language, preview, test sends to the test inbox | SMS-01, WA-01 | Verified (PR #32, CI passed) | messaging, content-model, apps/web | unit texts 4 / 4 / 4, API texts 3 / 3 / 3, isolation (new routes); E2E `text-messages.spec.ts` passed in CI | messaging README, API, DATABASE_SCHEMA 0027, ARCHITECTURE §40 | No provider is connected (decision pending), so no text reaches a phone; no text campaigns or journey steps yet |
| AI writing assist: rewrite, shorten, subject lines, one SMS, social post; tones; suggestions filtered (length, no new variables or tags); usage in the audit log without the text; Claude adapter (structured output) behind `AI_PROVIDER` | AI-01 | Verified (PR #32, CI passed) | content, apps/web | unit assist 2 / 2 / 2, config 1 / 1 / 1, API assist 3 / 3 / 3 (stand-in model) passed in CI | content README, API, ARCHITECTURE §41, .env.example | Off by default: the provider and its cost need approval, so the Claude adapter has not been called against the real API; no assist in the email editor yet |

## Phase 7: Advanced marketing intelligence — Complete
| Feature | Req | Status | Modules | Tests (written / executed / passed) | Docs | Known limitations |
|---|---|---|---|---|---|---|
| Analytics: email performance by period (with the period before), by day, campaign and journey, brand filter; marketing health signs and score | ANL-03, ANL-04 | Verified (PR #33, CI passed) | analytics (new), apps/web | unit health 3 / 3 / 3, API analytics 3 / 3 / 3, isolation, onboarding E2E (Analytics page) passed locally | analytics README, API, ARCHITECTURE §42 | Email only (SMS and WhatsApp have no provider yet); no chart of the days yet (the API returns `by_day`); no CSV export yet |
| Conversions API (idempotent; contact by id, email or external id) and first / last touch attribution (clicks, 30 days); revenue by campaign and journey in Analytics | ANL-05, INT-04 (Marketing side) | Verified (PR #33, CI passed) | analytics, organization (permission), apps/web | unit attribution 2 / 2 / 2, API conversions 3 / 3 / 3, isolation, E2E `analytics.spec.ts` passed locally | API, DATABASE_SCHEMA 0028, ARCHITECTURE §43, integration contract S5 | VEYRA Sales does not send `deal.won` yet: its outbound relay is a Sales-side change (D-11), not made here. Clicks only (no view-through); one fixed 30-day window |
| A/B subject-line test: split, wait, winner by open or click rate, the rest get the winner; report section | CMP-09 | Verified (PR #33, CI passed) | campaigns, apps/web | unit ab-test 3 / 3 / 3, API campaigns A/B 3 / 3 / 3, campaigns suite 25 / 25 / 25, E2E `campaigns.spec.ts` passed locally | API, DATABASE_SCHEMA 0029, ARCHITECTURE §44 | Subject and preview text only (not content); no statistical significance test: the higher rate wins, ties keep A |

## Phase 8: Production hardening — Engineering complete; launch items wait on approvals (docs/operations/PRODUCTION_READINESS.md)
| Feature | Req | Status | Modules | Tests (written / executed / passed) | Docs | Known limitations |
|---|---|---|---|---|---|---|
| Key rotation: previous SESSION_SECRET and MFA_ENCRYPTION_KEY values keep old links and sealed secrets working; `ops:reseal-secrets` moves every sealed secret to the new keys | R-05 | Verified (PR #34, CI passed) | shared/crypto, identity, consent, messaging, platform, integrations, worker | API key-rotation 2 / 2 / 2, unit config 2 / 2 / 2 | RUNBOOKS K1, SECURITY_REVIEW_2026-12b F-8, .env.example, DATABASE_SCHEMA 0030 | Rotation is manual (runbook), not scheduled |
| Security review of Phases 5–7: conversions answer redacted by permission (F-6), subject B checked before launch (F-7) | R-01 (internal part) | Verified (PR #34, CI passed) | analytics, campaigns | API conversions 3 / 3 / 3, campaigns A/B 3 / 3 / 3 | SECURITY_REVIEW_2026-12b, API | The external penetration test (R-01) still needs a firm and budget |
| Runbooks for A/B tests and conversions; production readiness review updated | — | Verified (PR #34, CI passed) | docs | — | RUNBOOKS W4, W5, PRODUCTION_READINESS | Staging-dependent items (R-03, R-06, R-08, R-12) wait for AWS approval |

## Launch readiness — In Progress; external items wait on approvals and input (docs/launch/PRODUCTION_LAUNCH_READINESS.md)
| Feature | Req | Status | Modules | Tests (written / executed / passed) | Docs | Known limitations |
|---|---|---|---|---|---|---|
| Terms and Privacy acceptance at sign-up; DPA acceptance at organization creation, with versions | Launch C | Verified (PR #35, CI passed) | identity, organization, web | API identity 1 / 1 / 1, organization 1 / 1 / 1; e2e sign-up and onboarding | LEGAL_AND_PRIVACY_READINESS, API, DATABASE_SCHEMA 0031 | Documents are drafts for a lawyer; re-acceptance of new versions not built |
| Social publishing lifecycle (Scheduled → Publishing → Published / Failed) through provider adapters, provider IDs, responses and errors kept | Launch 2 | Verified (PR #35, CI passed) | social, worker, web | API social-publishing 6 / 6 / 6 | CHANNEL_INTEGRATIONS, API | No real network adapter ships; tests use test adapters |
| Channel status (email, social, SMS, WhatsApp) shown honestly; SMS/WhatsApp provider port | Launch 2 | Verified (PR #35, CI passed) | messaging, social, web | API social-publishing (channels) 1 / 1 / 1 | CHANNEL_INTEGRATIONS | SMS and WhatsApp sending not built (paid add-ons, need approval) |
| Error monitoring (Sentry) for API, worker and browser with scrubbing, environment and release tags | Launch E | Verified (PR #35, CI passed) | shared, worker, web | API error-reporting 5 / 5 / 5 | MONITORING_AND_INCIDENT_MANAGEMENT, .env.example | Not connected: needs a free Sentry account and DSN |
| Dependency advisories fixed (css-what, minimatch, glob overrides) | Launch D | Verified (PR #35, CI passed) | workspace | content-model 17 / 17 / 17 | SECURITY_ASSESSMENT_READINESS | Internal checks only; no external test |
| One real SES test email | Launch B | Blocked | — | — | EMAIL_DELIVERY_READINESS | AWS rejected the build environment's credentials; nothing sent |
| Organization closure: owner closes, 30-day grace to reopen, then every row and stored file deleted; closure record kept | Launch C3 | Verified (PR #36, CI passed) | organization, platform, messaging, social, worker, web | API organization-closure 2 / 2 / 2; e2e closure 1 / 1 / 1 | LEGAL_AND_PRIVACY_READINESS, API, DATABASE_SCHEMA 0032 | Backups keep data until they expire |
| Re-acceptance of new Terms, Privacy Policy and DPA versions; legal links in footer and sign-in pages | Launch C4 | Verified (PR #36, CI passed) | identity, organization, web | API identity 1 / 1 / 1, organization 1 / 1 / 1; e2e 1 / 1 / 1 | LEGAL_AND_PRIVACY_READINESS, API | — |
| SES production access request drafted (not submitted) | Launch B2 | Done (document) | docs | — | SES_PRODUCTION_ACCESS_REQUEST | Submitting needs approval |
