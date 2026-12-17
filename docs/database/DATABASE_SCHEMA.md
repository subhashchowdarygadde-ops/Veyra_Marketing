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

### Platform foundation (`identity`, `organization`, `audit`, `platform`)
| Table | Key columns | Notes |
|---|---|---|
| `users` (global) | id, email (citext, unique), display_name, locale, time_zone, email_verified_at, status | Global: a person can belong to many orgs. Hub later becomes source of truth (`external_subject`). |
| `user_credentials` (global) | user_id, password_hash (argon2id), password_changed_at | |
| `mfa_factors` (global) | user_id, type (totp), secret_encrypted, recovery_codes_hash[] | Encrypted with KMS data key |
| `sessions` (global) | id (hash of token), user_id, organization_id (active), ip_hash, user_agent, created_at, last_seen_at, expires_at, revoked_at | |
| `organizations` | id, slug, legal_name, display_name, country (ISO 3166-1), default_locale (BCP 47), time_zone (IANA), currency (ISO 4217), postal_address jsonb, data_region (default `ap-south-1`), status, plan_code | `org_id` same as Hub's when Hub exists; `data_region` pins the org to a hosting cell |
| `memberships` | user_id, status, invited_by | unique (org, user) |
| `roles`, `role_permissions` | role: name, is_system; permission: code, scope (all, own, team) | Permission catalogue in code |
| `invitations` | email, role_ids, token_hash, expires_at, accepted_at | |
| `teams`, `team_members` | | For "own team" scopes and approvals |
| `brands` | name, slug, is_default, brand_kit_id, default_sender_identity_id, footer_address jsonb, legal_footer_text, tracking_domain_id, archived_at | Multi-brand without workspaces ([ADR-0012](../decisions/ADR-0012-brands-now-workspaces-later.md)); exactly one `is_default` per org (partial unique index); created with the org |
| `audit_logs` | actor_type, actor_id, action, subject_type, subject_id, changes jsonb (redacted), ip_hash, request_id, occurred_at | Append-only (no UPDATE/DELETE grant); retention 2 years default |
| `api_keys` | name, prefix, key_hash, scopes[], last_used_at, revoked_at | |
| `entitlements`, `usage_counters` | plan limits; (meter, period_start, value) | |
| `files` | storage_key, mime_type, size_bytes, sha256, status (pending, clean, infected), owner_module | Binary in S3 only |
| `outbox_events`, `outbox_consumptions` | envelope columns, published_at, attempts, last_error | As VEYRA Sales |
| `idempotency_keys` | key, request_hash, response jsonb, expires_at | |

### Audience (`audience`, `consent`, `tracking`, `segmentation`)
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
| `forms`, `form_versions` | name, status, public_key, allowed_origins[], settings jsonb (double opt-in, redirect, lists, tags); definition jsonb, consent_text_versions |
| `form_submissions` | form_id, form_version_id, contact_id, data jsonb (PII, retention-managed), ip_hash, user_agent, utm jsonb, spam_score, status |
| `double_opt_in_tokens` | contact_id, form_id, token_hash, expires_at, confirmed_at |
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

Shared database, shared schema, `organization_id` + forced RLS ([ADR-0003](../decisions/ADR-0003-tenant-isolation.md)). Global tables (no RLS) are limited to: `users`, `user_credentials`, `mfa_factors`, `sessions`, `metric_definitions`, global `playbooks`, `provider_message_index` (holds only provider id → org id + message id). Access to global tables goes through `SECURITY DEFINER` functions with narrow purposes, as in VEYRA Sales.

Very large tenants can later move to a dedicated database in the same cell (same schema) via org-level routing; no design element blocks this.

### Brands and the path to workspaces (D-03, accepted)

| Table | `brand_id` |
|---|---|
| membership_brands | (membership_id, brand_id): brand access for members limited to specific brands; no rows = all brands |
| campaigns, journeys, content_documents, saved_blocks, forms, landing_pages, sender_identities, sending_domains, subscription_topics, social_accounts, brand_kits | **not null** (defaults to the org's default brand) |
| lists, segments, assets, asset_folders | nullable (null = shared across brands) |
| contacts, consent_records, contact_subscriptions, suppressions, contact_events, messages | none (audience is organization-wide); messages record `brand_id` for reporting only |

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
