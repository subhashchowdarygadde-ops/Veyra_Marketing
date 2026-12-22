# Database Architecture

PostgreSQL 16 is the system of record ([ADR-0002](../decisions/ADR-0002-technology-stack.md)). This document is the Phase 0 logical design; tables are created phase by phase, only when a feature needs them [§26]. Migrations are plain SQL in `database/migrations/NNNN_name.{up,down}.sql`.

## 1. Conventions

| Topic | Rule |
|---|---|
| Ids | `uuid` primary keys, UUIDv7 generated in the app (time-ordered, index-friendly) |
| Tenant | `organization_id uuid not null` on every tenant table; FK to `organizations`; leading column of composite indexes; RLS policy `tenant_isolation` with `FORCE ROW LEVEL SECURITY` |
| Timestamps | `timestamptz`, stored UTC; `created_at`, `updated_at` (trigger), `deleted_at` only where soft delete is a product feature (campaigns archive, assets trash) |
| Text | UTF-8; `text` with `CHECK (char_length(...) <= n)` instead of `varchar(n)` |
| Enums | `text` + `CHECK` constraint (easier to evolve than PG enums); domain owns the list |
| Money | `numeric(19,4)` + `currency char(3)` (ISO 4217); never float |
| Optimistic locking | `version int` on editable aggregates (campaigns, journeys, segments, content) |
| JSONB | Only for documents (content, journey definitions, segment rules) and custom attribute values; always schema-validated in the app |
| Naming | snake_case plural tables, `<table>_<cols>_idx`, `<table>_<cols>_key` |
| Partitioning | Monthly range on `occurred_at`/`created_at` for high-volume tables, marked **(P)** |
| Brand scope | Brand-scoped tables have `brand_id uuid not null` (FK `brands`, composite FK with `organization_id` so a brand can never point to another org), indexed `(organization_id, brand_id, …)`. Lists, segments and assets have nullable `brand_id` (null = shared) |
| Region | `organizations.data_region` (default `ap-south-1`); no region-specific columns or values elsewhere |

## 2. Entity-relationship overview

```mermaid
erDiagram
  organizations ||--o{ memberships : has
  users ||--o{ memberships : joins
  memberships }o--o{ roles : "assigned"
  organizations ||--o{ brands : has
  organizations ||--o{ contacts : owns
  contacts ||--o{ contact_identifiers : "identified by"
  contacts ||--o{ consent_records : "consents (ledger)"
  contacts ||--o{ contact_subscriptions : "current state"
  contacts ||--o{ contact_tags : tagged
  tags ||--o{ contact_tags : ""
  contacts ||--o{ list_memberships : ""
  lists ||--o{ list_memberships : ""
  contacts }o--o| accounts : "works at"
  segments ||--o{ segment_versions : ""
  segments ||--o{ segment_memberships : ""
  contacts ||--o{ segment_memberships : ""
  contacts ||--o{ contact_events : "timeline (P)"
  campaigns ||--o{ campaign_versions : ""
  campaigns ||--o{ campaign_audiences : "include/exclude"
  campaign_audiences }o--o| segments : ""
  campaign_audiences }o--o| lists : ""
  campaigns ||--o{ campaign_recipients : "snapshot (P)"
  campaign_versions }o--|| content_versions : renders
  content_documents ||--o{ content_versions : ""
  messages }o--|| contacts : to
  messages ||--o{ message_events : "lifecycle (P)"
  campaign_recipients |o--o| messages : ""
  journeys ||--o{ journey_versions : ""
  journey_versions ||--o{ journey_runs : ""
  contacts ||--o{ journey_runs : ""
  journey_runs ||--o{ journey_run_steps : "log (P)"
  journey_run_steps |o--o| messages : ""
  forms ||--o{ form_versions : ""
  forms ||--o{ form_submissions : ""
  form_submissions }o--o| contacts : ""
  landing_pages ||--o{ landing_page_versions : ""
  sending_domains ||--o{ sender_identities : ""
  organizations ||--o{ suppressions : ""
  messages ||--o{ tracked_links : ""
  contacts ||--o{ attribution_touchpoints : ""
  conversions }o--|| contacts : ""
```

## 3. Entity definitions by module

Columns shown are the essential ones; every tenant table also has `organization_id`, `created_at`, `updated_at` unless noted.

### Platform foundation (`identity`, `organization`, `platform`) — implemented in `database/migrations/0001_platform.up.sql`

| Table | Key columns | Notes |
|---|---|---|
| `users` (global) | id, email (citext, unique), name, password_hash (Argon2id), email_verified_at, locale, time_zone, status, failed_login_count, locked_until, identity_provider, external_subject | Global: a person can belong to many orgs. Hub later becomes source of truth (`external_subject`). Credentials live on the user row (one local credential per user). |
| `user_tokens` (global) | user_id, purpose (email_verification, password_reset), token_hash, expires_at, used_at | Only SHA-256 hashes of tokens are stored |
| `mfa_factors` (global) | user_id, secret_ciphertext (AES-256-GCM), confirmed_at, last_used_step, recovery_code_hashes[] | Replay protection via `last_used_step`; KMS-wrapped key in AWS |
| `sessions` (global) | id, token_hash, user_id, active_org_id, mfa_pending, ip, user_agent, created_at, last_seen_at, expires_at, revoked_at | Absolute and idle expiry enforced by the API |
| `organizations` | id, slug, legal_name, display_name, country (ISO 3166-1), default_locale (BCP 47), time_zone (IANA), currency (ISO 4217), postal_address jsonb, data_region, plan_code, status | No country, currency or time-zone defaults; `data_region` is set from the cell's `AWS_REGION` at onboarding |
| `brands` | name, slug, is_default, legal_footer_text, footer_address jsonb, archived_at | `UNIQUE (organization_id, id)` is the target of every brand composite key; one default per org (partial unique index); the default cannot be archived; unique active name |
| `roles`, `role_permissions` | role: name, description, system_key; permission code | 7 system roles created at onboarding; custom roles hold only permissions their creator has |
| `organization_members` | user_id, role_id, brand_access (`all` / `selected`), status, joined_at | unique (org, user) |
| `member_brands` | (member_id, brand_id) | Brand access for members limited to some brands; composite FKs to `organization_members` and `brands` |
| `invitations`, `invitation_brands` | email, role_id, brand_access, token_hash, expires_at, accepted_at, revoked_at | One open invitation per email |
| `audit_logs` | brand_id, actor_type, actor_id, action, subject_type, subject_id, changes jsonb (redacted), request_id, ip, occurred_at | Append-only: UPDATE and DELETE revoked from the app role |
| `api_keys`, `api_key_brands` | name, prefix, key_hash, permissions[], brand_access, created_by, last_used_at, expires_at, revoked_at | Secret shown once; only its SHA-256 hash is stored |
| `entitlements` | plan_code, limits jsonb | Created at onboarding from the plan (`trial` = Pro limits) |
| `usage_counters` | (meter, period_start, value) | Monthly meters (UTC calendar month) |
| `files` | brand_id (nullable = shared), purpose, storage_key, filename, mime_type, size_bytes, sha256, status (pending, uploaded, deleted) | Binary in object storage only; composite brand FK |
| `outbox_events`, `outbox_consumptions` | event_type, event_version, subject, actor, correlation_id, payload, published_at, attempts, last_error | Events validated against the catalogue before insert; relay built in Phase 3 |
| `idempotency_keys` | key, principal_id, request_hash, response_body, created_at | Purged after 24 hours by the worker |

**Cross-tenant functions** (`SECURITY DEFINER`, each for one purpose, executable only by the app role): `app_user_memberships`, `app_find_invitation`, `app_find_api_key`, `app_touch_api_key`, `app_slug_taken`, `app_pending_outbox`, `app_purge_expired_idempotency`.

**Roles.** The migration owner is a normal role (not a superuser, as on RDS). Because RLS is *forced*, the owner gets an explicit `owner_access` policy on each tenant table so the definer functions above work; the app role (`veyra_marketing_app`, `NOBYPASSRLS`) gets only the `tenant_isolation` policy. The Graphile Worker schema is installed by the owner, and the app role gets an `app_access` policy on its private tables (job queue rows are not tenant data).

### Audience and consent as built — `database/migrations/0002_audience.up.sql` (Phase 2, slice 2a)

| Table | Owner module | Key columns | Notes |
|---|---|---|---|
| `contacts` | audience | first_name, last_name, company_name, job_title, primary_email (citext), primary_phone (E.164 check), external_id, country (ISO 3166-1), region, city, locale, time_zone, audience_type, lifecycle_stage, source, source_ref, acquired_at, attributes jsonb, last_activity_at, version, created_by | At least one of email, phone or external id (check). Trigram indexes on email, full name and company; keyset index `(org, created_at desc, id desc)` |
| `contact_identifiers` | audience | contact_id, type (email, phone, external_id), value_normalised, is_primary, verified_at | `UNIQUE (org, type, value_normalised)` is what de-duplication relies on. Anonymous ids and VEYRA Sales ids arrive with tracking (2d) and the Sales integration (Phase 7) |
| `custom_field_definitions` | audience | key (`^[a-z][a-z0-9_]{0,49}$`), label, description, data_type (text, number, date, datetime, boolean, url, single_select, multi_select), options jsonb, segmentable, archived_at | Max 200 per org. Key and type never change; values live in `contacts.attributes` |
| `tags`, `contact_tags` | audience | name, color; (contact_id, tag_id, source, added_at) | Unique `(org, lower(name))` |
| `lists`, `list_memberships` | audience | brand_id (null = shared), name, description, archived_at; (list_id, contact_id, source, added_at) | Composite brand FK; unique active name per org |
| `contact_views` | audience | owner_member_id, name, filters jsonb, shared | Saved contact-list filters |
| `subscription_topics` | consent | brand_id (not null), channel, name, description, default_for_new, archived_at | Composite brand FK; unique active name per brand and channel |
| `consent_records` | consent | contact_id (null after erasure), channel, topic_id (null = whole channel), status, basis (required for opt-in), source, source_ref, evidence jsonb, identifier_hash, actor_type, actor_id, occurred_at | **Append-only**: UPDATE and DELETE revoked from the app role. Erasure sets `contact_id` to null through `ON DELETE SET NULL (contact_id)` |
| `contact_subscriptions` | consent | contact_id, channel, topic_id, status, basis, record_id | Current state; unique `(org, contact, channel, coalesce(topic, zero uuid))` |
| `suppressions` | consent | channel, identifier_hash, identifier_hint (masked), contact_id (nullable), reason, note, source_ref, expires_at, created_by | Unique `(org, channel, identifier_hash)`; an expired row gives way to a new one |

**Hashing.** `identifier_hash = sha256("<org id>:<channel>:<normalised address>")`, so the same address hashes differently in each organization and on each channel. Suppressions and consent proof are matched by this hash and keep working after a contact is erased. Normalisation (shared by both modules, `apps/api/src/shared/identifiers.ts`): email trimmed and lower-cased (no provider-specific rewriting), phone in E.164 (numbers without a country code are refused, never guessed), external ids trimmed.

**Marketable** (email) = has an email address, channel-level status `opted_in`, and no active suppression. VEYRA Marketing is opt-in everywhere by default, so one rule works in every country. The plan gauge `marketable_contacts` counts exactly these.

### Imports, merges and exports as built — `database/migrations/0003_imports_exports.up.sql` (Phase 2, slice 2b)

| Table | Owner module | Key columns | Notes |
|---|---|---|---|
| `imports` | audience | file_id, filename, status (uploaded, queued, running, completed, failed, cancelled), delimiter, columns jsonb, mapping jsonb, options jsonb, consent_attestation jsonb, total_rows, processed_rows, created/updated/skipped/failed/consent_kept counts, error, created_by, queued/started/finished_at | No copy of the rows is kept: the file stays in object storage and the error report is built from it. `processed_rows` makes a retried job resume |
| `import_errors` | audience | import_id, row_number, errors jsonb | At most 10,000 per import; FK `(org, import_id)` cascades |
| `contact_merges` | audience | survivor_id, merged_ids uuid[] (1–10), snapshot jsonb, undo_until, undone_at, created_by | The snapshot holds personal data of the merged contacts: cleared after 30 days by `app_clear_merge_snapshots` (hourly job) and erased with the survivor (cascade) |
| `exports` | audience | kind (contacts, data_subject_access), status (queued, running, completed, failed, expired), filters jsonb, fields text[], contact_id (null after erasure), file_id, row_count, requested_by_type, requested_by, completed_at, expires_at | Files expire after 7 days (`app_expired_exports` + hourly job deletes the object) |

Narrow `SECURITY DEFINER` functions: `app_reassign_consent_records(ids, to)` moves ledger rows between contacts of the **current** organization (merge and undo; the ledger stays append-only otherwise), `app_expired_exports(at, limit)` and `app_clear_merge_snapshots(at)` for the cross-tenant hourly clean-up.

### Segments as built — `database/migrations/0004_segments.up.sql` (Phase 2, slice 2c)

| Table | Owner module | Key columns | Notes |
|---|---|---|---|
| `segments` | segmentation | brand_id (null = shared), name, description, rules jsonb, version, time_based, member_count, refresh_status (pending, refreshing, ready, failed), last_refreshed_at, refresh_error, archived_at, created_by | Composite brand FK; unique active name per org (`segments_org_name_key`) |
| `segment_versions` | segmentation | segment_id, version, rules jsonb, created_by | One row per rules version; PK `(org, segment_id, version)` |
| `segment_memberships` | segmentation | segment_id, contact_id, entered_at | PK `(org, segment_id, contact_id)`; indexes `(org, contact_id)` and `(org, segment_id, entered_at desc, contact_id desc)` for the members page (0007); cascades with the segment and the contact (erasure) |
| `segment_refreshes` | segmentation | segment_id, version, trigger (saved, manual, scheduled), status (completed, failed), entered, exited, member_count, duration_ms, error | Refresh log shown on the segment page |

`app_segments_due(before, limit)` (`SECURITY DEFINER`) returns ids of active segments that are time based or were last refreshed before `before`, across organizations, for the hourly schedule. Rules are compiled to SQL in the application (`segmentation/application/compiler.ts`) with bound values only; custom fields are read with `attributes ->> $key`.

### Tracking as built — `database/migrations/0005_tracking.up.sql` (Phase 2, slice 2d part 1)

| Table | Owner module | Key columns | Notes |
|---|---|---|---|
| `contact_events` | tracking | id, contact_id (null while anonymous), anonymous_id, type, source (api, outbox), source_module, properties jsonb, dedupe_key, occurred_at, received_at | **Partitioned by month** on `occurred_at` (`contact_events_YYYYMM`); PK `(org, occurred_at, id)`; index `(org, contact_id, occurred_at desc, id desc)` for the timeline; unique `(org, dedupe_key, occurred_at)` where set; FK to contacts cascades (erasure). Each partition has its own forced RLS |
| `anonymous_profiles` | tracking | anonymous_id, contact_id, first_seen_at, last_seen_at, linked_at | PK `(org, anonymous_id)`; replaces the planned `identity_links` (one link per anonymous id) |
| `event_definitions` | tracking | name, source, event_count, first_seen_at, last_seen_at | At most 500 tracked names per org |

Functions: `app_ensure_contact_event_partitions(back, ahead)` and `app_drop_old_contact_event_partitions(keep_months)` (hourly maintenance, 13 months kept), and `app_outbox_pending(consumer, since, limit)` that lists outbox events a consumer has not recorded in `outbox_consumptions` (7-day look-back). New index `outbox_events (occurred_at)`.

Not built yet from the design below: `accounts` (P1), `lists.double_opt_in` (with forms, 2d), expression indexes per segmentable custom field (added when the 1M-contact load test shows they are needed).

### Content as built — `database/migrations/0008_content.up.sql` (Phase 3, slice 3a)

| Table | Owner module | Key columns | Notes |
|---|---|---|---|
| `brands.kit` | organization | jsonb | Logo file, colours and font; defaults are filled in by the application |
| `email_templates` | content | brand_id, name, subject, preheader, document jsonb, issue_count, version, archived_at, created_by, updated_by | Name unique per brand among active templates; `version` for optimistic saves; `issue_count` kept so lists show readiness without rendering |
| `saved_sections` | content | brand_id, name, section jsonb, created_by | Name unique per brand |

Both tables have forced row-level security on `organization_id`. `app_find_file(id)` (SECURITY DEFINER) finds a file's organization for the public image route; everything after that runs under row-level security. Content versions, assets and folders from the design below come with campaigns (versions frozen at send) and the Content Studio (Phase 6).

### Messaging as built — `database/migrations/0009_messaging.up.sql` (Phase 3, slice 3b part 1)

| Table | Owner module | Key columns | Notes |
|---|---|---|---|
| `sending_domains` | messaging | domain (citext), status, dkim_selector, dkim_public_key, dkim_private_key (sealed, AES-256-GCM), mail_from_domain, dkim/mail_from/dmarc_status, check_details, provider_status, last_checked_at, verified_at | Unique per organization |
| `sender_identities` | messaging | brand_id (null = shared), sending_domain_id, from_name, from_email, reply_to, archived_at | One active address per brand (or shared) |
| `messages` | messaging | category (marketing, transactional, test), source_type, source_id, contact_id, to_address, sender_identity_id, subject, provider, provider_message_id, status, status_reason, idempotency_key | Unique `(org, idempotency_key)`; unique `(provider, provider_message_id)`. Not partitioned yet: moved to Phase 8 (ARCHITECTURE §31) |
| `message_payloads` | messaging | message_id, from_header, reply_to, subject, html, text, headers | Rendered content of a queued message; deleted when it is sent (or after 7 days) |
| `message_events` | messaging | message_id, type, data, occurred_at | queued, accepted, rejected, failed now; delivery events in part 2 |
| `captured_emails` | messaging | message_id, from_header, to_address, subject, html, text, headers, captured_at | The test inbox; kept 7 days |

All six have forced row-level security. Functions: `app_sending_domains_due(limit)` (domains the hourly check should look at) and `app_messaging_cleanup()` (retention), both SECURITY DEFINER and returning ids or counts only.

### Delivery as built — `database/migrations/0010_delivery.up.sql` (Phase 3, slice 3b part 2)

| Table | Owner module | Key columns | Notes |
|---|---|---|---|
| `sending_policies` | messaging | organization_id (PK), frequency_cap_count, frequency_cap_days, quiet_hours_start/end, paused_at, pause_reason | Created with defaults on first read (3 per 7 days) |
| `send_reputation_daily` | messaging | (organization_id, day), accepted, delivered, bounced_hard, complained | Rolling 7-day sums decide the automatic pause |
| `inbound_webhooks` | messaging | provider, received_at, body, processed_at, result | Store-then-process; no organization (found from the message); kept 30 days |
| `message_events.dedupe_key` | messaging | `{webhook}:{type}` | Unique per message: redelivered webhooks are recorded once |

### Campaigns as built — `database/migrations/0011_campaigns.up.sql` (Phase 3, slice 3c part 1)

| Table | Owner module | Key columns | Notes |
|---|---|---|---|
| `campaign_settings` | campaigns | organization_id (PK), approval_required, confirm_threshold | Created with defaults on first read (no approvals, 10,000) |
| `campaigns` | campaigns | brand_id, name, status, sender_identity_id, subject, preheader, document, template_id, audience jsonb, utm jsonb, scheduled_at, approval_status, content_version, tested_version, recipient_count, excluded_count, exclusions jsonb, queued_count, version | The content is the campaign's own copy |
| `campaign_recipients` | campaigns | (campaign_id, contact_id), email, status (pending, queued, excluded, skipped), reason, message_id | The snapshot; removed with the contact on erasure (counts stay on the campaign) |
| `campaign_reviews` | campaigns | campaign_id, action (submitted, approved, rejected, withdrawn), comment, user_id | The approval trail |

All four have forced row-level security.

Function `app_find_message_by_provider_id(provider, id)` (SECURITY DEFINER) finds a message's organization for a provider event; `app_messaging_cleanup()` now also drops webhooks older than 30 days.

### Engagement as built — `database/migrations/0012_engagement.up.sql` (Phase 3, slice 3c part 2)

| Table / column | Owner module | Notes |
|---|---|---|
| `tracked_links` | messaging | id, source_type (campaign, journey), source_id, url (http(s), ≤ 2,048). Unique (org, source_type, source_id, url): one row per distinct address of a campaign |
| `link_clicks` | messaging | PK (message_id, link_id), clicks, first_at, last_at. Clicks by people only (scanner clicks are only in `message_events`) |
| `messages.first_opened_at`, `messages.first_clicked_at` | messaging | Set once, for reports |
| `sending_policies.max_per_hour` | messaging | 100 to 1,000,000 or null (no limit) |
| `campaigns.track_clicks` (default true), `track_opens` (default false), `send_time` (organization, contact_local) | campaigns | |
| `campaign_recipients.send_at` | campaigns | When the email is due (contact-local sending); partial index (campaign_id, send_at) on pending rows |

### Organization closure — `database/migrations/0032_organization_closure.up.sql`

| Table / function | Owner | Notes |
|---|---|---|
| `organization_closures` | organization | organization_id (PK, no foreign key so the record outlives the organization), requested_by, requested_at, purge_after, purged_at, deleted_rows (jsonb counts per table), deleted_files. Row-level security forced. No personal data |
| `app_due_organization_closures(now, limit)` | organization | SECURITY DEFINER, app role only: closures whose grace period has ended |
| `app_purge_organization(org, now)` | organization | SECURITY DEFINER, app role only: refuses unless the organization is closed and due; deletes its rows from every table with an `organization_id` (found from the catalogue, so later tables are covered), then the organization, and marks the closure purged |

### Launch readiness — `database/migrations/0031_launch_readiness.up.sql`

| Table / column | Owner | Notes |
|---|---|---|
| `user_legal_acceptances` | identity | id, user_id, document (`terms`, `privacy`), version, accepted_at, ip_hash, user_agent (≤ 500). Unique (user_id, document, version). Global (users are not tenant rows) |
| `organization_agreements` | organization | organization_id, document (`dpa`), version, accepted_by, accepted_at, ip_hash. Row-level security forced |
| `social_posts.publish_status` | social | null, `scheduled`, `publishing`, `published`, `partially_published`, `failed` |
| `social_publications` | social | One row per post and network: status (scheduled, publishing, published, failed), provider, provider_post_id, provider_url, provider_response (jsonb), error_code, error_message, attempts, scheduled_at, published_at. Checks: `published` exactly when provider_post_id and published_at are set; `failed` needs an error message. Row-level security forced; deleted with the post |

### Key rotation — `database/migrations/0030_sealed_secret_orgs.up.sql` (Phase 8, R-05)

No tables. `app_orgs_with_sealed_secrets()` (SECURITY DEFINER, app role only) lists the organizations that have sending domains or webhook endpoints, so `ops:reseal-secrets` can re-seal their secrets inside each tenant.

### A/B subject-line tests — `database/migrations/0029_ab_tests.up.sql` (Phase 7, CMP-09)

| Column | Owner | Notes |
|---|---|---|
| `campaigns.ab_test` jsonb | campaigns | `{ subject_b, preheader_b?, test_percent, metric, wait_hours }` or null |
| `campaigns.ab_decide_at`, `ab_winner` (a, b), `ab_decided_at`, `ab_result` jsonb | campaigns | When the winner is chosen, which one, and both groups' counts with the reason |
| `campaign_recipients.variant` (a, b, rest) and status `held` | campaigns | A stable hash of campaign and contact picks the group; the rest are held until the winner is known, then pending |

### Conversions — `database/migrations/0028_conversions.up.sql` (Phase 7, ANL-05)

| Table | Owner | Notes |
|---|---|---|
| `conversions` | analytics | `contact_id` (set null when the contact is deleted), `brand_id` (of the last-touch email), `name`, `value` numeric(14,2) and `currency` (both or neither), `occurred_at`, `source` + `external_id` (unique per organization: retries return the first record), `first_touch_type/id` and `last_touch_type/id` (campaign or journey), `recorded_by_api_key` |

### SMS and WhatsApp templates — `database/migrations/0027_text_templates.up.sql` (Phase 6)

| Table | Owner | Notes |
|---|---|---|
| `text_templates` | messaging | `brand_id`, `channel` (sms, whatsapp), `name` (unique per brand and channel among active ones, case ignored), `body` (≤ 2,000), `whatsapp_category` (set exactly for WhatsApp), `language`, `issue_count`, `archived_at`, `version`. At most 1,000 per organization |
| `captured_texts` | messaging | Test sends: `template_id` (set null when deleted), `channel`, `to_phone` (E.164), the rendered `body`, `encoding` and `parts` (SMS). Deleted after 7 days by `app_messaging_cleanup()` |

### Social posts — `database/migrations/0026_social_posts.up.sql` (Phase 6, SOC-01)

| Table | Owner | Notes |
|---|---|---|
| `social_posts` | social | `brand_id` (same organization), `networks` (1–4 of linkedin, facebook, instagram, x), `body` (≤ 63,206), `media_file_ids` (≤ 10), `link_url`, `scheduled_at`, `status` (draft, in_review, approved, archived; `approved_at` set exactly when approved), `issue_count`, `review_note`, who submitted and approved and when, `version`. Index on (organization, scheduled_at) for the calendar. At most 5,000 per organization |

### Asset library — `database/migrations/0025_assets.up.sql` (Phase 6, Content Studio)

| Table | Owner | Notes |
|---|---|---|
| `asset_folders` | content | `brand_id` (null = shared), `parent_id` (same organization; deleting a parent cascades, but the API deletes only empty folders), `name` unique among siblings, case ignored. At most 500 per organization |
| `assets` | content | One row per library file (`file_id` → `files`, cascade): `folder_id` (set null when the folder goes), `name`, `alt_text`, `tags` (≤ 20, lower case; GIN index), `width`, `height` (images) |

### Custom page domains — `database/migrations/0024_page_domains.up.sql` (Phase 5, slice 5c)

| Table | Owner | Notes |
|---|---|---|
| `page_domains` | content | `hostname` (a subdomain, lower case), `verification_token`, `status` pending or verified (`verified_at` set exactly when verified), `last_checked_at`, `last_error`. Unique per organization; a verified host is unique across all organizations (partial unique index). At most 10 per organization |
| `landing_pages.domain_id` | content | A verified domain of the organization, or null for the platform address; `ON DELETE SET NULL (domain_id)` |

`app_find_domain_page(host, slug)` (SECURITY DEFINER, ids only) returns the organization, its slug, the page and its live version for a verified host.

### Website tracking — `database/migrations/0023_browser_tracking.up.sql` (Phase 5, slice 5b)

| Table | Owner | Notes |
|---|---|---|
| `tracking_sites` | tracking | name (unique per organization, case ignored), `public_key` (`vms_…`, not a secret), `allowed_origins` (1–20, scheme and host only), `consent_mode` opt_in (default) or opt_out, `status` active or disabled, `event_count`, `last_event_at`. At most 50 per organization |
| `contact_events.source`, `event_definitions.source` | tracking | Now also `browser` (sent by the snippet) |

`app_find_tracking_site(key)` (SECURITY DEFINER, ids and settings only) finds the site behind a snippet key for the public collect endpoint.

### Landing page analytics — `database/migrations/0022_page_analytics.up.sql` (Phase 5, slice 5b)

| Table | Owner | Notes |
|---|---|---|
| `landing_page_stats_daily` | content | Views and visitors per page and day (organization time zone) |
| `landing_page_sources_daily` | content | Views per page, day and source (UTM source, referring site or `direct`) |
| `landing_page_visitors` | content | Today's 16-byte visitor hashes only (deleted by `app_purge_page_visitors`, hourly) |
| `form_submissions.landing_page_id` | forms | The landing page a submission was sent on (no foreign key: written by the forms module from the browser's request) |

### Landing pages — `database/migrations/0021_landing_pages.up.sql` (Phase 5, slice 5a)

| Table | Owner | Notes |
|---|---|---|
| `landing_pages` | content | One brand; `slug` unique per organization among pages that are not archived; `status` draft, published, unpublished, archived; search fields (`title` ≤ 70, `description` ≤ 300, `og_image_file_id`, `canonical_url` https only, `noindex`); the working `document`, `issue_count`, optimistic `version`, `published_version_id`, `has_changes` |
| `landing_page_versions` | content | Frozen at each publish: `number`, `document`, search fields, `og_image_url`, rendered `html`, `form_keys`; insert and select only for the application role |

`app_find_published_page(org_slug, page_slug)` (SECURITY DEFINER, ids only) returns the organization, page and live version for the public route.
### Launch hardening — `database/migrations/0020_auth_hardening.up.sql` (MVP hardening slice)

| Change | Purpose |
|---|---|
| `sessions.mfa_failures` (smallint, default 0) | Wrong two-step codes in a session waiting on its second factor; the session is revoked at 5 |
| `app_ops_health()` (SECURITY DEFINER, aggregates only) | Platform totals for the `ops:health` job: unprocessed provider webhooks and the oldest one's age, organizations with sending paused, accepted, hard-bounced and complained messages today (UTC) |

### Journey date triggers — `database/migrations/0019_journey_dates.up.sql` (Phase 4, slice 4d)

No new table: `app_journeys_with_trigger(trigger, limit)` (SECURITY DEFINER, ids only) lists active journeys with a given trigger type across tenants for the `journeys:dates` job.

### Journey retries — `database/migrations/0018_journey_retries.up.sql` (Phase 4, slice 4c)

`journey_run_steps.outcome` also allows `retried`: the line written when a person restarts a failed run at the step that failed.

### Journeys as built — `database/migrations/0017_journeys.up.sql` (Phase 4, slice 4a)

| Table | Owner module | Notes |
|---|---|---|
| `journeys` | journeys | brand_id, name, description, status (draft, active, paused, archived), draft jsonb (the definition being edited), published_version_id (deferrable FK), trigger_type (of the published version, for the router; partial index on active journeys), version (optimistic lock), archived_at |
| `journey_versions` | journeys | journey_id, number (unique per journey), definition jsonb (as published, with each email's content copied in; never changed), published_by, published_at |
| `journey_runs` | journeys | One contact on one version: status (active, waiting, completed, exited, goal_reached, failed, cancelled), current_node, step_seq, wake_at, trigger_event_id (unique per journey), end_reason, entered_at, ended_at. Partial unique index (journey_id, contact_id) on active and waiting runs: at most one run in progress per contact. Deleted with the contact |
| `journey_run_steps` | journeys | Append-only trace: seq (unique per run), node_id, node_type, outcome (done, skipped, waiting, failed, goal, exited), reason, next_node, message_id, attempt, occurred_at |
| `journey_waits` | journeys | A run waiting for an event: run_id (PK), contact_id, node_id, event_type, timeout_at; index (org, event_type, contact_id) for the router |

All five have forced row-level security. Not partitioned yet: the step log is the candidate when volumes need it (Phase 8).

### Link checks as built — `database/migrations/0016_link_checks.up.sql` (Phase 3, slice 3d part 5)

| Table | Owner module | Notes |
|---|---|---|
| `link_checks` | campaigns | PK (organization_id, url_hash = SHA-256 of the address): url, result (ok, broken, unverified), status, final_url, error, checked_at. Reused for 24 hours; forced row-level security |

### Send tiers as built — `database/migrations/0015_send_tiers.up.sql` (Phase 3, slice 3d part 4)

`sending_policies` gains `send_tier` (0 to 5; daily limits in `SEND_TIERS`), `tier_changed_at`, `tier_reason` and `tier_reviewed_at`. `app_send_tiers_due(before, limit)` (security definer) lists organizations due for the daily review.

### Webhooks as built — `database/migrations/0014_webhooks.up.sql` (Phase 3, slice 3d part 2)

| Table | Owner module | Notes |
|---|---|---|
| `webhook_endpoints` | integrations | url, description, event_types text[], secret_sealed (AES-256-GCM), secret_hint (last 4), status (active, disabled), consecutive_failures, last_success_at, last_failure_at, version, created_by |
| `webhook_deliveries` | integrations | endpoint_id, event_id (FK `outbox_events`, null for tests), event_type, test_body (tests only), status (pending, retrying, succeeded, failed), attempts, next_attempt_at, last_status, last_error, last_response (≤ 1 KB), last_duration_ms, delivered_at; unique (endpoint_id, event_id) |

Both have forced row-level security. `app_webhook_deliveries_cleanup()` removes deliveries older than 30 days.

### Reporting as built — `database/migrations/0013_reporting.up.sql` (Phase 3, slice 3d part 1)

| Table | Owner module | Notes |
|---|---|---|
| `source_metrics` | messaging | PK (organization_id, source_type, source_id): messages, accepted, delivered, deferred, bounced_soft, bounced_hard, complained, rejected, failed, opened, clicked, clicks, by_day / by_domain / by_link jsonb, computed_at. A rollup recomputed from `messages`, `message_events`, `tracked_links` and `link_clicks`; forced row-level security |

Index `consent_records_source_idx` (organization_id, source_ref) counts unsubscribes per campaign.

Both tables of 0012 have forced row-level security. `message_events` gets `opened` and `clicked` events with dedupe keys `open`, `click:{link}` and `automated-click:{link}`.

### Audience (`audience`, `consent`, `tracking`, `segmentation`) — Phase 0 design
| Table | Key columns | Indexes |
|---|---|---|
| `contacts` | id, first_name, last_name, company_name, job_title, country, region, locale, time_zone, audience_type, lifecycle_stage, source, acquired_at, account_id, attributes jsonb, primary_email, primary_phone, last_activity_at, engagement_score, status (active, merged, deleted) | (org, lower(primary_email)), trigram on name/email, (org, lifecycle_stage), (org, created_at), expression indexes per segmentable custom field |
| `contact_identifiers` | contact_id, type (email, phone, external_id, anonymous_id, sales_contact_id), value_normalised, is_primary, verified_at | unique (org, type, value_normalised) |
| `custom_field_definitions` | key, label, data_type, options jsonb, validation jsonb, segmentable bool, owner (user, integration), archived_at | unique (org, key) |
| `tags`, `contact_tags` | name; (contact_id, tag_id, added_at, source) | unique (org, lower(name)) |
| `lists`, `list_memberships` | name, description, double_opt_in; (list_id, contact_id, status, added_at, source) | PK (list_id, contact_id) |
| `accounts` | name, domain, industry, country, attributes | P1 |
| `imports`, `import_errors` | file_id, mapping jsonb, options, status, counts, consent_attestation jsonb; (row_number, errors) | |
| `contact_merges` | survivor_id, merged_id, snapshot jsonb, undo_until | |
| `consent_records` | contact_id, channel, purpose (topic_id), status, basis, source, source_ref, evidence jsonb (text version, IP hash, user agent), occurred_at | Append-only; (org, contact_id, channel, occurred_at desc) |
| `subscription_topics` | name, channel, description, default_for_new | |
| `contact_subscriptions` | contact_id, channel, topic_id, status, basis, updated_from_record_id | Derived current state; PK (contact_id, channel, topic_id) |
| `suppressions` | channel, identifier_hash, contact_id (nullable after erasure), reason (hard_bounce, complaint, unsubscribe_all, manual, legal, imported), source_ref, expires_at | unique (org, channel, identifier_hash) |
| `event_definitions` | name, source (system, api, web), properties_schema jsonb, segmentable | |
| `contact_events` **(P)** | id, contact_id, anonymous_id, type, source_module, occurred_at, properties jsonb, campaign_id, journey_id, message_id | (org, contact_id, occurred_at desc), (org, type, occurred_at) |
| `anonymous_profiles`, `identity_links` | anonymous_id, first_seen, last_seen; (anonymous_id → contact_id, linked_at, method) | |
| `segments`, `segment_versions` | name, kind (dynamic), current_version_id, refresh_mode, last_refreshed_at, member_count; rules jsonb, compiled_hash | |
| `segment_memberships` | segment_id, contact_id, entered_at | PK (segment_id, contact_id); (org, contact_id) |

### Messaging and campaigns
| Table | Key columns | Notes |
|---|---|---|
| `sending_domains` | domain, dkim_status, spf_status, dmarc_status, mail_from_domain, verified_at, provider_identity_ref | |
| `sender_identities` | from_name, from_email, reply_to, sending_domain_id, brand_id | |
| `channel_connections` | channel, provider, config jsonb (non-secret), secret_ref (Secrets Manager ARN), status, limits | Credentials never in DB plaintext |
| `content_documents`, `content_versions` | kind (email, page, form, block, sms, social), name; document jsonb, schema_version, rendered_html (email cache), checksum | Versions immutable once used by a sent campaign |
| `campaigns` | name, objective, channel, status, brand_id, current_version_id, scheduled_at, send_mode (org_tz, contact_tz), approval_status, stats_cached jsonb, archived_at, version | |
| `campaign_versions` | campaign_id, content_version_id, subject, preheader, sender_identity_id, tracking jsonb, goal jsonb | Locked when sending starts |
| `campaign_audiences` | campaign_id, mode (include, exclude), list_id or segment_id | |
| `campaign_variants` | campaign_id, label, split_pct, content_version_id, is_winner | P1 |
| `campaign_approvals` | campaign_id, requested_by, reviewer_id, decision, comment | |
| `campaign_recipients` **(P)** | campaign_id, contact_id, variant_id, status (pending, skipped, queued, sent), skip_reason, message_id, scheduled_for | PK (campaign_id, contact_id) within partition |
| `messages` **(P)** | id, channel, category (marketing, transactional), contact_id, to_hash, source_type (campaign, journey, test), source_id, provider, provider_message_id, status, status_at, idempotency_key | unique (org, idempotency_key); (provider, provider_message_id) lookup via `provider_message_index` (global, non-partitioned) |
| `message_events` **(P)** | message_id, type (accepted, delivered, deferred, bounced_soft, bounced_hard, complained, opened, opened_machine, clicked, unsubscribed, rejected, failed), occurred_at, data jsonb | |
| `tracked_links` | message content version, link_id, url, label | Click URLs carry signed token (message id + link id) |
| `inbound_webhooks` | provider, received_at, headers jsonb, body bytea/jsonb, verified, processed_at, error | Store-then-process |
| `rate_limits` | scope (org, provider), bucket params, tokens, updated_at | |
| `send_reputation` | org, window, sent, bounced, complained, status (ok, warning, paused) | |

### Journeys
| Table | Key columns |
|---|---|
| `journeys` | name, status (draft, active, paused, archived), current_published_version_id, entry_settings jsonb, version |
| `journey_versions` | journey_id, number, definition jsonb, published_at, published_by, checksum |
| `journey_triggers` | journey_version_id, trigger_type, filter jsonb, active (index on org + trigger_type) |
| `journey_runs` | journey_id, journey_version_id, contact_id, status, current_node_id, entered_at, ended_at, end_reason, context jsonb (unique per (journey, contact) when re-entry = once) |
| `journey_run_steps` **(P)** | run_id, seq, node_id, action, outcome (done, skipped, waiting, failed), reason, message_id, attempt, started_at, finished_at, error jsonb |
| `journey_waits` | run_id, node_id, wait_type (event, segment), match jsonb, timeout_at |
| `playbooks` (global + org) | name, category, definition jsonb, locale |

### Forms, pages, content, social, analytics, integrations
| Table | Key columns |
|---|---|
| `forms` **(built, 0006)** | brand_id, name (unique per brand among active forms), status (draft, published, archived), public_key (random, unique), definition jsonb, settings jsonb (success message, redirect, lists, tags, double opt-in, allowed origins), version, published_version, has_changes, submission_count, view_count |
| `form_versions` **(built)** | form_id, version, definition, settings, published_by, published_at (what public pages serve) |
| `form_submissions` **(built)** | form_id, form_version, contact_id (set null on erasure), status (accepted, pending_confirmation, confirmed, spam), data jsonb (PII), utm jsonb, page_url, ip_hash (keyed by organization), user_agent, spam_reason, confirmed_at |
| `double_opt_in_tokens` **(built)** | submission_id, contact_id, token_hash (SHA-256, unique), consents jsonb (the ticked boxes with their evidence), expires_at (7 days), confirmed_at |
| `landing_pages`, `landing_page_versions`, `custom_domains` | slug, domain_id, status, seo jsonb; document, published_at; hostname, verification, tls_status |
| `assets`, `asset_folders`, `asset_usages`, `brand_kits`, `saved_blocks` | file_id, alt_text, tags[], dimensions; usage (asset_id, used_by_type, used_by_id) |
| `social_accounts`, `social_posts`, `social_post_versions`, `social_publications` | network, external_account_id, token_secret_ref, status; campaign_id, scheduled_at, status; network, external_post_id, published_at, error |
| `metric_definitions` (global) | key, name, formula, sources, caveats |
| `campaign_metrics_daily`, `journey_node_metrics_daily`, `audience_metrics_daily`, `form_metrics_daily` | (org, entity_id, day (org TZ), counters...) |
| `attribution_touchpoints` | contact_id, occurred_at, channel, campaign_id, journey_id, utm jsonb, touch_type (click, form, page_view) |
| `conversions` | contact_id, type, value numeric, currency, source (form, event, sales), external_ref, occurred_at |
| `saved_reports` | owner_id, definition jsonb, shared |
| `webhook_subscriptions`, `webhook_deliveries` | url, secret_ref, event_types[], status; event_id, attempt, status_code, next_attempt_at |
| `app_connections` | app (veyra-sales…), status, config, secret_ref |
| `notifications`, `attention_items`, `ai_requests` | |

## 4. Tenant strategy

Shared database, shared schema, `organization_id` + forced RLS ([ADR-0003](../decisions/ADR-0003-tenant-isolation.md)). Global tables (no RLS) are limited to: `users`, `user_tokens`, `mfa_factors`, `sessions`, `metric_definitions`, global `playbooks`, `provider_message_index` (holds only provider id → org id + message id). Access to global tables goes through `SECURITY DEFINER` functions with narrow purposes, as in VEYRA Sales.

Very large tenants can later move to a dedicated database in the same cell (same schema) via org-level routing; no design element blocks this.

### Brands and the path to workspaces (D-03, accepted)

| Table | `brand_id` |
|---|---|
| member_brands, invitation_brands, api_key_brands | brand access for members, invitations and API keys with `brand_access = 'selected'` (implemented in Phase 1) |
| files | nullable (null = shared across brands; implemented in Phase 1) |
| campaigns, journeys, content_documents, saved_blocks, forms, landing_pages, sender_identities, sending_domains, subscription_topics, social_accounts, brand_kits | **not null** (defaults to the org's default brand) |
| lists, segments, assets, asset_folders | nullable (null = shared across brands) |
| contacts, contact_identifiers, tags, custom_field_definitions, contact_views, consent_records, contact_subscriptions, suppressions, contact_events, messages | none (audience is organization-wide); messages record `brand_id` for reporting only |

Cross-brand references are prevented by composite foreign keys that include `brand_id` (e.g. `campaign_versions (organization_id, brand_id, sender_identity_id) → sender_identities (organization_id, brand_id, id)`), so isolation does not depend on application code alone.

If workspace separation is required later: add `workspaces` (or promote brands), backfill one default workspace per org, add `workspace_id` to the brand-scoped tables above (or map brand → workspace), extend the central repository scope helper and the reserved permission scope, and add an extra RLS predicate only if hard isolation is required. Organization-level RLS and ids stay unchanged, so no existing foreign key or URL breaks.

## 5. Indexing approach

- Every foreign key used in joins is indexed with `organization_id` first.
- List pages: keyset indexes matching default sort (`(organization_id, created_at desc, id)`).
- Search: `gin (… gin_trgm_ops)` on `contacts(primary_email)`, `(first_name || ' ' || last_name)`, `campaigns(name)`, etc.
- Segments: expression indexes on `(attributes->>'<field_id>')` cast to type, created asynchronously (`CREATE INDEX CONCURRENTLY`) when a field is marked segmentable; capped per org.
- Partitioned tables: local indexes per partition; queries always bounded by time.
- Index review is part of each milestone's review step (`pg_stat_statements` top queries).

## 6. Data lifecycle and retention defaults (configurable per org within plan bounds)

| Data | Default retention | Mechanism |
|---|---|---|
| Contacts | Until deleted by user/DSR; optional auto-delete of contacts inactive > N months | Retention job, audited |
| Consent records | Life of contact + 3 years after erasure (as proof), identifier hashed | Ledger kept, PII removed |
| Campaign content and settings | Life of org | |
| Messages + message events | 13 months raw; rollups forever | Drop monthly partitions |
| Contact events (web, custom) | 13 months raw (3–25 configurable) | Drop/archive partitions |
| Journey run steps | 6 months after run ends | Drop partitions |
| Form submissions (raw payload) | 24 months; contact data persists on contact | Job nulls `data` |
| Inbound webhooks raw | 14 days | Job |
| Audit logs | 2 years (longer on Business plan) | Job + optional S3 export |
| Exports | Download link 7 days; file deleted after 7 days | S3 lifecycle |
| Assets | Until deleted; trashed 30 days | S3 lifecycle |
| Deleted org | 30-day grace, then purge DB rows (cascade jobs) and S3 prefix | Purge job, logged |

## 7. Volume assumptions used for design

At launch target (10k orgs, median 5k contacts, top orgs 1M): ~100M message events/month, ~200M contact events/month, ~30M journey step rows/month. Monthly partitions keep individual partitions in the tens of GB; rollups keep dashboards independent of raw volume. Revisit with real numbers at the thresholds in [ADR-0005](../decisions/ADR-0005-events-and-analytics-storage.md).
