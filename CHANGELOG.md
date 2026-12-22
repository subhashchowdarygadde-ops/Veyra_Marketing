# Changelog

All notable changes to VEYRA Marketing. Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Security (launch readiness, part 2)
- `parse5` high advisory (GHSA-wp8c-jm64-5g84, under MJML) fixed with a pnpm override to 8.1.1.

### Added (launch readiness, part 2)
- Closing an organization: an owner closes it in Settings → Organization (password and typed confirmation). It stops at once (no permissions, API keys refused, no sending or publishing); an owner can reopen it for 30 days; then the hourly `organization:closures` job deletes its stored files and every row, keeping a closure record without personal data. Migration `0032_organization_closure`.
- New versions of the Terms, Privacy Policy and DPA are asked for again from a notice in the app, and recorded.
- Legal links in the app footer and on the sign-in pages.
- Draft answers for the SES production access request (`docs/launch/SES_PRODUCTION_ACCESS_REQUEST.md`).

### Added (launch readiness)
- Sign-up records acceptance of the Terms of Service and Privacy Policy, and creating an organization records acceptance of the Data Processing Agreement, each with its version (migration `0031_launch_readiness`). Draft documents at `/legal/terms`, `/legal/privacy`, `/legal/dpa`, marked as drafts for legal review.
- Social publishing lifecycle: approved posts can be scheduled when every network is connected; the worker publishes through provider adapters and marks a network published only on the provider's confirmation, keeping its post ID, response and errors. No provider adapter ships yet, so every network shows "Not configured".
- Settings → Channels shows the real state of email, social networks, SMS and WhatsApp. SMS and WhatsApp have a provider port but no provider.
- Error monitoring through Sentry for the API, worker and browser, off until a DSN is set, with personal data and credentials scrubbed.
- Launch readiness documents in `docs/launch/`.

### Security (launch readiness)
- Transitive dependency advisories (css-what, minimatch, glob; moderate) fixed with pnpm overrides.

### Security (Phase 8, hardening)
- `SESSION_SECRET` and `MFA_ENCRYPTION_KEY` can be rotated without losing anything: earlier values go in `SESSION_SECRET_PREVIOUS` and `MFA_ENCRYPTION_KEY_PREVIOUS`, unsubscribe, preference, tracking and image links in emails already sent keep working, and `ops:reseal-secrets` re-seals authenticator secrets, DKIM keys and webhook secrets under the new keys (runbook K1). Migration `0030_sealed_secret_orgs`.
- `POST /conversions` returns the matched contact only to keys with `contacts.read`, and the credited emails only with `analytics.read`.
- A/B subject B gets the same personalization checks as subject A before launch.

### Added (Phase 7, A/B subject-line tests)
- Campaigns can test two subject lines (and optionally two preview texts): 10–50% of the audience is split evenly between them, and after 1–72 hours the one with the higher open or click rate goes to everyone else. A tie, or too little data, keeps subject A. The campaign report shows both groups and why the winner won. Needs at least 100 recipients. Migration `0029_ab_tests`.

### Added (Phase 7, Analytics part 2: conversions and attribution)
- `POST /api/v1/conversions`: another system (VEYRA Sales on a won deal, a shop on an order, a CRM) records an outcome with an optional value and currency, matched to a contact by id, email or external id. Safe to retry with the same `source` and `external_id`. A new `conversions.write` permission for API keys.
- Each conversion is credited to the campaign or journey email the contact clicked first and last in the 30 days before. Analytics shows conversions, value per currency, the share credited to email, and the campaigns and journeys credited under both models. Migration `0028_conversions`.

### Added (Phase 7, Analytics part 1: email performance and marketing health)
- Analytics: marketing email for the last 7, 30 or 90 days against the period before (sent, delivered, opened, clicked, unsubscribed, bounced, complaints, with rates and what each counts), by campaign and by journey, for all brands or one. Marketing health: six signs over the last 30 days (hard bounces, spam complaints, unsubscribes, engaged recipients, contacts you may email, verified sending domains) rated against targets, with a score and what helps. Analytics is no longer a planned module; `analytics.read` can be given to custom roles and API keys.

### Added (Phase 6, AI writing assist)
- "Suggest" in the SMS, WhatsApp and social post editors: three alternatives (rewrite, shorten, fit in one SMS, social post) in an optional tone, which the author can use or ignore. Only the draft text, the brand name and the task are sent to the AI provider, never contacts. Suggestions that add personalization variables or Liquid tags are dropped. Off by default (`AI_PROVIDER=off`): nothing about it is shown until an installation switches on a provider (`AI_PROVIDER=anthropic`, `ANTHROPIC_API_KEY`, `AI_MODEL`, default `claude-opus-5-5`), which needs the product owner's approval of the provider and its cost.

### Added (Phase 6, SMS and WhatsApp part 1: templates and test sends)
- Content › SMS and WhatsApp: text templates with the same personalization as emails, a live counter (standard or Unicode characters, SMS parts), checks for a missing opt-out in SMS ("Reply STOP"), length limits and unknown variables, a preview with sample values, and WhatsApp category and language. Test sends go to the test inbox, never to a phone: no SMS or WhatsApp provider is connected. Migration `0027_text_templates`.

### Added (Phase 6, Social part 1: posts, review and calendar)
- Social: write a post once for LinkedIn, Facebook, Instagram and X with images from the library and an optional link, see each network's character count as you type, fix what breaks a network's rules, plan it on a month calendar in the organization's time zone, and send it for review. Someone else with permission to publish approves it or sends it back with a note; editing an approved post sends it back to draft. Publishing to the networks needs connected accounts and is not available yet: nothing is shown as posted. Migration `0026_social_posts`.
- The journeys and social permissions can now be given to custom roles and API keys.

### Added (Phase 6, Content Studio part 2: brand kit social links)
- Brand kits have social links (website, Facebook, Instagram, LinkedIn, X, YouTube, TikTok, WhatsApp; https only), and a new Social links block shows them in emails and landing pages as plain text links.

### Added (Phase 6, Content Studio part 1: asset library)
- Content › Assets: every uploaded image and PDF in one library, with folders (per brand or shared, up to 4 levels), display names, alt text, tags, image size in pixels, search, and the list of templates, sections, landing pages, brand kits and campaigns that use each file. A file in use cannot be deleted. The email and page editors can pick images from the library. Migration `0025_assets`.

### Added (Phase 5, slice 5c: custom domains and multi-step forms)
- Forms & Pages › Domains: add your own domain, publish a TXT record to verify it and a CNAME to point it at VEYRA, then choose it for a landing page. Pages are served at `https://<your domain>/<page address>`; the app's own screens are never served on a customer's domain. Migration `0024_page_domains`; web `APP_HOSTS`.
- Forms can have several steps (with optional titles) and fields shown only for certain answers to an earlier choice. Hidden fields are neither required nor saved. Works on hosted forms, landing pages and the embed script.

### Added (Phase 5, slice 5b part 2: website tracking)
- Settings › Website tracking: add your websites and get a snippet (`/t.js`) that records page views and custom events (`veyra("track", …)`) on contacts' timelines. Opt-in consent by default (nothing is sent and no cookie is set until your banner calls `veyra("consent", "granted")`), opt-out where allowed; Global Privacy Control and Do Not Track are always respected; only page paths are kept, never query strings.
- VEYRA forms on the same site link the anonymous visitor to the contact, so earlier page views join the contact's activity.
- Migration `0023_browser_tracking`.

### Added (Phase 5, slice 5b part 1: landing page analytics)
- Analytics tab on each landing page: views, visitors, form submissions sent on the page, conversion rate, by day and by source, counted without cookies. Migration `0022_page_analytics`.

### Added (Phase 5, slice 5a: landing pages)
- Landing pages under Forms & Pages: built with the email block editor (a Form block, layouts up to 1200 px, no footer or personalization), with address, page title, description, sharing image, canonical address and "don't list in search engines".
- Publish renders the page once and keeps each publish as a version; edits stay private until the next publish; take a page offline, archive it, or edit from an earlier version.
- Visitors see the page at `/p/<organization>/<page>`, rendered on the server with search and sharing tags, and sign up on its form.
- Migration `0021_landing_pages`; `PAGES_PUBLIC_URL` (its own host in production).

### Added (hardening slice, part 2)
- Sign-in: a session waiting on its two-step code is signed out after 5 wrong codes; finishing the second factor issues a new session token; a completed password reset cancels the account's other reset links. Migration `0020_auth_hardening`.
- Worker job `ops:health` (every minute): one JSON line of platform health numbers for alarms, with no customer data.
- `infrastructure/aws/alarms.yaml` (prepared, not deployed), `scripts/backup-restore-drill.sh`, and docs: security review, runbooks, alarms, backup and restore, production readiness review.

### Changed (hardening slice, part 1)
- Web app: Content-Security-Policy and, in production, HSTS.
- Local setup: one command for the packages the apps need (`pnpm build:deps`) and one to start web, API and worker (`pnpm dev`); ports set in `.env` (`WEB_PORT`, `POSTGRES_PORT`, Mailpit ports) so VEYRA Marketing can run next to other apps; README quick start rewritten.

### Fixed
- `.env.example` could not be loaded by the shell (`EMAIL_FROM` unquoted), and an empty `SES_EVENTS_TOPIC_ARN=` stopped the API from starting: empty values in the environment now mean "not set".

### Added (Phase 4, slice 4d part 2: playbooks, journey report, J4)
- Five journey playbooks (welcome series, lead nurture, e-book follow-up, re-engagement, webinar): a new journey can start from one, which creates its emails as templates with starter text and a draft to review, test and publish.
- Journey report: entries and goals by day, how runs ended, how far contacts got, and each email's delivery and engagement, for the last 7, 30 or 90 days.
- The brief's e-book journey (J4) runs end to end in the browser test suite.

### Added (Phase 4, slice 4d part 1: date and custom-event triggers, team notifications)
- Journeys can start on an event sent to the tracking API, or on a contact's date (each year or once, days before or after, at a time of day); a wait can wait for a tracked event.
- A "Notify the team" step emails chosen team members about the contact.
- New domain event `contact.event_tracked`; migration `0019_journey_dates`; worker job `journeys:dates` every 5 minutes.

### Added (Phase 4, slice 4c: monitoring, retries, versions and test mode)
- Migration `0018_journey_retries`: the step log records retries.
- API: `GET /journeys/{id}/stats`, `POST /journey-runs/{id}/retry`, `POST /journeys/{id}/migrate`, `POST /journeys/{id}/test-run`.
- Home: journeys with failed runs in the last 24 hours need attention, linking to those runs.
- Web: counts on each step and totals, a publish dialog listing what changes, Retry on failed runs, "Move contacts to vN" under Versions, and a Test tab.

### Added (Phase 4, slice 4b: journey builder)
- Web: Journeys list and the journey builder: a canvas of the steps with labelled paths and zoom, a panel to change each step and add steps on each path, trigger, entry rule, goal and exit condition, issues on the steps, publish, pause, resume and archive, the contacts in the journey with each one's steps, and versions.

### Added (Phase 4, slice 4a: journey engine and API)
- Migration `0017_journeys`: journeys, their published versions, runs, the step log and event waits, with forced row-level security.
- New `journeys` module: drafts checked against the definition schema, validation of structure and references, publishing immutable versions with the emails' content copied in, pause, resume, archive, runs and their step-by-step trace, cancel.
- Journey engine in the worker: `journeys:route` (every minute) starts runs from domain events by the entry rule and resolves event waits; `journeys:step` runs the steps (send email, tags, lists, lifecycle stage, fields, waits, wait until, wait for event, conditions, splits, exit), checks the goal and exit condition before each step, retries failures and stops a run as failed after 5 attempts.
- New domain events: `contact.tag_added`, `journey.published`, `journey.entered`, `journey.exited`, `journey.goal_reached`, `journey.step_failed`.

### Added (Phase 3, slice 3d part 5: link reachability)
- Migration `0016_link_checks`.
- Link checks for campaigns: `POST /campaigns/{id}/check-links` checks each link of the content (redirects followed, results kept for 24 hours); broken links show as a readiness warning.
- Web: a Links panel on the campaign checklist (Check links, Check again now, the result of each link).

### Changed
- Webhooks and link checks share one SSRF-safe HTTP client (`shared/safe-http.ts`); `WEBHOOKS_ALLOW_PRIVATE` covers both.

### Added (Phase 3, slice 3d part 4: reputation protection)
- Migration `0015_send_tiers`: send tiers on the sending policy.
- Daily sending limits: 500 marketing emails in any 24 hours for a new organization, raised by itself after a clean week at volume (up to 200,000) and lowered after warning-level bounces or complaints; operators set any tier with `ops:set-send-tier`. Campaigns over the limit wait and carry on as it frees up; readiness warns about it and Home shows when it is reached.
- Sending domains of free mailbox providers (gmail.com, yahoo.*, outlook.* and others) are refused.
- Web: Daily sending limit in Settings › Sending policy.

### Added (Phase 3, slice 3d part 3: Home v1)
- New `home` module: needs-attention items from real data (sending paused or near its limits, sending domains, failed, paused, untested or rejected campaigns, campaigns waiting for review, failed imports, failing or switched-off webhooks), each with a link to fix it; KPIs for 7, 30 or 90 days with the period before; scheduled campaigns and campaigns waiting for review. Each part follows the caller's permissions and brands.
- Web: Home shows Needs attention, Your numbers (with a period choice) and Coming up; the setup checklist stays until it is complete.

### Added (Phase 3, slice 3d part 2: outbound webhooks)
- Migration `0014_webhooks`: webhook endpoints and deliveries, with forced row-level security.
- New `integrations` module: webhook endpoints (up to 20 per organization) subscribed to event types, signed with a secret of their own (`veyra-signature`, HMAC-SHA256), delivered from the outbox, retried for 72 hours, with a 30-day delivery log, replay, test sends and secret rotation. Endpoints with no successful delivery in 72 hours are switched off.
- Protection against internal addresses: only public `https` endpoints, checked when saved and at send time, connection pinned to the checked address, no redirects.
- Web: Settings › Webhooks (add endpoint, secret shown once, send test, delivery log, send again, new signing secret, disable, delete).

### Changed
- New `WEBHOOKS_ALLOW_PRIVATE` (development and tests only, refused in production) for the API and the worker.

### Added (Phase 3, slice 3d part 1: campaign report)
- Migration `0013_reporting`: report rollups per campaign (`source_metrics`), recomputed a minute after the campaign's emails change.
- Campaign report: recipients, sent, delivered, hard and soft bounces, complaints, unsubscribes, estimated opens, unique and total clicks, with rates; by day, by recipient domain and by link; CSV download. Every number has a definition from the metric catalogue.
- Web: View report on a campaign that has started, and the report page.

### Added (Phase 3, slice 3c part 2: engagement and send time)
- Migration `0012_engagement`: tracked links and click counts, first open and click on messages, the hourly limit on sending policies, and tracking and send-time options on campaigns.
- Click tracking (on by default per campaign): links in campaign emails go through signed tracking addresses (`/public/r/{token}`) and on to the stored address; first clicks become `message.clicked` and appear on the contact's activity. Clicks that look like link scanners still go through but are not counted.
- Open tracking (off by default): an invisible image (`/public/o/{token}`); the first open becomes `message.opened`.
- Sending at each contact's local time: the chosen clock time in every contact's own time zone, starting in the earliest zone; consent and suppression are checked again just before each email.
- Hourly limit for campaign emails in the sending policy (100 to 1,000,000 an hour).
- Web: Track clicks, Track opens and "send at this clock time in each contact's own time zone" in the campaign checklist; Sending rate in Settings › Sending policy.

### Changed
- New optional `TRACKING_PUBLIC_URL` for the API and the worker (same value in both; empty means `API_PUBLIC_URL`).

### Added (Phase 3, slice 3c part 1: campaigns)
- Migration `0011_campaigns`: campaign settings, campaigns, recipients (the snapshot) and the review trail, with forced row-level security.
- New `campaigns` module: drafts from a template or the starter email, the checklist (audience include and exclude, sender, subject and preview text, content, UTM, schedule), the readiness check, test sends to up to 10 addresses, optional approvals (four eyes, comments), launch with the typed recipient count from 10,000, scheduling in the organization's time zone, unschedule, pause, resume and cancel, duplicate and archive. `campaigns.read`, `campaigns.write`, `campaigns.send` and `campaigns.approve` are now available.
- Sending: the worker takes the audience snapshot when the campaign starts (consent, suppression, frequency cap, duplicates, excluded lists, each with its reason) and queues personalized emails in batches of 500.
- Unsubscribe: signed links in every campaign email, the unsubscribe page, and RFC 8058 one-click (`List-Unsubscribe`, `List-Unsubscribe-Post`), recorded in the consent ledger.
- Web: Campaigns (list, checklist, content editor, readiness, test, review, launch confirmation, progress and recipients), Settings › Campaign approvals, the public unsubscribe page, and the brand's postal address in Settings › Brands.

### Changed
- The worker needs `SESSION_SECRET` (the API's value), `API_PUBLIC_URL` and `WEB_PUBLIC_URL`: it signs the links in campaign emails.

### Added (Phase 3, slice 3b part 2: delivery events and sending policy)
- Migration `0010_delivery`: sending policies, daily reputation counts, stored provider webhooks, de-duplicated message events.
- Amazon SES events through SNS (`POST /public/webhooks/ses`): signature, topic and age checked, stored, then applied by the worker. Messages become delivered only from a delivery event; hard bounces and complaints suppress the address at once.
- In capture mode, simulate delivered, delayed, bounced and complained on emails in the Test inbox.
- Sending policy: frequency cap (default 3 marketing emails per contact in 7 days) and quiet hours in the contact's time zone; automatic pause of marketing sending above 5% hard bounces or 0.3% complaints over 7 days, resumed only by operators (`ops:resume-sending`).
- Web: Settings › Sending policy and Message log; simulate buttons in the Test inbox.

### Added (Phase 3, slice 3b part 1: sending setup and test sends)
- Migration `0009_messaging`: sending domains, sender identities, messages with payloads and events, and the test inbox (`captured_emails`), all with forced row-level security.
- New `messaging` module. Sending domains get their own DKIM key and a return path; DNS records are checked on request and hourly. Sender addresses at those domains, shared or per brand. `channels.manage` is now available.
- Messaging pipeline: messages with idempotency keys, sent by the worker after hard-suppression and sending-mode checks. Providers: capture (test inbox, the default) and Amazon SES (IAM role, bring-your-own DKIM, raw MIME). `SENDING_MODE=live` is refused until approved.
- Test sends of a template to members of the organization, and the Test inbox to read them.
- Web: Settings › Sending domains and Sender addresses, Content › Test inbox, and Send test in the template editor.

### Changed
- End-to-end tests allow 100 sign-ins per minute from one address (every browser in the suite shares it).

### Added (Phase 3, slice 3a: email content)
- `packages/content-model`: the block document for emails (sections with 1 to 4 columns; heading, text, button, image, logo, divider, spacer, HTML and footer blocks), brand kit, variable catalogue and a renderer (MJML to email HTML, plain text, Liquid with an allow-list).
- Migration `0008_content`: `email_templates` and `saved_sections` with forced row-level security, `brands.kit`, and `app_find_file` for public images.
- New `content` module: templates (create from the brand kit, save with version checks, duplicate, archive, restore), issues reported by path, previews with sample values or a real contact, saved sections. Permissions `content.write` and `brand_kit.manage` are now available.
- `PUT /brands/{id}/kit` (logo, colours, font) and signed public addresses for image assets used in emails.
- Web: Content › Email templates (block editor with drag and drop, variables, issues, desktop, mobile and plain-text previews), Saved sections and Brand kits.

### Changed (after the load test)
- Contact import CSVs can be up to 100 MB (`MAX_IMPORT_UPLOAD_BYTES`); other uploads keep the 25 MB limit (`MAX_UPLOAD_BYTES`). Size errors now say the limit in MB.

### Added (Phase 2, slice 2d part 3: 1M-contact load test)
- Load test script (`pnpm --filter @veyra-marketing/api run load-test`): imports 1,000,000 contacts with consent, refreshes four segments and times the audience reads. Results in `docs/testing/LOAD_TEST.md`.
- Migration `0007_load_indexes`: an index for a segment's members page.

### Changed
- Imports create new contacts in bulk (multi-row inserts for contacts, identifiers, consent, lists, tags, audit and events): about 2,000 rows per second instead of 165.
- Searching contacts by a whole email address matches it exactly, on any of the contact's addresses; part of an address is still a substring search.
- Segment refresh adds members with `ON CONFLICT DO NOTHING` and compares country as `char`, so the first refresh of a large segment no longer times out.

### Added (Phase 2, slice 2d part 2: forms, double opt-in, preference centre)
- Migration `0006_forms`: forms, published versions, submissions and double opt-in tokens, with forced row-level security; contacts can be the actor of audit entries; system roles get the new `forms.read`.
- New `forms` module: build a form (fields saved to contact or custom fields, consent boxes per channel and topic), publish versions, list and export submissions. Permissions `forms.read`, `forms.write` and `forms.publish` are now available.
- Public endpoints for the hosted page and the embed script: submissions create or complete the contact, add lists and tags, and record consent with evidence; spam is screened (honeypot, minimum fill time); embedding is limited to listed sites.
- Double opt-in (always, never, or for chosen countries) with a transactional confirmation email; confirming records the consent and verifies the email address.
- Hosted preference centre with signed 30-day links; members with `compliance.manage` can create a link from the contact page.
- Web: Forms & Pages › Forms (builder, publish, share, submissions), hosted `/f/{key}`, `/confirm` and `/preferences` pages, and `embed.js`.

### Added (Phase 2, slice 2d part 1: tracking and timeline)
- Migration `0005_tracking`: `contact_events` partitioned by month (partitions created ahead by the hourly maintenance, months older than 13 dropped), `anonymous_profiles` and `event_definitions`, all with forced row-level security (partitions too), and `app_outbox_pending` for outbox consumers.
- New `tracking` module. `POST /track` (one event or up to 100, all or none, dedupe by `event_id`), `POST /identify` (find or create the contact, link an anonymous visitor and give it their earlier events), `GET /contacts/{id}/timeline` (types and source filters, cursor paging), `GET /event-definitions`. New permission `events.track`.
- The worker projects other modules' domain events about a contact (created, updated, lifecycle, merges, lists, consent, suppression, segments) onto its timeline every minute, idempotently, as the first outbox consumer.
- Merges move activity and anonymous ids to the surviving contact; the data subject access export includes activity; erasure deletes it.
- Web: an Activity section on the contact page with filters.

### Changed
- Tracked events move a contact's `last_activity_at` forward.

### Added (Phase 2, slice 2c: segments)
- Migration `0004_segments`: segments (shared or of one brand), their rule versions, materialised memberships and a refresh log, with forced row-level security, and a narrow function that lists segments due for the hourly refresh.
- New `segmentation` module. Rules are a tree of all/any groups (up to 3 levels and 50 conditions) over contact fields, custom fields marked segmentable, tags, lists and consent (marketable, subscribed, unsubscribed, no consent, suppressed; per channel or topic). Rules compile to SQL with bound values only; dates use the organization's time zone.
- API: `/segments` (list, create, get with the last 10 refreshes, update with versions, archive, restore, refresh, members) and `/segments/estimate` (count and a sample of 10, without saving). Contacts and exports take a `segment_id` filter.
- Worker: `segments:refresh` recomputes one segment in a transaction and emits `segment.entered` / `segment.exited`; `segments:schedule` runs hourly and queues segments whose rules depend on dates or that are an hour old.
- Web: Audience › Segments with a rule builder (nested groups, per-condition errors), a count before saving, members, refresh history, and segment filters on Contacts and Exports.
- Permission `segments.write` is now available.

### Changed
- End-to-end tests raise the API's per-address rate limit, since every browser in the suite shares one address.

### Added (Phase 2, slice 2b: imports, merge, exports)
- Migration `0003_imports_exports`: imports, import row errors, contact merges (with an undo snapshot) and exports, with forced row-level security, plus narrow functions to move consent proof between contacts of one organization and for the hourly clean-up.
- CSV import: upload, delimiter detection, suggested column mapping (standard and custom fields, tags), modes (upsert, create only, update only), tags and a list for every row, consent with an attestation, batches of 500 with resume and cancel, row errors and a downloadable report of the failed rows.
- Merge of up to 10 duplicates into one contact, most restrictive consent wins, undo within 30 days.
- Exports: contacts as CSV with filters and formula-injection escaping, and a data subject access export as JSON; private to the requester, expire after 7 days.
- Worker runs imports, exports and an hourly audience clean-up through the API's job handlers (`@veyra-marketing/api/jobs`); it now needs the same storage settings as the API and waits for the database at start-up.
- Events: `contact.merged` (now with `contact_id` as the survivor), `contact.merge_undone`, `import.finished`.
- Web: Audience › Imports (upload, mapping, options, consent attestation, progress, failed rows), Audience › Exports, and merge, undo and data export on the contact page.
- Permissions `contacts.import`, `contacts.export` and `contacts.merge` are now available.

### Changed
- Import files can be uploaded by anyone with `contacts.import` (not `assets.write`), are not tied to a brand and are visible only to their uploader.
- End-to-end tests start the worker too; the database reset moved from Playwright's global setup to the API server command.
- Local storage defaults to `<repo>/.data/files` for both the API and the worker.

### Fixed
- Making a secondary identifier a contact's primary one no longer fails on the unique index.


### Added (Phase 2, slice 2a: audience and consent)
- Migration `0002_audience`: contacts, contact identifiers (unique per organization), custom field definitions, tags, lists (brand or shared), saved contact views, subscription topics (per brand), an append-only consent ledger, current subscription state and hashed suppressions, all with forced row-level security.
- API: contacts with search, filters, totals, upsert by identifier, optimistic locking, bulk tag and list changes and erasure; custom fields with eight types; tags; lists and members; saved views; consent history and recording; subscription topics; suppressions with expiry and an address check.
- Events: `contact.created`, `contact.updated`, `contact.lifecycle_stage_changed`, `contact.deleted`, `list.member_added`, `list.member_removed`, `contact.consent_changed`, `contact.unsubscribed`, `contact.suppressed`.
- Web: Audience module (contacts, contact detail with consent and history, lists, tags, suppressions) and settings for contact fields and subscription topics.
- New permission `contact_fields.manage`; audience and compliance permissions are now available to roles.

### Changed
- System roles take their permissions from the code at request time, so new permissions reach existing organizations.
- Country, locale, currency and time-zone checks moved to one shared helper.

### Fixed
- The web app's delete helper now reports success, so screens refresh or navigate after a delete.

### Added (Phase 1: platform foundation)
- pnpm monorepo: `apps/api` (Fastify, modular monolith), `apps/worker` (Graphile Worker), `apps/web` (Next.js), `packages/contracts` (event catalogue), `database` (migrations).
- Migration `0001_platform`: global identity tables, organizations, brands with composite brand keys, roles, members and brand access, invitations, append-only audit log, API keys, entitlements, usage counters, files, outbox, idempotency keys; forced row-level security on every tenant table; narrow `SECURITY DEFINER` lookups.
- Identity: sign-up, email verification, sign-in with lockout, sessions with idle and absolute expiry, CSRF protection, password reset, TOTP two-step verification with recovery codes.
- Organizations: onboarding creates the organization, its **default brand**, system roles and owner in one transaction; settings with ISO/BCP 47/IANA validation and no country defaults; switching organizations.
- Brands: create, edit, archive, restore, make default; members, invitations and API keys can be limited to selected brands; other brands answer 404.
- Members, invitations, system and custom roles (no privilege escalation), API keys, plan entitlements (trial = Pro limits) with 402 on limits, usage, audit log, files on S3 or local storage.
- Worker: system emails over SMTP (Mailpit locally) and hourly cleanup.
- Web app: sign-up, sign-in, two-step verification, onboarding, home checklist, Planned pages, and settings for organization, brands, members, roles, API keys, plan and usage, audit log and account security.
- Tests: 88 unit/integration tests (incl. tenant isolation on every route, brand isolation, RLS catalogue, schema types, migrations) and 4 Playwright end-to-end tests.
- CI workflow, Docker images (API, worker, migrate, web) with a full-stack smoke test, local Compose stack, `.env.example`, developer guide, module READMEs.

### Changed
- Accepted product-owner decisions D-01 (AWS Mumbai `ap-south-1`, region-independent design), D-02 (VEYRA Sales TypeScript stack wherever practical, no Sales code dependency) and D-03 (Brands in v1, no workspaces, extensible model). Updated the blueprint, ADR-0002, ADR-0003, ADR-0011, architecture, database design, deployment, global readiness, roadmap and progress tracker.

- Accepted D-04 to D-11 as recommended (launch after Phase 4, SES, own editor with a 4-week time-box, Sentry, billing by marketable contacts, metering before billing, domains, Sales requests at Phase 7). ADR-0009 and ADR-0010 are now Accepted.

### Added
- ADR-0012: Brands now, workspaces later, with brand isolation (composite foreign keys, brand access on memberships and API keys).
- PLT-11 and PLT-12 requirements for default brands and brand isolation.
- EU region plan (`docs/deployment/EU_REGION_PLAN.md`).

### Added
- Phase 0 blueprint: product vision, competitor analysis, requirements, information architecture, technical architecture and ADRs 0001–0011, module catalogue, database design, design-system direction, API conventions, event catalogue, VEYRA integration contract, security and global readiness, hosting and cost estimates, testing strategy, roadmap, open decisions and progress tracker.
