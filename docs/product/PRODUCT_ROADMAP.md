# Development Roadmap

**Status (17 Dec 2026):** Phase 0 merged; D-01 (Mumbai), D-02 (Sales stack) and D-03 (Brands, no workspaces) accepted. **Phase 1 is ready to start.** All other decisions (D-04 to D-11) were accepted the same day: commercial launch after Phase 4, SES, own editor (4-week time-box), Sentry, billing by marketable contacts, metering before billing, separate tracking/pages domains, Sales changes requested at Phase 7.

Each phase ends with a working, tested, documented vertical slice and a handover (features, files, DB changes, API changes, tests and results, known issues, next milestone) [§43]. Estimates are calendar weeks for one engineer working with Claude Code; they are planning figures with ±30% uncertainty.

```mermaid
gantt
  dateFormat  YYYY-MM-DD
  axisFormat  %b
  section Launch path
  Phase 0 Blueprint           :done, p0, 2026-12-17, 3d
  Phase 1 Foundation          :p1, after p0, 25d
  Phase 2 Audience + basic forms :p2, after p1, 38d
  Phase 3 Email campaigns     :p3, after p2, 38d
  Phase 4 Journeys            :p4, after p3, 38d
  Hardening slice + MVP launch :p8a, after p4, 14d
  section After launch
  Phase 5 Landing pages + web tracking :p5, after p8a, 28d
  Phase 6 Content Studio + Social :p6, after p5, 32d
  Phase 7 Intelligence + Sales integration :p7, after p6, 45d
  Phase 8 Final hardening gate :p8, after p7, 21d
```

## Phase 1 — Platform foundation (3–4 weeks)
Monorepo, CI, lint boundaries; Docker Compose dev stack; database foundation (migrations, RLS helpers, partition tooling); identity (sign-up, verification, login, MFA, sessions, CSRF); organizations, members, invitations, roles + custom roles; audit log; worker app with Graphile Worker, cron, dead-letter view; files (S3/MinIO, presigned); outbox + relay skeleton; API conventions (errors, pagination, idempotency, OpenAPI generation); entitlements + usage meters; **brands** (default brand created during onboarding, brand management, brand access on memberships, brand-scope helper and composite-FK pattern, brand isolation tests; brand switcher hidden for single-brand orgs); **cell/region configuration** (`CELL_ID`, `data_region`, region-literal lint) with `ap-south-1` defaults; app shell, navigation with Planned badges, design-system v1 in Storybook; i18n framework; observability baseline.
**Exit:** a user signs up, creates an org (with its default brand, pinned to `ap-south-1`), invites a colleague with a role, sees an audited, tenant-isolated empty app; isolation test suite runs over the route table; CI proves no hard-coded regions and no imports from VEYRA Sales code.

## Phase 2 — Audience foundation + basic forms (5–6 weeks)
Contacts + identifiers, custom fields, tags, lists, CSV import (async, mapping, validation, attestation), dedupe + merge (exact), search + saved views, segments (builder, compiler, estimate, materialisation, entered/exited), consent ledger + topics + preference centre + suppression, tracking API (`/track`, `/identify`), contact timeline, export + DSR, **forms** (builder, hosted + embed, consent, double opt-in, spam protection, submissions).
**Exit:** J3 and J5 pass end-to-end with 1M-contact load test for import and segment refresh.

Delivered as four pull requests, each merged when CI passes:

| Slice | Scope | Status |
|---|---|---|
| 2a | Contacts and identifiers, custom fields, tags, lists, search and saved views, consent ledger, subscription topics, suppressions, erasure; web screens | Implemented (PR #4, merged) |
| 2b | CSV import (async, mapping, validation, consent attestation), exact dedupe and merge with undo, exports, data subject requests | Implemented (PR #5, merged) |
| 2c | Segments: builder, compiler, live estimate, materialised membership, entered/exited events | Implemented (PR #6, merged) |
| 2d | Tracking API (`/track`, `/identify`), contact timeline, forms (builder, hosted and embed, consent, double opt-in, spam protection), preference centre; 1M-contact load test | Implemented (PRs #7, #8, #9, merged); 1M-contact load test passed ([results](../testing/LOAD_TEST.md)) |

## Phase 3 — Email campaigns (5–6 weeks)
Content model + block email editor + templates + saved blocks (brand-scoped, using the brand kit basics: logo, colours, footer); Liquid personalization; sending domains + sender identities; messaging pipeline + eligibility + frequency caps + quiet hours; SES adapter + capture adapter + `SENDING_MODE` switch; tracking domain, click/open tracking, RFC 8058 unsubscribe; provider webhooks → events → suppression; campaigns (checklist, readiness, approvals, schedule incl. contact-local time, pause/cancel); campaign report + rollups; outbound webhooks; Home v1 (attention, KPIs, upcoming); reputation protection.
**Exit:** J1 and J2 pass against the capture provider; one internal test send through SES to an allow-listed address **only after your explicit approval**.

Delivered as four pull requests, each merged when CI passes:

| Slice | Scope | Status |
|---|---|---|
| 3a | Content model, block email editor, templates, saved sections, brand kit basics, Liquid personalisation, previews | Implemented (PR #11, merged) |
| 3b | Part 1: sending domains and sender identities, messaging pipeline, SES adapter (no credentials) and capture adapter, `SENDING_MODE`, test sends and test inbox. Part 2: provider webhooks, bounces and complaints to suppression, frequency caps, quiet hours, reputation pause | Part 1 implemented (PR #12, merged); part 2 in progress |
| 3c | Campaigns: checklist, readiness, approvals, scheduling (incl. contact-local time), pause and cancel; tracking domain, opens, clicks, RFC 8058 unsubscribe | Part 1 built (PR #14, merged). Part 2 built: click tracking through the platform tracking domain (`TRACKING_PUBLIC_URL`), optional open pixel, contact-local time, hourly send limit. Link reachability warnings and `messages` partitions moved to 3d; custom tracking CNAMEs to Phase 5 |
| 3d | Campaign report and rollups (with `messages` partitions), link reachability warnings, outbound webhooks, Home v1, reputation protection | Part 1 (campaign report, rollups, metric catalogue, CSV) built (PR #16, merged). Part 2 (outbound webhooks) built (PR #17, merged). Part 3 (Home v1) built (PR #18, merged). Part 4 (reputation protection: send tiers, free-mail domains) built (PR #19, merged). Part 5 (link reachability warnings) built. `messages` partitions moved to Phase 8 (see ARCHITECTURE §31) |

## Phase 4 — Journeys (5–6 weeks)
Canvas builder, definition validator, versions, triggers index, run engine, waits/event waits, conditions, actions, goals/exits/re-entry, retries + dead-letter, trace, monitoring + Home integration, test mode, 5 playbooks (welcome, lead nurture, e-book follow-up, re-engagement, webinar).
**Exit:** J4 passes (the brief's e-book journey) including version-change and failure scenarios.

Delivered as four pull requests, each merged when CI passes:

| Slice | Scope | Status |
|---|---|---|
| 4a | Journey engine and API: definition model and validator, drafts, publishing immutable versions, triggers from domain events (contact created, form submitted, list joined, tag added, segment entered or exited, message clicked, lifecycle stage changed), entry rules, runs and an append-only step log, waits (duration, until a time of day), wait for an event with a timeout, if/else and multi-split conditions, actions (send email, tags, lists, field, lifecycle stage), goal and exit, retries and failed runs | Implemented (PR #22) |
| 4b | Canvas builder: nodes and edges, zoom and pan, validation on nodes, keyboard-accessible node list, publish with a diff, versions | Implemented (PR #23; the diff on publish came in 4c) |
| 4c | Per-contact trace, monitoring per node, pause and resume, version migration at compatible nodes, failure alerts on Home, test mode | Implemented (PR #24) |
| 4d | Five playbooks, date-based and custom-event triggers, internal notifications, journey report; J4 end to end | Implemented (PRs #25 and #26) |

## MVP launch hardening slice (2 weeks)
Status: the parts that need no AWS account, budget or legal input are done (security headers, sign-in and isolation review with fixes, health metrics, alarm definitions, backup and restore drill, runbooks, readiness review). The rest is listed in [PRODUCTION_READINESS.md](../operations/PRODUCTION_READINESS.md).

Staging on AWS Mumbai `ap-south-1` (after cost approval), backups + restore drill, alarms, runbooks for sending incidents, pen-test of auth and tenant isolation, legal pages (ToS, AUP, DPA — legal input required), production readiness review.

## Phase 5 — Landing pages and web tracking (4 weeks)
Page builder on the shared content model, templates, SEO, versions/publishing, VEYRA subdomain, custom domains + managed TLS, browser tracking snippet with consent mode, page analytics, multi-step/conditional forms.

## Phase 6 — Content Studio and Social (4–5 weeks)
Asset library, folders, image optimisation, usage references, full brand kits (fonts, social branding, signatures, per-brand templates); social accounts (official OAuth), calendar, drafts, approvals, per-network validation; publishing on LinkedIn and Facebook/Instagram first (after app review), others by demand; AI assist v1 (subject lines, rewrite, translate) behind flags and metering; SMS adapter (one provider) and WhatsApp via an authorised BSP.

## Phase 7 — Marketing intelligence (6+ weeks)
A/B tests, attribution reports (first/last/linear), conversions, revenue with VEYRA Sales connector (lead hand-off, conversion events), marketing health score with explained inputs, AI assistant over org data (read-only answers, then drafts with confirmation), campaign brief → plan, lead scoring, accounts.

## Phase 8 — Production hardening gate (3–4 weeks, plus continuous work)
Load tests at launch scale targets, monthly partitions for `messages` and `message_events` if the load tests call for them (with global idempotency and provider-id lookup tables), chaos/resilience tests, DR drill, full runbooks, security review + external pen test, accessibility audit, documentation completeness, final regression.

## Dependencies

| Depends on | Needed by |
|---|---|
| Tenant/RLS + auth (P1) | everything |
| Jobs + outbox (P1) | imports, segments, sending, journeys |
| Consent + suppression (P2) | any sending (P3, P4, P6) |
| Segments + events (P2) | campaigns audiences, journey triggers |
| Messaging pipeline (P3) | journeys' send actions (P4), SMS/WhatsApp (P6) |
| Content model (P3) | landing pages (P5), social (P6) |
| Attribution touchpoints stored (P3) | attribution reports (P7) |
| VEYRA Sales outbound events + lead endpoint (Sales repo) | Sales integration (P7) |

## Deferred by decision (revisit only on real demand)

| Item | Trigger to revisit |
|---|---|
| Workspaces (D-03) | Customers need separate users/permissions or separate audiences per brand that brands + a separate organization cannot cover |
| EU (or other) hosting cell (D-01) | First customer contract requiring data residency, or measurable latency issues outside Asia |

## Risks

| Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|
| Deliverability/abuse damages shared reputation | Medium | High | ADR-0010 protections, staged limits, ops review, dedicated IPs for larger senders |
| SES production access or sending quota delayed | Medium | Medium | Apply early in Phase 3 with a clear use case; capture provider keeps dev unblocked |
| Email/page editor scope balloons | High | Medium | Fixed block set for v1; time-box; fallback to licensed editor (D-06) |
| Journey engine correctness (duplicates, stuck runs) | Medium | High | Idempotent steps, job keys, property tests, failure injection |
| Event volume outgrows Postgres sooner than expected | Low–Medium | Medium | Partitioning + rollups; documented thresholds; ClickHouse path |
| Social API approvals and costs | High | Low–Medium | Calendar-first; network-by-network; honest capability matrix |
| Compliance misunderstanding by customers | Medium | High | Clear UI copy, policy presets, AUP; no "compliant" claims |
| Single engineer bandwidth | High | High | Strict phase scope; MVP after Phase 4 |

## Definition of done (every feature) [§47]
User journey implemented end to end; UI and backend working with real data; authorization and tenant isolation enforced and tested; validation and error handling; audit events where relevant; tests written, executed and passing in CI; docs updated (module README, API, events, progress tracker, changelog); no known critical defects. Mock data is never presented as real functionality; unavailable features are labelled Planned.
