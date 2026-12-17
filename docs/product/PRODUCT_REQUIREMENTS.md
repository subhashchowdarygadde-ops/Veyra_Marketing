# VEYRA Marketing: Product Requirements Document

Version 0.1 (Phase 0 draft), 17 Dec 2026. Priorities: **P0** = needed for first commercial launch (Phases 1–4), **P1** = next releases (Phases 5–6), **P2** = later (Phase 7+). Requirement ids (`AUD-03`) are referenced by tests and by [DEVELOPMENT_PROGRESS.md](../../DEVELOPMENT_PROGRESS.md).

---

## 1. Scope by module

| Module | P0 (launch) | P1 | P2 / later | Out of scope |
|---|---|---|---|---|
| Platform | Sign-up, login, MFA (TOTP), sessions, orgs, invitations, roles + custom roles, audit log, org locale/time zone, usage limits, API keys | SSO via VEYRA Hub | SCIM | Hub itself |
| Audience | Contacts, identifiers, custom fields, tags, lists, CSV import/export, dedupe + merge, search, segments, consent ledger, preference centre, suppression, timeline, DSR (access/delete) | Accounts (companies), lifecycle-stage rules, lead scoring | Anonymous visitor stitching at scale, lookalikes | Deal management (VEYRA Sales) |
| Forms | Hosted + embeddable forms, consent fields, hidden/UTM fields, double opt-in, spam protection, submissions | Multi-step forms, conditional fields | Progressive profiling | — |
| Email campaigns | Block editor, templates, saved blocks, personalization, test sends, sender identities, domain auth, schedule (org TZ or contact TZ), send readiness check, approvals, cancel, suppression, reporting | A/B tests (subject/content), send-time windows | Send-time optimisation | Transactional email API |
| Messaging | Message pipeline, frequency caps, quiet hours, SES adapter, test capture adapter, bounce/complaint processing | SMS adapter (1 provider), WhatsApp via an authorised BSP | Push, in-app, web push | — |
| Journeys | Builder, triggers, waits, conditions, actions, goals, exits, re-entry, versions, trace, monitoring, pause/resume | Webhook trigger/action, A/B split node | AI journey drafts | — |
| Content Studio | Templates, saved blocks, image upload in editor | Asset library, folders, brand kit, image optimisation, usage references | DAM integrations | — |
| Landing pages | — | Builder, templates, SEO, publish/versions, VEYRA subdomain | Custom domains with managed TLS, sitemap | Full website CMS |
| Social | — | Calendar, drafts, approvals, account connections, publishing on 2–3 networks | Engagement analytics, more networks | Social listening, unofficial APIs |
| Analytics | Campaign, audience, journey, form reports; metric definitions; date range + compare; CSV export | Saved reports, landing page/web analytics | Attribution models, scheduled reports, revenue | BI builder |
| Integrations | REST API v1, OpenAPI, track/identify API, outbound webhooks, Zapier-style generic webhooks | VEYRA Sales connector (lead hand-off, conversions) | Shopify/Stripe connectors, ad audiences | — |
| AI | — | Subject lines, copy rewrite, tone, translate (behind feature flag, metered) | Assistant over org data, brief-to-plan | Autonomous sending |
| Home | Needs-attention, KPIs with definitions, upcoming, quick actions | Health score v1 | Revenue widgets | — |

## 2. Core user journeys

Each journey is an end-to-end test (see [TESTING.md](../testing/TESTING.md)).

**J1 First value (founder).** Sign up → create organization (country, language, time zone, currency) → verify email → add sender domain (DNS records shown; verification polled) → import CSV with consent attestation → create a form and embed it → send a first campaign to a list → see clicks.

**J2 Campaign.** Create campaign → objective → audience (lists/segments, exclusions) → sender → subject + preheader → content (template or blank) → personalization with fallbacks → tracking (UTM, goal) → test send → readiness check → approval (if enabled) → schedule → dispatch → provider events → report.

**J3 Audience.** Import CSV → map columns to fields → validate (row-level errors downloadable) → dedupe (email/phone/external id) → tag → create segment with nested conditions → live estimate → use segment in a campaign and as a journey trigger.

**J4 Journey (e-book example from the brief).** Form submitted (trigger, form = "E-book") → upsert contact → add tag → send email → wait 2 days → branch on "clicked email in this journey" → send A or B → wait 3 days → goal "lifecycle stage = customer" exits → else continue. Publish → submit form → verify each step in the contact's journey trace.

**J5 Consent.** Contact submits form with marketing consent unchecked → contact created, *not* marketable → campaign excludes them, readiness check shows the count → contact later opts in via preference centre → included next send. Unsubscribe link → suppressed within seconds, honoured by journeys.

**J6 Lead hand-off (P1/P2).** Contact reaches lead score threshold or submits "Talk to sales" → `lead.qualified` event → VEYRA Sales creates lead → Sales sends `deal.won` → Marketing records conversion and revenue touchpoint.

**J7 Tenant security.** Two orgs; every API resource, file URL, export and webhook is unreachable across orgs.

## 3. Functional requirements

### 3.1 Platform (PLT)
- PLT-01 Email + password sign-up with email verification; Argon2id; breached-password check; rate limits and lockout. (P0)
- PLT-02 TOTP MFA, recovery codes; org policy to require MFA. (P0)
- PLT-03 Sessions: HTTP-only, Secure, SameSite=Lax cookies, CSRF tokens, idle (30 min, configurable) and absolute (12 h) timeouts, list and revoke sessions. (P0)
- PLT-04 Organization create with country, default language, time zone (IANA), currency (ISO 4217), postal address (required for commercial email footers). (P0)
- PLT-05 Invitations, member list, role assignment, owner protection (≥ 1 owner). (P0)
- PLT-11 Every new organization gets a default brand during onboarding; organizations create, rename and archive further brands (the default brand cannot be archived); brand settings hold name, footer address and legal text. (P0)
- PLT-12 Brand isolation: brand-scoped objects (campaigns, journeys, templates, assets, forms, pages, senders, domains, topics) belong to one brand and cannot reference another brand's objects; members and API keys can be limited to specific brands and see nothing of the others. (P0)
- PLT-06 Default roles: Owner, Admin, Marketing Manager, Campaign Manager, Content Editor, Analyst, Viewer; custom roles from the permission catalogue. (P0)
- PLT-07 Audit log of security- and send-relevant actions; filter and export. (P0)
- PLT-08 Entitlements and usage meters (contacts, sends, AI credits); soft and hard limits with clear UI. (P0)
- PLT-09 API keys: scoped, hashed, shown once, revocable, last-used time. (P0)
- PLT-10 Org deletion with 30-day grace and full data purge. (P0)

### 3.2 Audience (AUD)
- AUD-01 Contact CRUD with the standard profile (name, email, phone E.164, company, job title, country, region, language, time zone, source, acquisition date, lifecycle stage, audience type). (P0)
- AUD-02 Multiple identifiers per contact (email, phone, external_id, anonymous_id) with uniqueness per org and type. (P0)
- AUD-03 Custom fields: text, number, boolean, date, datetime, single select, multi select, URL; validation rules; "usable in segments" flag; max 200 per org. (P0)
- AUD-04 Tags; bulk tag/untag over a selection or a segment (async). (P0)
- AUD-05 Lists (static) with membership add/remove, manual and by import. (P0)
- AUD-06 CSV import ≤ 1M rows/file: column mapping, preview, validation report, dedupe strategy (update/skip), consent attestation and consent source, async with progress. (P0)
- AUD-07 Duplicate detection (same email/phone; fuzzy name+company suggestions) and merge with field-level survivorship; merge is audited and reversible for 30 days. (P0 exact, P1 fuzzy)
- AUD-08 Search (name, email, phone prefix) and filters; server-side pagination, sort; saved views. (P0)
- AUD-09 Segments: nested AND/OR groups over attributes, tags, list membership, consent status, message events (sent/clicked/bounced within window, in campaign X), form submissions, custom events (count, property filters, time windows), dates (relative and absolute). Live count estimate and sample. (P0)
- AUD-10 Segment membership is materialised and refreshed (event-driven for simple rules, scheduled for time-based ones); entered/exited events recorded. (P0)
- AUD-11 Consent ledger per channel (email, sms, whatsapp, push) and purpose (marketing, newsletter topics, product updates) with basis, source, timestamp, evidence (form id, IP, text shown). (P0)
- AUD-12 Subscription topics and a hosted, localised preference centre. (P0)
- AUD-13 Suppression list (org-level, per channel): hard bounces, complaints, unsubscribes, manual, imported; global suppression honoured by every send path. (P0)
- AUD-14 Unified timeline per contact from all modules, filterable by type. (P0)
- AUD-15 Export (CSV) of contacts/segments as async job with signed, expiring download link; export audited. (P0)
- AUD-16 Data subject requests: access export (JSON) and erasure (hard delete + tombstone hash for suppression). (P0)
- AUD-17 Accounts (companies) linked to contacts. (P1)
- AUD-18 Lead scoring rules (attribute + behaviour points, decay). (P1)

### 3.3 Forms (FRM)
- FRM-01 Builder with text, email, phone, select, checkbox, radio, consent, hidden, custom-field-bound fields; required + validation. (P0)
- FRM-02 Hosted form URL and embed snippet (JS, iframe-free); secure public submit endpoint per form with origin allow-list. (P0)
- FRM-03 Spam protection: honeypot, time-to-submit, rate limit per IP, optional privacy-friendly CAPTCHA provider (adapter). (P0)
- FRM-04 Submission → contact upsert by email/phone, consent records with the consent text version, list/tag actions, `form.submitted` event. (P0)
- FRM-05 Double opt-in per form or org policy (configurable per country). (P0)
- FRM-06 Success message or redirect; submissions list and export; conversion rate. (P0)

### 3.4 Email and campaigns (CMP / EML)
- CMP-01 Campaign entity with objective, channel, status machine `draft → in_review → scheduled → sending → completed`, plus `paused`, `cancelled`, `failed`; transitions only through domain rules. (P0)
- CMP-02 Checklist editor: audience (include lists/segments, exclude lists/segments), sender, subject/preheader, content, tracking (UTM, goal), schedule. (P0)
- CMP-03 Audience snapshot at send time; recipients = eligible after consent, suppression, frequency cap, dedupe across included sources. (P0)
- CMP-04 Send readiness check (blocking: domain not authenticated, missing unsubscribe, missing postal address, empty audience, broken personalization; warning: large audience vs previous sends, low consent coverage, links not reachable, no test send). (P0)
- CMP-05 Launch confirmation shows recipients, exclusions and send time; above a threshold (default 10k) the user types the recipient count. (P0)
- CMP-06 Schedule in org time zone or "at local time per contact"; cancel while scheduled; pause/resume while sending. (P0)
- CMP-07 Duplicate, archive, templates, test sends to ≤ 10 addresses (test sends bypass audience but never suppression for non-members). (P0)
- CMP-08 Approvals: optional org policy; reviewers with permission approve/reject with comments. (P0)
- CMP-09 A/B testing: subject or content, split %, winner metric (clicks or conversions), auto-send winner. (P1)
- EML-01 Block editor (sections, columns, text, image, button, divider, spacer, social, HTML block for advanced users, footer); responsive and mobile preview; dark-mode preview. (P0)
- EML-02 Personalization tokens with fallbacks (`{{ contact.first_name | default: "there" }}`), validated at save; preview as a specific contact. (P0)
- EML-03 Unsubscribe link + RFC 8058 List-Unsubscribe and List-Unsubscribe-Post headers on every marketing email. (P0)
- EML-04 Click tracking via org tracking domain (default VEYRA subdomain; custom CNAME P1); open pixel optional per org. (P0)
- EML-05 Sender identities and domain authentication: DKIM (provider-generated), SPF include or custom MAIL FROM, DMARC presence check; status polled and shown. (P0)

### 3.5 Messaging (MSG)
- MSG-01 One pipeline for all channels: intent → eligibility → render → rate-limit → provider → normalised events. (P0)
- MSG-02 Provider adapter interface per channel; normalised provider responses and events. (P0)
- MSG-03 Delivery states: queued, accepted, delivered, deferred, soft-bounced, hard-bounced, complained, rejected, failed. "Delivered" only from provider delivery events. (P0)
- MSG-04 Bounce/complaint webhooks → suppression within 1 minute. (P0)
- MSG-05 Org frequency cap (e.g. max 3 marketing messages / 7 days / channel) and quiet hours in contact time zone; transactional category bypasses caps but not hard suppression. (P0)
- MSG-06 Tenant send limits and automatic pause when bounce > 5% or complaints > 0.3% over a rolling window; ops review to resume. (P0)
- MSG-07 SMS and WhatsApp adapters with sender registration data and country rules from configuration, not code. (P1)

### 3.6 Journeys (JRN)
- JRN-01 Canvas builder: nodes and edges, zoom/pan, validation messages on nodes, keyboard accessible node list. (P0)
- JRN-02 Triggers: contact created, form submitted, tag added, list joined, segment entered/exited, message clicked, custom event, date-based (field anniversary / relative date), lifecycle stage changed; webhook received (P1); purchase completed (via custom event or Sales). (P0)
- JRN-03 Actions: send email, add/remove tag, update field, add/remove list, set lifecycle stage, internal notification, send webhook (P1), send SMS/WhatsApp (P1), hand off to Sales (P2). (P0)
- JRN-04 Flow: wait (duration), wait until (time of day/day of week), wait for event (with timeout), if/else, multi-split, random split (P1), goal, exit. (P0)
- JRN-05 Settings: entry rules (once, once per N days, every time), exit conditions, goal, frequency cap respect, active window. (P0)
- JRN-06 Versions: draft vs published; publishing creates an immutable version; existing runs stay on their version unless the user chooses to migrate at compatible nodes. (P0)
- JRN-07 Execution: idempotent steps, retries with backoff, dead-letter after N attempts, visible per-contact trace with reasons ("skipped: suppressed"). (P0)
- JRN-08 Monitoring: entered, active, completed, goal reached, exited, failed counts per node; pause/resume; alert on failure rate. (P0)
- JRN-09 Test mode: run a draft for a chosen contact with waits shortened, sending only to test addresses. (P0)

### 3.7 Content Studio (CNT), Landing pages (LP), Social (SOC), AI (AI)
- CNT-01 Templates and saved blocks with usage references (P0); asset library with folders, tags, search, type/size validation, image optimisation, deletion guarded by references (P1); brand kits (logo, colours, fonts, footer, default sender) (P1).
- LP-01 Builder sharing the block model; sections/rows/columns; forms embedded; SEO (title, description, OG image, canonical, noindex); draft/published versions; VEYRA subdomain publishing; custom domains with managed TLS (P1/P2).
- SOC-01 Calendar, drafts, approvals, per-network validation of format/length/media (P1). Publishing only through official APIs after app review; status = "Published" only after the network confirms; failures with reason and retry (P1).
- AI-01 Assist features behind feature flags, metered per org with monthly caps, provider adapter, prompts and outputs logged without contact PII; nothing is sent or published without a human action (P1).

### 3.8 Analytics (ANL) and Home (HOME)
- ANL-01 Every metric has an entry in the metric catalogue (name, formula, source events, caveats) shown as a tooltip. (P0)
- ANL-02 Campaign report: recipients, accepted, delivered, bounces (hard/soft), complaints, unsubscribes, opens (estimated), unique clicks, click rate (on delivered), conversions, by link and by domain. (P0)
- ANL-03 Audience growth, sources, subscriber churn, engagement tiers. Journey funnel by node. Form conversion. (P0)
- ANL-04 Date range with org time zone, comparison period, channel/campaign filters, CSV export. (P0)
- ANL-05 Attribution touchpoints stored for every click and form submission with UTM; first/last-touch reports (P2); revenue only from real conversion events (P2).
- HOME-01 Needs-attention items generated by rules over real data, each with a next action link. (P0)
- HOME-02 KPI strip (audience, new contacts, marketable contacts, sends, delivery rate, click rate, conversions, leads) for a selectable period. (P0)
- HOME-03 Upcoming: scheduled campaigns, pending approvals, social posts; journey status list. (P0)

### 3.9 Integrations (INT)
- INT-01 REST API v1 for contacts, lists, tags, segments (read), events (track), campaigns (read + create draft), journeys (read), forms (submissions). (P0)
- INT-02 Track/identify endpoints for server and browser (publishable key, origin-locked). (P0 server, P1 browser)
- INT-03 Outbound webhooks with HMAC signature, retries 72 h, delivery log, replay. (P0)
- INT-04 VEYRA Sales connector per [VEYRA_INTEGRATION_CONTRACT.md](../integration-contracts/VEYRA_INTEGRATION_CONTRACT.md). (P2; contract P0)

## 4. Non-functional requirements

| Id | Area | Requirement |
|---|---|---|
| NFR-01 | Availability | 99.9% monthly for app and API (target at launch); tracking and form endpoints 99.95% |
| NFR-02 | Latency | p95 < 300 ms for list/detail API calls on orgs up to 1M contacts; segment estimate < 3 s up to 1M contacts |
| NFR-03 | Throughput | Dispatch ≥ 50 emails/s per org (provider limit permitting) without slowing interactive requests; event ingestion ≥ 500 events/s per instance |
| NFR-04 | Scale targets (launch) | 1M contacts per org, 100M message events per month platform-wide, 10k orgs |
| NFR-05 | Durability | RPO ≤ 5 min, RTO ≤ 1 h; no lost provider webhooks (store-then-process) |
| NFR-06 | Security | OWASP ASVS L2 as the target checklist; tenant isolation tested per resource |
| NFR-07 | Privacy | Data minimisation in events; PII never in logs; configurable retention |
| NFR-08 | Accessibility | WCAG 2.2 AA for the app and for generated forms and landing pages |
| NFR-09 | i18n | All UI strings externalised; locale-aware formats; RTL-safe layout (logical CSS properties) |
| NFR-10 | Browser support | Last 2 versions of Chrome, Edge, Firefox, Safari; iOS Safari and Android Chrome; responsive from 360 px |
| NFR-11 | Observability | Structured logs with request/job ids, traces, metrics, alerting on queue lag and provider errors |
| NFR-12 | Maintainability | Module boundaries checked in CI; each module has a README; feature traceable UI → DB |

## 5. Acceptance criteria (examples; every P0 requirement gets criteria in its milestone plan)

- **CMP-03** Given a segment of 1,000 contacts where 50 are unsubscribed from email and 10 are hard-bounced, when the campaign launches, then exactly 940 message intents are created, and the report shows 60 excluded with reasons.
- **CMP-05** Given an audience of 25,000, when the user clicks Launch, then the dialog requires typing `25000` before the button enables.
- **JRN-06** Given a published journey v1 with 200 contacts waiting at "Wait 2 days", when the user publishes v2 that removes that wait, then those 200 continue on v1 and new entrants start on v2.
- **MSG-03** Given SES accepts a message and no delivery event arrives, then the message shows "Accepted" and never "Delivered".
- **AUD-13** Given a complaint webhook for contact X, then within 60 s X is suppressed for email marketing and any journey step sending to X is skipped with reason `suppressed_complaint`.
- **Tenant** For every endpoint, a request with org A's session for an id that belongs to org B returns 404 (not 403), and the test suite enumerates the route table to prove coverage.
