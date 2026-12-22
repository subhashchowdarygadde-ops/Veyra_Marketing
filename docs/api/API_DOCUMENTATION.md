# API Conventions and Core Endpoints

VEYRA Marketing follows the ecosystem **API Standards v0.1** published by VEYRA Sales (`docs/integration-contracts/api-standards.md`). This document restates the rules that matter here and lists the planned endpoints. The OpenAPI 3.1 document will be generated from Zod schemas in `packages/contracts` and served at `/api/v1/openapi.json`; this file is the human index.

## 1. Conventions

| Topic | Rule |
|---|---|
| Base URL | `https://api.marketing.veyra.com/v1` (app's own calls go through `/api/v1` on the web origin) |
| Format | JSON UTF-8; snake_case fields; UUID string ids; timestamps ISO 8601 UTC (`2026-12-17T09:30:00Z`); money as decimal string + currency |
| Auth | Browser: session cookie + CSRF header. Integrations: `Authorization: Bearer vm_live_…` API keys (scoped) or Hub OAuth tokens (later). Public runtime: publishable keys (`vm_pub_…`, origin-locked) or signed tokens |
| Tenant | Always from the principal. Never from a header or body field alone |
| Versioning | Major in path; additive changes non-breaking; breaking → `/v2` with ≥ 6 months overlap, `Deprecation` and `Sunset` headers |
| Actions | `POST /{resource}/{id}/{action}`: `/campaigns/{id}/schedule`, `/journeys/{id}/publish` |
| Envelope | `{ "data": …, "meta": { "request_id", "next_cursor", "has_more" } }` |
| Errors | `{ "error": { "code", "message", "details": [{ "field", "code", "message" }], "request_id" } }` with the standard codes (`validation_failed` 422, `unauthenticated` 401, `forbidden` 403, `not_found` 404, `conflict` 409, `invalid_state_transition` 409, `idempotency_mismatch` 422, `rate_limited` 429, `internal_error` 500); Marketing adds `sending_not_allowed` (409, readiness/consent/reputation block) and `limit_exceeded` (402, plan limit) |
| Pagination | Cursor: `?limit` (default 25, max 100), `?cursor` |
| Filtering/sorting | `?filter[field]=v`, `?filter[field][gte]=…`, `?sort=-created_at,name` (whitelisted per resource) |
| Idempotency | `Idempotency-Key` header required on POSTs that create contacts in bulk, send, schedule, track events; stored 24 h with request hash |
| Concurrency | `version` field or `If-Match` ETag on updates of editable aggregates → 409 on mismatch |
| Rate limits | Per API key and per org: default 100 req/s burst, 20 req/s sustained for REST; 1,000 events/s for `/track` batch; headers `RateLimit-Limit/Remaining/Reset` |
| Bulk | Bulk endpoints accept ≤ 1,000 items synchronously; larger work returns `202` with a job resource (`/jobs/{id}`) |
| Webhooks | See §4 |

## 2. Core endpoints (v1)

`P0` unless marked. Permissions in brackets come from the permission catalogue (SECURITY.md §3).

### Identity, organization and platform — implemented in Phase 1

Authentication: browser session cookie (`vm_session`, HTTP-only, signed) with the `X-CSRF-Token` header (value of the `vm_csrf` cookie) on every change, or `Authorization: Bearer vmk_…` (API key; no CSRF). Every route needs one of them unless marked *public*. Objects of another organization, or of a brand the caller cannot access, answer `404`.

| Method | Path | Who / permission | Notes |
|---|---|---|---|
| POST | `/auth/signup`, `/auth/login`, `/auth/email/verify`, `/auth/password/forgot`, `/auth/password/reset` | public, rate-limited | Sign-up requires `accept_terms: true` (Terms of Service and Privacy Policy; acceptance and versions are recorded). Login answers the same for unknown accounts and wrong passwords; forgot-password always answers `200` |
| POST | `/auth/logout` | public | |
| POST | `/auth/mfa/verify` | session waiting for its second factor | TOTP or recovery code. Success replaces the session cookie with a new one; after 5 wrong codes the session is revoked (401) and the password is needed again |
| POST | `/auth/email/resend` | user | |
| GET/PATCH | `/me` | user | |
| GET, DELETE | `/me/sessions`, `/me/sessions/{id}` | user | |
| POST | `/me/mfa/setup`, `/me/mfa/enable`, `/me/mfa/disable` | user | Disable needs the password |
| GET | `/me/organizations` | user | Organizations the user belongs to |
| POST | `/organizations` | user with verified email | Onboarding: creates the org, its default brand, roles, owner membership and plan entitlements in one transaction. Requires `accept_dpa: true` (the Data Processing Agreement, recorded with its version) |
| POST | `/session/organization` | user | Switch the active organization (`404` if not a member) |
| GET / PATCH | `/organization` | member / [org.settings.manage] | GET includes `status` (`active`, `closed`) and `dpa_pending` (nobody accepted the current DPA) |
| POST | `/organization/agreements` | [org.settings.manage], signed-in person | `{ document: "dpa" }`: accepts the current Data Processing Agreement for the organization (recorded and audited) |
| GET | `/organization/closure` | member | `{ status, closure: { requested_at, purge_after, grace_days } \| null }` |
| POST | `/organization/closure` | owner (signed in) | `{ confirm_slug, password }`. Closes the organization: from then on members get no permissions, API keys answer 401, nothing is sent or published; after 30 days every row and stored file is deleted. `403` for non-owners, `422` for a wrong password or slug, `409` when already closed |
| DELETE | `/organization/closure` | owner (signed in) | Reopens a closed organization during the grace period; `409` when it is not closed |
| POST | `/me/legal-acceptances` | user | `{ documents: ["terms" \| "privacy"] }`: accepts the current versions. `GET /me` lists `legal_pending`, the documents whose current version the user has not accepted |
| GET, POST | `/brands` | member / [brands.manage] + all brands | `?include_archived=true`; plan limit → `402 limit_exceeded` |
| GET, PATCH | `/brands/{id}` | member with access to the brand / [brands.manage] | |
| POST | `/brands/{id}/archive`, `/restore`, `/make-default` | [brands.manage] + all brands | The default brand cannot be archived |
| GET | `/members` | member | |
| PATCH | `/members/{id}` | [org.members.manage] + all brands | `role_id`, `brand_access`, `brand_ids`; owners and admins always have all brands; an org always keeps an owner |
| POST | `/members/{id}/disable`, `/members/{id}/enable` | [org.members.manage] | |
| GET, POST | `/invitations` | [org.members.manage] (+ all brands to create) | Invitation email sent by the worker; member limit → `402` |
| DELETE | `/invitations/{id}` | [org.members.manage] | |
| GET | `/invitations/preview/{token}` | public | Organization name and invited email |
| POST | `/invitations/accept` | user whose verified email matches | |
| GET | `/permissions` | member | Catalogue; `available: false` marks permissions of planned modules |
| GET, POST | `/roles` | member / [org.roles.manage] | Custom roles cannot hold permissions the creator lacks |
| PATCH, DELETE | `/roles/{id}` | [org.roles.manage] | System roles cannot be changed or deleted |
| GET, POST | `/api-keys` | [developers.manage] (+ all brands to create) | Secret returned once (`Cache-Control: no-store`); permissions ⊆ creator's and available ones; optional brand limit and expiry |
| DELETE | `/api-keys/{id}` | [developers.manage] | Revoke |
| GET | `/usage` | [org.usage.read] | Plan, limits and usage |
| GET | `/audit-logs` | [org.audit.read] | Cursor pagination; filters `action`, `subject_type`, `subject_id`, `actor_id`; brand-limited callers see their brands' and org-wide entries |
| POST, GET | `/files` | [assets.write] / [content.read] | Create returns where to upload (presigned S3 URL, or the API locally); types: PNG, JPEG, GIF, WebP, PDF, CSV, TXT, XLSX (no SVG/HTML) |
| GET, DELETE | `/files/{id}` | [content.read] / [assets.write] | |
| POST | `/files/{id}/complete` | [assets.write] | Checks the stored size |
| GET | `/files/{id}/download` | [content.read] | Short-lived URL |
| PUT, GET | `/files/{id}/content` | [assets.write] / [content.read] | Local storage only; `Content-Length` must equal the declared size |

Health (outside `/api/v1`, public): `GET /health/live`, `GET /health/ready` (checks the database, reports the cell).

Planned for later phases: `/teams` (approvals), `/entitlements` admin, organization deletion (PLT-10).

### Audience and consent — slices 2a and 2b implemented in Phase 2

Contacts are organization-wide (shared by every brand). Lists and subscription topics belong to a brand (lists may be shared); those of brands the caller cannot access answer `404`. Lists use cursor pagination where noted; `GET /contacts` also returns `meta.total` (capped at 10,000, `meta.total_capped`).

| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | `/contacts` | contacts.read | `?q` (name, email, company, phone, exact external id; a whole email address matches exactly, on any of the contact's addresses, in any letter case; part of an address is a substring search), `lifecycle_stage`, `source`, `tag_id`, `list_id`, `created_from`, `created_to`; each item has `marketing.{email,sms,whatsapp}` |
| POST | `/contacts` | contacts.write | Needs email, phone (E.164) or external id; `409 duplicate` names the field |
| POST | `/contacts/upsert` | contacts.write | Matches email, then phone, then external id; changes only given fields; `meta.created` |
| POST | `/contacts/bulk` | contacts.write (+ lists.write) | ≤ 1,000 contacts: add/remove tags and lists |
| GET/PATCH/DELETE | `/contacts/{id}` | contacts.read / write / delete | PATCH takes optional `version` (409 when stale); DELETE erases the contact (consent proof and suppressions stay, hashed) |
| POST | `/contacts/{id}/tags` | contacts.write (+ tags.write for `add_names`) | `add`, `add_names`, `remove` |
| POST | `/contacts/{id}/lists` | contacts.write + lists.write | `add`, `remove` |
| GET | `/contacts/{id}/consent` | contacts.read | Current state per channel and topic plus the ledger (newest first) |
| POST | `/contacts/{id}/consent` | opt-in: compliance.manage; opt-out: contacts.write | `channel`, `topic_id?`, `status`, `basis` (required for opt-in), `note` (kept as proof) |
| GET/POST | `/tags`; PATCH/DELETE `/tags/{id}` | contacts.read / tags.write | Deleting a tag removes it from every contact |
| GET/POST | `/lists`; GET/PATCH `/lists/{id}`; POST `/lists/{id}/archive`, `/restore` | segments.read / lists.write | `brand_id: null` = shared (needs all-brand access) |
| GET/POST | `/lists/{id}/members` | contacts.read / lists.write | POST `{ add, remove }` (≤ 1,000 each) |
| GET/POST | `/custom-fields`; PATCH `/custom-fields/{id}`; POST `/archive`, `/restore` | contacts.read / contact_fields.manage (all brands) | Types: text, number, date, datetime, boolean, url, single_select, multi_select; type and key never change |
| GET/POST | `/contact-views`; PATCH/DELETE `/contact-views/{id}` | contacts.read | Saved filters; private unless `shared`; only the owner changes them |
| GET/POST | `/subscription-topics`; GET/PATCH `/subscription-topics/{id}`; POST `/archive`, `/restore` | contacts.read / compliance.manage | One brand and one channel each; `default_for_new` topics are subscribed on channel opt-in |
| GET/POST | `/suppressions`; DELETE `/suppressions/{id}` | contacts.read / compliance.manage | Manual reasons: manual, legal, imported (bounces and complaints come from providers in Phase 3); shows a masked hint only |
| POST | `/suppressions/check` | contacts.read | `{ channel, identifier }` in the body so addresses stay out of URLs and logs |

**Imports, merges and exports (slice 2b).** Work that can take minutes runs in the worker; the API answers at once and the client polls the object.

| Method | Path | Permission | Notes |
|---|---|---|---|
| POST | `/files` with `purpose: "import"` | contacts.import | Then upload and `POST /files/{id}/complete` as for any file. Import files have `brand_id: null` and are visible only to the uploader |
| GET/POST | `/imports` | contacts.import | POST `{ file_id, delimiter? }` reads the header (delimiter detected when omitted), counts rows (≤ 1,000,000) and returns a suggested `mapping` plus `preview` (first 5 rows, not stored) |
| GET/PATCH | `/imports/{id}` | contacts.import | PATCH `{ mapping?: { "<column index>": "<field>" }, options?: { mode: upsert \| create_only \| update_only, blank_values: ignore \| clear, tag_names, list_id, consent: { channel, status, basis } \| null } }` while `status = uploaded`. Fields: email, phone, external_id, first_name, last_name, company_name, job_title, country, region, city, locale, time_zone, audience_type, lifecycle_stage, tags, `attributes.<key>` |
| POST | `/imports/{id}/start` | contacts.import + contacts.write (+ tags.write, lists.write as used); opt-in: compliance.manage | `{ attestation: { wording, collected_via, collected_on? } }` is required when the import records an opt-in; it is stored as evidence on every consent record. Queues the job |
| POST | `/imports/{id}/cancel` | contacts.import | Stops between batches of 500 rows |
| GET | `/imports/{id}/errors` | contacts.import | `?limit&after` (row number); at most 10,000 rows kept |
| GET | `/imports/{id}/error-report` | contacts.import, uploader only | CSV of the failed rows with a `row` and `errors` column; formula-like cells neutralised |
| POST | `/contacts/{id}/merge` | contacts.merge | `{ contact_ids }` (1–10). The contact keeps its values and fills blanks; identifiers, tags, lists, consent and suppressions move to it; per channel and topic an opt-out wins |
| GET | `/contacts/{id}/merges` | contacts.read | Merge history with `can_undo` |
| POST | `/merges/{id}/undo` | contacts.merge | Within 30 days and only while the surviving contact is unchanged (version and consent ledger), else `409` |
| GET/POST | `/exports` | contacts.read / contacts.export | POST `{ filters (as GET /contacts), fields? }` → `202`; default fields are every standard field, custom fields, tags, lists and `<channel>_marketing`. Lists only show the caller's brands. Each caller sees only their own exports |
| POST | `/contacts/{id}/data-export` | compliance.manage | Data subject access export (JSON: profile, identifiers, tags, lists, consent ledger, subscriptions, suppressions) → `202` |
| GET | `/exports/{id}`; `/exports/{id}/download` | contacts.read; contacts.export or compliance.manage | Download redirects (`303`) to a short-lived presigned URL on S3, or streams the file with local storage; `409` until ready and after the 7-day expiry |

**Segments (slice 2c).** A segment is a saved rule tree. Its membership is materialised by the worker; `member_count` and the members are as of `last_refreshed_at`.

| Method | Path | Permission | Notes |
|---|---|---|---|
| GET/POST | `/segments` | segments.read / segments.write | `?include_archived`. POST `{ name, description?, brand_id (null = shared, needs all-brand access), rules }` → `201` with `refresh_status: pending`; at most 500 active segments |
| POST | `/segments/estimate` | segments.read | `{ rules, brand_id? }` → `{ count, sample }` (10 contacts) without saving; `422` if counting takes over 10 s |
| GET/PATCH | `/segments/{id}` | segments.read / segments.write | GET includes the last 10 `refreshes`. PATCH `{ name?, description?, rules?, version? }`: a stale `version` → `409`; changed rules make a new version and queue a refresh |
| POST | `/segments/{id}/archive`, `/restore`, `/refresh` | segments.write | Refresh → `202`; repeated requests collapse into one pending refresh. Archived segments → `409` |
| GET | `/segments/{id}/members` | segments.read + contacts.read | Newest entries first, cursor paging |
| GET | `/contacts?segment_id=`; POST `/exports` with `filters.segment_id` | as before | Members as of the last refresh |

Rules: `{ "type": "group", "match": "all" \| "any", "conditions": [ … ] }`, groups nested up to 3 levels, at most 20 conditions per group and 50 in all. Conditions:

- `{ "type": "field", "field", "operator", "value" }` on `email`, `phone`, `external_id`, `first_name`, `last_name`, `company_name`, `job_title`, `region`, `city`, `locale`, `time_zone` (text: equals, not_equals, contains, not_contains, starts_with, ends_with), `country`, `audience_type`, `lifecycle_stage`, `source` (in, not_in), `created_at`, `acquired_at`, `last_activity_at` (on, before, after, between, within_last_days, more_than_days_ago, in the organization's time zone), and `attributes.<key>` for active custom fields marked segmentable, by type (number: equals … between; boolean: is_true, is_false; multi select: includes_any, includes_all, excludes_all). Every field also takes is_set and is_not_set.
- `{ "type": "tag", "operator": "has_any" \| "has_all" \| "has_none", "tag_ids" }`
- `{ "type": "list", "operator": "in_any" \| "in_none", "list_ids" }`: a brand's segment may use shared lists and its own brand's lists.
- `{ "type": "consent", "channel", "topic_id"?, "operator": "is" \| "is_not", "state": "marketable" \| "opted_in" \| "opted_out" \| "not_set" \| "suppressed" }` (topics: opted_in, opted_out, not_set).

Errors name the condition: `details[].field` such as `rules.conditions.1.value`.



### Tracking (slice 2d, built)
| Method | Path | Permission | Notes |
|---|---|---|---|
| POST | `/track` | events.track | One event `{ event, contact?: { contact_id \| email \| phone \| external_id }, anonymous_id?, properties?, occurred_at?, event_id? }` or `{ events: [...] }` (≤ 100, all or none) → `202 { accepted, recorded, duplicates }`. Names: `^[a-z][a-z0-9_.]{0,63}$`, not starting with `contact.`, `list.`, `segment.`, `form.`, `consent.`, `message.`, `journey.`, `campaign.`, `import.` or `veyra.`. Properties: ≤ 50 keys, ≤ 8 KB. `occurred_at` within the last 30 days (5 min of clock skew allowed). The same `event_id` with the same `occurred_at` is recorded once. A contact identifier that matches nobody → `422` (call `/identify` first); at most 500 event names per organization |
| POST | `/identify` | events.track + contacts.write | `{ anonymous_id?, contact: { email \| phone \| external_id }, traits? }` finds or creates the contact (as `/contacts/upsert`), links the anonymous id and gives it the visitor's earlier events → `{ contact_id, created, events_linked }` |
| GET | `/contacts/{id}/timeline` | contacts.read | Newest first; `?types=a,b`, `?source=api\|outbox`, cursor paging. Activity recorded by VEYRA Marketing (created, consent, lists, segments, merges) appears within a minute |
| GET | `/event-definitions` | contacts.read | Event names seen, with counts |

Browser tracking with a publishable, origin-locked key is planned (P1); for now send events from your server with an API key.

### Forms (slice 2d, built)
| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | `/forms` | forms.read | `?include_archived=true`; forms of brands the caller can access |
| POST | `/forms` | forms.write | `{ name, brand_id, definition?, settings? }` → 201 draft with a random `public_key`. At most 200 active forms per organization; names unique per brand |
| GET / PATCH | `/forms/{id}` | forms.read / forms.write | PATCH `{ name?, definition?, settings?, version? }` saves the working copy (`409` on a stale `version`); settings not given keep their value. Errors come by path, e.g. `definition.fields.2.maps_to` |
| POST | `/forms/{id}/publish`, `/unpublish` | forms.publish | Publishing freezes the working copy as a new version; public pages use only published versions |
| POST | `/forms/{id}/archive`, `/restore` | forms.write | |
| GET | `/forms/{id}/submissions` | forms.read + contacts.read | Newest first, cursor paging, `?include_spam=true` |
| GET | `/forms/{id}/submissions/export` | forms.read + contacts.export | CSV, formula-safe, newest 50,000, spam left out |
| POST | `/contacts/{id}/preference-link` | compliance.manage | `{ brand_id \| null }` → `{ url, token, expires_at }`: a signed preference centre link (30 days) |

Definition: `{ title?, description?, submit_label, fields: [...] }`, up to 30 fields. Field types: `email`, `phone`, `text`, `textarea`, `select`, `radio`, `checkboxes`, `checkbox`, `hidden`, `consent`. `maps_to` saves an answer to a contact field (`first_name`, `last_name`, `company_name`, `job_title`, `country`, `region`, `city`, `locale`) or `attributes.<custom key>`; an email field saves to `email`, a phone field to `phone`, and a form needs one of them. A `consent` field has `{ channel, topic_id?, text }` and is never ticked in advance. Settings: `success_message`, `redirect_url` (https), `list_ids`, `tag_ids`, `double_opt_in` (`off`, `on`, `countries` with `double_opt_in_countries`), `allowed_origins` (sites that may embed the form).

**Public endpoints** (no sign-in, credentials are ignored, rate-limited per address):

| Method | Path | Notes |
|---|---|---|
| GET | `/public/forms/{public_key}` | What a page needs to render the published form (no field mapping, no hidden fields); counts a view |
| POST | `/public/forms/{public_key}/submit` | `{ values, utm?, page_url?, _hp?, elapsed_ms? }` → `{ status: accepted \| confirmation_sent, message, redirect_url }`. Answers are checked first (`422` by field). A filled honeypot (`_hp`) or a submission under 1.5 s is stored as spam and answered like success. A new contact is created (source `form`); an existing one only gets values it lacks. Lists and tags apply at once; ticked consent boxes are recorded at once, or after confirmation when double opt-in applies |
| OPTIONS | `/public/forms/{public_key}`, `.../submit` | CORS preflight. Only the form's `allowed_origins` and the app's own origin get `Access-Control-Allow-Origin`; other sites get `403` |
| POST | `/public/double-opt-in` | `{ token }` from the confirmation email (valid 7 days) → `{ confirmed, already, preferences_url }`. Records the consent with source `double_opt_in` and marks the email verified |
| POST | `/public/preferences/view` | `{ token }` → organization, brand, first name, masked address, channels and topics with their status |
| POST | `/public/preferences` | `{ token, channels?: { email: opted_in \| opted_out, ... }, topics?: { <topic id>: ... } }` → the updated view. Changes go into the consent ledger with source `preference_centre` |

Hosted pages in the web app: `/f/{public_key}` (form), `/confirm?token=` (double opt-in, confirmed with a click so mail scanners cannot confirm), `/preferences?token=`. Embed: `<div data-veyra-form="{public_key}"></div><script src="{web}/embed.js" async></script>` (no frames, no cookies, text set as text only).

### Content (Phase 3 slice 3a, built)
| Method | Path | Permission | Notes |
|---|---|---|---|
| PUT | `/brands/{id}/kit` | brand_kit.manage | `{ logo_file_id?, primary_color?, text_color?, background_color?, font? }` (any subset). The logo must be an uploaded image asset of the same brand or shared. Brands now return `kit` with defaults filled in |
| GET | `/email-templates` | content.read | `?brand_id=`, `?include_archived=true`; templates of brands the caller can access, with `issue_count` |
| POST | `/email-templates` | content.write | `{ name, brand_id, subject?, preheader?, document? }` → 201. Without a document it starts from the brand kit. At most 1,000 active templates per organization; names unique per brand |
| GET / PATCH | `/email-templates/{id}` | content.read / content.write | GET includes `issues: [{ path, message }]` (e.g. `document.sections.0.columns.0.blocks.2`, `subject`). PATCH `{ name?, subject?, preheader?, document?, version }`; `409` on a stale `version`. A template with issues can be saved; it cannot be sent until they are fixed |
| POST | `/email-templates/{id}/duplicate`, `/archive`, `/restore` | content.write | |
| POST | `/email-templates/{id}/preview` | content.read | `{ contact_id? }` → `{ subject, preheader, html, text, issues }`. Without a contact, sample values are used; with one, the caller also needs `contacts.read` |
| POST | `/email-preview` | content.read | The same for an unsaved document: `{ brand_id, subject, preheader, document, contact_id? }` |
| GET / POST | `/saved-sections` | content.read / content.write | `?brand_id=`; POST `{ brand_id, name, section }` (block ids are renewed). At most 500 per organization |
| DELETE | `/saved-sections/{id}` | content.write | |

Document: `{ schema_version: 1, settings, sections: [{ id, columns: [{ id, blocks }] }] }`, up to 40 sections, 4 columns and 30 blocks per column. Blocks: `heading`, `text` (limited HTML), `button`, `image` (an uploaded image or an https address), `logo`, `divider`, `spacer`, `html` (sanitised), `footer` (the brand's footer text, postal address, unsubscribe and preference links). Personalisation is Liquid with an allow-list of variables (`contact.*`, `contact.attributes.<key>`, `organization.name`, `brand.name`, `unsubscribe_url`, `preferences_url`), filters and tags; anything else is an issue.

**Public:** `GET /public/images/{file_id}/{signature}` serves an uploaded image asset for use in emails (no sign-in; the signature is an HMAC of the file id, so addresses cannot be guessed; cached for a year).

### Sending (Phase 3 slice 3b part 1, built)
| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | `/sending/status` | any member | `{ mode: capture \| allowlist \| live, provider, allowlist_size }`: where emails go now |
| GET | `/sending-domains` | content.read | With the DNS `records` to publish and the status of each part |
| POST | `/sending-domains` | channels.manage, all brands | `{ domain }` → 201. Creates a 2048-bit DKIM key (selector `vm…`), the return path `bounce.{domain}`, and checks at once. At most 50 per organization |
| GET | `/sending-domains/{id}` | content.read | |
| POST | `/sending-domains/{id}/check` | channels.manage | Looks the records up now and registers the domain with the email provider. Also done hourly for 7 days, then daily for verified domains |
| DELETE | `/sending-domains/{id}` | channels.manage, all brands | `409` while active sender addresses use it |
| GET / POST | `/sender-identities` | content.read / channels.manage | `?brand_id=` (that brand's and shared ones), `?include_archived=true`; POST `{ from_name, from_email, reply_to?, brand_id \| null }`: the address must be at a sending domain of the organization |
| GET / PATCH | `/sender-identities/{id}` | content.read / channels.manage | PATCH `{ from_name?, from_email?, reply_to? }` |
| POST | `/sender-identities/{id}/archive`, `/restore` | channels.manage | |
| POST | `/email-templates/{id}/test-send` | content.write | `{ sender_identity_id, to: [1..5 addresses] }` → `202 { mode, messages: [{ id, to_address, status }] }`. Only to members of the organization, with sample personalisation and "[Test]" before the subject; the template must have no issues and the sender's domain must be verified |
| GET | `/messages` | channels.manage | `?source_type=test\|campaign\|journey`, `?source_id=`, cursor paging. Status: queued, accepted, delivered, deferred, bounced_soft, bounced_hard, complained, rejected, failed (with `status_reason`) |
| GET | `/messages/{id}` | channels.manage | With its events |
| GET | `/captured-emails`, `/captured-emails/{id}` | content.read | The test inbox (capture mode): emails of the last 7 days with HTML, text and headers |

Added in part 2:

| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | `/sending/policy` | content.read | `{ frequency_cap_count \| null, frequency_cap_days, quiet_hours_start \| null, quiet_hours_end \| null, paused_at, pause_reason, reputation: { window_days, accepted, delivered, bounced_hard, complained, bounce_rate, complaint_rate, limits }, send_tier: { tier, daily_limit, tiers, changed_at, reason } }`. The send tier is set by VEYRA (automatic review or operators), never through `PUT`. Defaults: 3 marketing emails per contact in 7 days, no quiet hours |
| PUT | `/sending/policy` | channels.manage, all brands | `{ frequency_cap_count, frequency_cap_days, quiet_hours_start, quiet_hours_end }` (times `HH:MM`, both or neither). Applies to marketing messages only |
| POST | `/captured-emails/{id}/simulate` | channels.manage | Capture mode only: `{ type: delivered \| deferred \| bounced_soft \| bounced_hard \| complained }` → `{ result }`, processed exactly like a provider's event |
| POST | `/public/webhooks/ses` | none (SNS signature) | Amazon SNS messages (`text/plain` JSON) from `SES_EVENTS_TOPIC_ARN`. The signature (certificate from an `sns.*.amazonaws.com` address), the topic and the age (2 h) are checked, then the event is stored and processed by the worker (`202`). Subscription confirmations are confirmed at the SNS address only. `403` otherwise |

Delivery events: a message becomes `delivered` only from the provider's delivery event; a hard bounce or complaint is never replaced by a weaker status. Hard bounces and complaints add a suppression (`hard_bounce`, `complaint`, with `source_ref: message:{id}`) as the event is processed. When, over 7 days and at least 100 accepted emails, hard bounces pass 5% or complaints 0.3%, marketing sending pauses until an operator resumes it.

A domain is **verified** when DKIM (`TXT {selector}._domainkey.{domain}`) and the return path (`MX` and SPF `TXT` on `bounce.{domain}`, pointing at Amazon SES in the hosting region) are published. DMARC (`TXT _dmarc.{domain}`) is reported; mailbox providers expect it for bulk email and campaign readiness (3c) will require it. Records that disappear turn a verified domain to `failed`.

### Campaigns (Phase 3 slice 3c part 1, built)
| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | `/campaigns` | campaigns.read | `?status=`, `?brand_id=`, `?include_archived=true`; only brands the caller can access |
| POST | `/campaigns` | campaigns.write | `{ name, brand_id, template_id? }` → 201 draft with a copy of the template (same brand) or the brand's starter email |
| GET | `/campaigns/{id}` | campaigns.read | With `document`, content `issues`, `audience_names`, `reviews`, `exclusions`, `exclusion_labels` and the organization's `settings` |
| PATCH | `/campaigns/{id}` | campaigns.write | `{ name?, objective?, sender_identity_id?, subject?, preheader?, document?, audience?: { include_lists, include_segments, exclude_lists, exclude_segments }, utm?: { source, medium, campaign } \| null, track_clicks? (default true), track_opens? (default false), send_time?: organization \| contact_local, scheduled_at? \| null, ab_test?: { subject_b, preheader_b?, test_percent (10–50), metric: opens \| clicks, wait_hours (1–72) } \| null, version? }`. With `ab_test` (Phase 7, CMP-09), `test_percent` of the audience is split evenly between subject A and B, and after `wait_hours` the subject with the higher open or click rate (over delivered) goes to the rest; a tie or no data keeps A; under 100 recipients no test runs. `contact_local` needs `scheduled_at` and starts when that clock time reaches UTC+14 (part 2). Drafts only (in review returns to draft); clears any approval; `409` on a stale `version` |
| POST | `/campaigns/{id}/duplicate`, `/archive`, `/restore` | campaigns.write | Archive only drafts and finished campaigns |
| GET | `/campaigns/{id}/readiness` | campaigns.read | `{ ready, blocking[], warnings[] (code, message, step), audience: { included, eligible, excluded, exclusions }, confirm_threshold, requires_typed_count, approval_required }` |
| POST | `/campaigns/{id}/test-send` | campaigns.write | `{ to: [1..10 addresses] }` → `202 { mode, messages }`. Any address; suppression still applies |
| POST | `/campaigns/{id}/submit`, `/approve` | campaigns.write / campaigns.approve | `{ comment? }`. The submitter cannot approve (`403`) |
| POST | `/campaigns/{id}/reject` | campaigns.approve | `{ comment }` (required); back to draft |
| POST | `/campaigns/{id}/withdraw` | campaigns.write | In review → draft |
| POST | `/campaigns/{id}/launch` | campaigns.send | `{ confirm_count?, version? }`. `422` with the blocking items when not ready, or `confirm_count` required (`Type N to confirm`) from the threshold. Scheduled, or sending at once |
| POST | `/campaigns/{id}/unschedule`, `/pause`, `/resume`, `/cancel` | campaigns.send | `409 invalid_state_transition` when the status does not allow it |
| GET | `/campaigns/{id}/recipients` | campaigns.read | `?status=pending\|held\|queued\|excluded\|skipped` (held: waiting for the A/B winner); each row has `variant` (a, b, rest or null), `?cursor=` (contact id), `limit` ≤ 100. Excluded and skipped rows have a `reason` |
| GET / PUT | `/campaign-settings` | campaigns.read / campaigns.approve, all brands | `{ approval_required, confirm_threshold }` (default false, 10000) |
| POST | `/public/unsubscribe/view` | none (signed token) | `{ token }` → `{ organization, brand, email (masked), unsubscribed, preferences_url }` |
| POST | `/public/unsubscribe` | none (signed token) | `{ token }`: the person confirms on the unsubscribe page |
| POST | `/public/unsubscribe/one-click?token=` | none (signed token) | RFC 8058: mail clients post `List-Unsubscribe=One-Click` (any body accepted) |
| GET | `/campaigns/{id}/report` | campaigns.read | 3d: `{ campaign, counts (recipients, excluded, queued, sent, delivered, deferred, bounced_hard, bounced_soft, complained, rejected, failed, unsubscribed, opened?, clicked?, clicks?), rates (delivery, bounce, complaint, unsubscribe, open?, click?, click_to_open?), exclusions, by_day[], by_domain[], by_link[], ab, computed_at, metrics }`. `ab` (null without a test): `{ test, subject_a, decide_at, winner, decided_at, result: { a, b, reason }, live }`, where `live` has each group's sent, delivered, opened, clicked and rate until the winner is chosen. `metrics` is the metric catalogue (label, formula, caveat). Engagement metrics are null when that tracking was off; rates are null when the denominator is 0 |
| GET | `/campaigns/{id}/report.csv` | campaigns.read | The same as CSV (attachment) |
| GET, HEAD | `/public/r/{token}` | none (signed token) | Tracked link (part 2): `302` to the link's stored address (`Cache-Control: no-store`, `Referrer-Policy: no-referrer`); `404` text page for a token that is not valid. 300 a minute per IP |
| GET | `/public/o/{token}` | none (signed token) | Open pixel (part 2): always a 1×1 GIF; records the first open when the token is valid |
| GET / PUT | `/sending/policy` | content.read / channels.manage, all brands | Part 2 adds `max_per_hour` (100 to 1,000,000 or null; left out: unchanged) |

Exclusion reasons: `excluded_audience`, `no_email`, `unsubscribed`, `no_consent`, `suppressed_{hard_bounce|complaint|unsubscribe_all|manual|legal|imported}`, `frequency_cap`, `duplicate_address`; skipped: `cancelled`, `address_changed`, `render_failed`, `campaign_failed`, or an eligibility reason when consent or suppression changed after the snapshot.
| POST | `/campaigns/{id}/check-links` | campaigns.read | Body `{ fresh? }`. Checks the content's web links (at most 50) and returns each `{ url, result (ok, broken, unverified), status, final_url, error, checked_at, message }`; results are reused for 24 hours unless `fresh`. Broken links appear as the readiness warning `broken_links` |

### Campaigns and messaging (design, still to build)
| Method | Path | Notes |
|---|---|---|
| GET/POST/PATCH | `/campaigns`, `/campaigns/{id}` | |
| POST | `/campaigns/{id}/duplicate`, `/test-send`, `/readiness`, `/submit-for-review`, `/approve`, `/reject`, `/schedule`, `/send-now`, `/pause`, `/resume`, `/cancel`, `/archive` | State transitions validated by domain; `schedule`/`send-now` require `Idempotency-Key` and the `expected_recipient_count` echo for large sends |
| GET | `/campaigns/{id}/report`, `/campaigns/{id}/recipients`, `/campaigns/{id}/links` | |
| GET/POST | `/sending-domains`, `POST /sending-domains/{id}/verify`, `/sender-identities` | |
| GET/POST/PATCH | `/channels` (connections) | [channels.manage] |
| POST | `/webhooks/providers/{provider}/{connection_id}` | Provider callbacks; signature verified; stored then processed |
| GET | `/campaigns/{id}/report`, `/campaigns/{id}/links` | Phase 3d (report and link clicks) |

### Journeys (Phase 4 slice 4a, built)

The definition's shape is in `apps/api/src/modules/journeys/domain/definition.ts` (ARCHITECTURE.md §32).

| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | `/journeys` | journeys.read | `?status=draft\|active\|paused\|archived` (default: all but archived), `?brand_id=`. Each with `published_version` (number) and `active_runs` |
| POST | `/journeys` | journeys.write | `{ name, brand_id, description? }` → `201` draft with an empty definition. At most 1,000 journeys that are not archived |
| GET | `/journeys/{id}` | journeys.read | The journey with `draft`, structural `issues`, `published_version { id, number, published_at }` and `active_runs` |
| PATCH | `/journeys/{id}` | journeys.write | `{ name?, description?, draft?, version? }`. A draft that does not match the schema → `422` with the paths; a stale `version` → `409`; archived → `409 invalid_state_transition` |
| POST | `/journeys/{id}/validate` | journeys.read | `{ issues: [{ node_id, path, message }] }`, including missing or foreign tags, lists, segments, forms, campaigns, templates and senders |
| POST | `/journeys/{id}/publish` | journeys.publish | New immutable version with the emails' content copied in; status becomes `active` (a paused journey stays paused). Any issue → `422` |
| POST | `/journeys/{id}/pause`, `/resume`, `/archive` | journeys.publish | Pause only when active, resume only when paused; archive only a draft or paused journey (its runs end as cancelled) |
| GET | `/journeys/{id}/versions` | journeys.read | Newest first, with `definition` and `active_runs` per version |
| GET | `/journeys/{id}/runs` | journeys.read | `?status=`, `?contact_id=`, `?limit=` (≤ 500): runs with contact email, version, status, current step, `wake_at`, `end_reason` |
| GET | `/journey-runs/{id}` | journeys.read | Trace: the run with every step (`seq, node_id, node_type, outcome, reason, next_node, message_id, attempt, occurred_at`) and the event it waits for, if any |
| POST | `/journey-runs/{id}/cancel` | journeys.publish | Ends a run in progress as cancelled; a run that already ended → `409` |

| POST | `/journey-runs/{id}/retry` | journeys.publish | Restarts a failed run at the step that failed; not failed, or the contact is in the journey again → `409` |
| GET | `/journeys/{id}/stats` | journeys.read | `?version=` (default: published): `{ totals: { entered, active, waiting, completed, goal_reached, exited, failed, cancelled }, failure_rate, nodes: { <id>: { now, passed, skipped, failed } } }` |
| POST | `/journeys/{id}/migrate` | journeys.publish | Moves runs in progress on older versions to the published one where their step exists with the same type: `{ moved, kept, version }`. Not published → `409` |
| POST | `/journeys/{id}/test-run` | journeys.write | `{ contact_id, events?: "happen" \| "time_out", send_emails? }`: follows the saved draft for the contact without changing anything: `{ outcome, steps, emails, sent_to, message_ids }`. Emails go only to the caller's own address. A draft with structural issues → `422` |

Triggers also include `{ type: "custom_event", event }` and `{ type: "date", field: "created_at" | "custom:<key>", match: "anniversary" | "on_date", offset_days, time }`; steps include `{ type: "notify", member_ids, subject, message }`; a wait for an event may be `{ type: "custom_event", event }` (4d).

| GET | `/journey-playbooks` | journeys.read | The five playbooks: `key, name, description, needs` (form, tag, segment) and the names of their emails |
| POST | `/journeys` with `playbook` | journeys.write and content.write | `playbook: { key, sender_identity_id, form_id?, tag_id?, segment_id? }`: creates the playbook's emails as templates of the brand and the journey with a draft that uses them. What the playbook needs and is missing → `422` |
| GET | `/journeys/{id}/report` | journeys.read | `?days=7\|30\|90` (default 30): for contacts who entered in the period, `outcome`, `conversion_rate`, `by_day`, `steps` (reached, done, skipped, failed per step of the published version) and `emails` (sent, delivered, bounced, complained, opened, clicked and rates per email step) |

### Webhooks (Phase 3 slice 3d part 2, built)

All need `developers.manage` on all brands.

| Method | Path | Notes |
|---|---|---|
| GET | `/webhook-event-types` | Event types an endpoint can subscribe to |
| GET/POST | `/webhook-endpoints` | List; create (`url`, `description`, `event_types[]`); the answer carries `secret` once |
| GET/PATCH/DELETE | `/webhook-endpoints/{id}` | PATCH `url`, `description`, `event_types`, `status` (`active`, `disabled`), with `version` |
| POST | `/webhook-endpoints/{id}/rotate-secret` | New secret, returned once; the old one stops working at once |
| POST | `/webhook-endpoints/{id}/test` | Sends a `webhook.test` event now and returns the delivery |
| GET | `/webhook-endpoints/{id}/deliveries` | Delivery log (cursor; filter `status`) |
| GET | `/webhook-deliveries/{id}` | One delivery with its body |
| POST | `/webhook-deliveries/{id}/replay` | Sends it again now |

### Home (Phase 3 slice 3d part 3, built)

| Method | Path | Notes |
|---|---|---|
| GET | `/home/attention` | Needs-attention items: `key`, `rule`, `severity` (critical, warning, info), `title`, `detail`, `action` { label, href }; only those the caller's permissions and brands allow |
| GET | `/home/kpis?days=7\|30\|90` | KPI strip (default 30 days): each `key`, `label`, `value`, `previous` (the period before), `format` (count, rate), `definition`, `available` |
| GET | `/home/upcoming` | `scheduled` (next 10) and `in_review` campaigns of the caller's brands, with brand names |

### Landing pages (Phase 5 slice 5a, built)

Permissions: `forms.read` to read, `forms.write` to change and publish. Pages belong to a brand; members without access to it get 404.

| Method | Path | Notes |
|---|---|---|
| GET | `/landing-pages` | `?brand_id=`, `?include_archived=true`; each with `status` (draft, published, unpublished, archived), `has_changes`, `issue_count` and `public_url` |
| POST | `/landing-pages` | `{ name, brand_id, slug?, title? }` → 201. Starts from the brand's starter page; the address (`slug`) comes from the name unless given; `409` (field `slug`) when another live page of the organization uses it. At most 500 pages |
| GET / PATCH | `/landing-pages/{id}` | GET includes `document`, `issues: [{ path, message }]` and `published_version`. PATCH `{ name?, slug?, title? (≤ 70), description? (≤ 300), og_image_file_id?, canonical_url? (https), noindex?, document?, version? }`; `409` on a stale `version`. Saving with issues is allowed |
| POST | `/landing-pages/{id}/publish` | Renders the working copy and makes it live as a new version; `422` with the issues as `details` while there are any |
| POST | `/landing-pages/{id}/unpublish`, `/archive`, `/restore` | Offline (versions kept), archived (frees the address), back as offline |
| GET | `/landing-pages/{id}/versions` | Published versions, newest first, with `live` |
| POST | `/landing-pages/{id}/versions/{versionId}/restore` | Copies the version's content and search fields into the working copy (not published) |
| GET | `/landing-pages/{id}/report?days=7\|30\|90` | `totals` { views, visitors, submissions, conversion_rate }, `by_day`, top 10 `sources` and the `definitions` of each number; days in the organization's time zone |
| POST | `/landing-page-preview` | `{ brand_id, document }` → `{ html, issues }`; nothing is stored |
| GET | `/public/pages/{organization slug}/{page slug}` | Public, no credentials. The live version: `title`, `description`, `og_image_url`, `canonical_url`, `noindex`, `html` (rendered and sanitised), `forms` (public keys), `brand_name`, `url`, `id`. `404` when there is no live page |
| POST | `/public/pages/{organization slug}/{page slug}/view` | Public. `{ referrer?, utm_source? }` → 204. Sent by the live page in the visitor's browser; counted without cookies; crawlers and link previews are ignored |

### Asset library (Phase 6; read `content.read`, change `assets.write`)
| Method | Path | Notes |
|---|---|---|
| GET / POST | `/asset-folders` | POST `{ name, brand_id (null = shared, needs all brands), parent_id? }` → 201; a child is in its parent's brand; at most 4 levels; `409` on a name already used among its siblings |
| PATCH / DELETE | `/asset-folders/{id}` | PATCH `{ name }`. DELETE only when the folder is empty (`409` otherwise) |
| GET | `/assets` | `?limit (≤ 100)&cursor&brand_id&folder_id (id or "none")&q&tag&kind (image\|document)`. Every uploaded asset file the caller's brands can see, newest first, with `name`, `alt_text`, `tags`, `folder_id`, `width`, `height`, `in_library` |
| GET | `/assets/{file id}` | Adds `used_in: [{ type: email_template \| saved_section \| landing_page \| brand_kit \| campaign, id, name }]` |
| POST | `/assets/{file id}/register` | `{ folder_id? }`. Adds an uploaded file to the library (name from the file name, image size read from the file's header). Safe to repeat; the web app calls it after every asset upload |
| PATCH | `/assets/{file id}` | `{ name?, alt_text?, tags?, folder_id? }`. Tags are lower-cased and de-duplicated |
| DELETE | `/assets/{file id}` | `409` with one detail per place that uses the file; otherwise the file is deleted |

### Analytics (Phase 7; `analytics.read`)
| Method | Path | Notes |
|---|---|---|
| GET | `/analytics/overview` | `?days=7\|30\|90 (default 30)&brand_id`. `email.current` and `email.previous` { sent, delivered, opened, clicked, unsubscribed, bounced, complained }, `by_day` (organization time zone), `campaigns` and `journeys` (top 25 by volume, with the same counts), `definitions`. Marketing emails of the caller's brands only |
| GET | `/analytics/health` | The last 30 days: `signs` [{ key, label, value, status (good\|watch\|poor\|not_enough_data), target, advice }] and `score` (0–100, or null without enough data) |

### Conversions (Phase 7; record `conversions.write`, read `analytics.read`)
| Method | Path | Notes |
|---|---|---|
| POST | `/conversions` | `{ source (e.g. veyra-sales, shop), external_id, name (e.g. deal.won, purchase), value?, currency? (ISO 4217, with value), occurred_at? (within the last year), contact? { id?, email?, external_id? } }` → 201, or 200 with the first record when `source` + `external_id` was already recorded. Returns `contact_id` only to keys with `contacts.read`, and `brand_id`, `first_touch` and `last_touch` ({ type, id } or null) only with `analytics.read`, so a write-only key cannot test whether an address is a contact. 600 a minute |
| GET | `/conversions` | Newest first, cursor paginated |
| GET | `/analytics/revenue` | `?days=7\|30\|90`. `conversions`, `attributed`, `values` per currency, `last_touch` and `first_touch` (campaigns and journeys credited, with conversions and value per currency), `window_days` |

### Writing assist (Phase 6, AI-01; status `content.read`, suggestions `content.write`)
| Method | Path | Notes |
|---|---|---|
| GET | `/assist/status` | `{ available, tasks }`. `available` is false unless the installation has an AI provider switched on |
| POST | `/assist/suggestions` | `{ task (rewrite\|shorten\|subject_lines\|sms\|social), text (≤ 5,000), brand_id, tone? (friendly\|professional\|playful\|urgent), language? }` → `{ suggestions (≤ 3), message? }`. `503` when switched off or the provider fails; 20 a minute. Only the text, brand name and task are sent to the provider |

### SMS and WhatsApp templates (Phase 6; read `content.read`, change and test `content.write`)
| Method | Path | Notes |
|---|---|---|
| GET / POST | `/text-templates` | GET `?channel (sms\|whatsapp)&brand_id&archived=true`. POST `{ brand_id, channel, name, body?, whatsapp_category? (marketing\|utility, WhatsApp only), language? (en, pt_BR …) }` → 201. Names are unique per brand and channel |
| GET / PATCH | `/text-templates/{id}` | Adds `issues`, `text` (rendered with sample values) and `length` `{ encoding: gsm7\|ucs2, units, parts, remaining }`. PATCH `{ name?, body?, whatsapp_category?, language?, version? }` |
| POST | `/text-templates/{id}/archive`, `/restore` | |
| POST | `/text-templates/{id}/test-send` | `{ to_phone }` in E.164. `422` while the template has issues. Kept in the test inbox (`delivered: false`); at most 50 an hour per organization |
| POST | `/text-preview` | `{ brand_id, channel, body }` → `{ issues, text, length }`; nothing is stored |
| GET | `/captured-texts` | Test texts of the last 7 days, newest first, cursor paginated |

### Social posts (Phase 6, SOC-01; read `social.read`, write `social.write`, approve `social.publish`)
| Method | Path | Notes |
|---|---|---|
| GET | `/social-networks` | Each network's `key`, `label`, `maxChars`, `maxImages`, `needsImage` |
| POST | `/social-networks/count` | `{ body, link_url? }` → characters per network as each network counts them (X: every link counts 23) |
| GET / POST | `/social-posts` | GET `?from&to&brand_id&status` (with `from` and `to`: posts in that window plus unscheduled ones; archived only with `status=archived`). POST `{ brand_id, networks (1–4 of linkedin, facebook, instagram, x), body?, media_file_ids? (uploaded asset images of the brand or shared), link_url? (https), scheduled_at? (future) }` → 201 |
| GET / PATCH | `/social-posts/{id}` | GET adds `issues` (what stops review). PATCH any of the POST fields except `brand_id`, plus `version` (`409` when stale). Editing a post in review or approved moves it back to draft; `409` while archived |
| POST | `/social-posts/{id}/submit` | Draft → in review; `422` with the issues while it breaks a network's rules |
| POST | `/social-posts/{id}/approve` | In review → approved; `403` for the person who sent it for review |
| POST | `/social-posts/{id}/request-changes` | `{ note }`. In review → draft with the note |
| POST | `/social-posts/{id}/archive`, `/restore` | Restore returns it as a draft |

| GET | `/social-connections` | Each network's `status` (`connected`, `disconnected`, `not_configured`), `provider` and a plain message. With no provider adapter installed every network is `not_configured` |
| POST | `/social-posts/{id}/schedule` | `social.publish`. Approved post with a future `scheduled_at` → `publish_status: scheduled`; `409 provider_not_connected` when any of its networks is not connected. The post is locked until unscheduled or published |
| POST | `/social-posts/{id}/unschedule` | Back to approved, unlocked |
| GET | `/social-posts/{id}/publications` | Per network: `status` (scheduled, publishing, published, failed), `provider_post_id`, `provider_url`, `error_code`, `error_message`, `attempts`, `published_at` |

A network is `published` only when its provider confirms with a post ID. The post's `publish_status` is `scheduled`, `publishing`, `published`, `partially_published` or `failed`. No provider adapter ships yet, so nothing is posted.

### Channels (launch readiness)
| Method | Path | Notes |
|---|---|---|
| GET | `/channels` | Email, each social network, SMS and WhatsApp with `status` (`available`, `connected`, `disconnected`, `not_configured`) and a message. Read by any member |

### Custom page domains (Phase 5c; read `forms.read`, change `channels.manage`)
| Method | Path | Notes |
|---|---|---|
| GET / POST | `/page-domains` | POST `{ hostname }` → 201 with `records` (a TXT at `_veyra-pages.<host>` and a CNAME to the pages host). A subdomain is required; the app's and pages' own hosts are refused; `409` when already added |
| GET / DELETE | `/page-domains/{id}` | DELETE moves the domain's pages back to the platform address |
| POST | `/page-domains/{id}/verify` | Looks up the TXT record: `status: verified`, or `last_error` saying what was found. `409` when another organization has verified the host |
| GET | `/public/hosts/{host}/pages/{page slug}` | Public. Like `/public/pages/…`, for a page on a verified custom domain (used by the web app's proxy) |

`PATCH /landing-pages/{id}` also takes `domain_id` (a verified domain, or null). Page responses include `domain_id`, and `public_url` is on the domain when one is set. Public page responses include `org` (the organization's slug). Forms accept submissions from the organization's verified page domains and from the pages host without listing them as embed sites.

Forms (5c): fields take `step` (0-based, in order, no gaps, at most 10 steps) and `show_if: { field, values }` (an earlier choice field that is always shown; for a single checkbox, `"true"` or `"false"`); email, phone and hidden fields cannot be conditional. `definition.step_titles` gives one title per step (empty for none). A field whose condition is not met is ignored on submit.

### Website tracking (Phase 5b; permission `developers.manage`)
| Method | Path | Notes |
|---|---|---|
| GET / POST | `/tracking-sites` | POST `{ name, allowed_origins: ["https://www.example.com"], consent_mode?: opt_in \| opt_out }` → 201 with `public_key`. Addresses are reduced to scheme and host; `422` per address otherwise; `409` on a taken name |
| GET / PATCH / DELETE | `/tracking-sites/{id}` | PATCH `{ name?, allowed_origins?, consent_mode?, status?: active \| disabled }` |
| POST (and OPTIONS) | `/public/collect/{public key}` | Public, used by `/t.js`. `{ anonymous_id, consent?: "granted", events: [{ type: "page_view", url, title?, referrer? } \| { type: "event", name, properties? }] }` (1–20) → 204. Only from the site's own addresses (CORS and a server check, `403` otherwise); opt-in sites need `consent: "granted"`; nothing is recorded when the browser sends `Sec-GPC: 1`. Page views become `web.page_viewed` with `path`, `title`, the referring host and UTM tags (never the query string); custom names follow the `/track` rules |

`POST /public/forms/{key}/submit` also takes `anonymous_id` (the snippet's visitor id, sent by `embed.js`): the visitor's events are attributed to the contact.

### Analytics, Home, integrations
| Method | Path |
|---|---|
| GET | `/analytics/overview`, `/analytics/campaigns`, `/analytics/audience`, `/analytics/journeys`, `/analytics/forms`, `/metric-definitions` |
| GET/POST | `/saved-reports` (P1) |
| GET/POST | `/app-connections` (VEYRA Sales, P2) |
| POST | `/inbound/veyra/{app}` | Signed ecosystem events |
| GET | `/jobs/{id}`, `/search?q=` |

## 3. Example: create or update a contact with consent

```http
POST /v1/contacts?upsert=true
Authorization: Bearer vm_live_…
Idempotency-Key: 6b1e…
Content-Type: application/json

{
  "email": "ana@example.de",
  "first_name": "Ana",
  "country": "DE",
  "locale": "de-DE",
  "time_zone": "Europe/Berlin",
  "attributes": { "plan_interest": "pro" },
  "consents": [
    { "channel": "email", "topic": "newsletter", "status": "granted",
      "basis": "consent", "source": "api", "evidence": { "text": "Yes, send me the newsletter", "captured_at": "2026-12-17T09:30:00Z" } }
  ]
}
```

```json
{ "data": { "id": "0193f3c2-…", "email": "ana@example.de", "created": true, "marketable": { "email": true } },
  "meta": { "request_id": "req_01…" } }
```

## 4. Webhooks

**Outbound** (to customer endpoints; built in Phase 3 slice 3d part 2): a `POST` of the event in the ecosystem envelope ([EVENT_CATALOG.md](../integration-contracts/EVENT_CATALOG.md)) with headers `veyra-webhook-id`, `veyra-event-id`, `veyra-event-type`, `veyra-timestamp` and `veyra-signature: t=<unix>,v1=<hex HMAC-SHA256 of "<t>.<body>">` (secret per endpoint). Receivers check the signature against the raw body, reject a timestamp more than 5 minutes old, dedupe on `veyra-event-id` (delivery is at least once) and answer 2xx within 10 seconds. Retries after 1, 5, 15, 60, 180, 360 and then every 720 minutes for 72 hours; an endpoint with no successful delivery in 72 hours is switched off (alerts to staff come with notifications); delivery log 30 days; manual replay. Endpoints must be public `https` addresses; redirects are not followed.

Verifying in Node:

```ts
const [t, v1] = header.split(",").map((p) => p.split("=")[1]);
const expected = createHmac("sha256", secret).update(`${t}.${rawBody}`).digest("hex");
const valid = timingSafeEqual(Buffer.from(v1), Buffer.from(expected)) && Math.abs(Date.now() / 1000 - Number(t)) < 300;
```

**Inbound provider webhooks:** verified with the provider's mechanism (SNS signature for SES, HMAC for others), stored raw in `inbound_webhooks` before any processing, processed by idempotent jobs keyed on provider event id, retained 14 days.

**Inbound VEYRA events:** same signature scheme with a per-connection secret; deduped on `event_id`.
