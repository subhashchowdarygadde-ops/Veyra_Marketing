import type { ColumnType, Generated } from "kysely";

/**
 * Kysely table types for database/migrations. Kept next to the queries that use them; a database
 * test (database/tests/schema.test.ts) checks that every column listed here exists, so the types
 * cannot silently drift from the migrations.
 */
type Timestamp = ColumnType<Date, Date | string | undefined, Date | string>;
type NullableTimestamp = ColumnType<Date | null, Date | string | null | undefined, Date | string | null>;
type Json<T = unknown> = ColumnType<T, string | undefined, string>;
type NullableJson<T = unknown> = ColumnType<T | null, string | null | undefined, string | null>;

export interface UsersTable {
  id: string;
  email: string;
  name: string;
  password_hash: string | null;
  email_verified_at: NullableTimestamp;
  locale: string | null;
  time_zone: string | null;
  status: Generated<"active" | "disabled">;
  failed_login_count: Generated<number>;
  locked_until: NullableTimestamp;
  identity_provider: Generated<string>;
  external_subject: string | null;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface UserTokensTable {
  id: string;
  user_id: string;
  purpose: "email_verification" | "password_reset";
  token_hash: Buffer;
  expires_at: Timestamp;
  used_at: NullableTimestamp;
  created_at: Generated<Date>;
}

export interface MfaFactorsTable {
  user_id: string;
  secret_ciphertext: string;
  confirmed_at: NullableTimestamp;
  recovery_code_hashes: ColumnType<string[], string[] | undefined, string[]>;
  last_used_step: ColumnType<string | null, number | null | undefined, number | null>;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface OrganizationsTable {
  id: string;
  slug: string;
  legal_name: string;
  display_name: string;
  country: string;
  default_locale: string;
  time_zone: string;
  currency: string;
  postal_address: NullableJson<PostalAddress>;
  data_region: string;
  plan_code: Generated<string>;
  status: Generated<"active" | "suspended" | "closed">;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface PostalAddress {
  lines: string[];
  city?: string;
  region?: string;
  postal_code?: string;
  country: string;
}

export interface SessionsTable {
  id: string;
  user_id: string;
  token_hash: Buffer;
  active_org_id: string | null;
  mfa_pending: Generated<boolean>;
  mfa_failures: Generated<number>;
  ip: string | null;
  user_agent: string | null;
  created_at: Generated<Date>;
  last_seen_at: Generated<Date>;
  expires_at: Timestamp;
  revoked_at: NullableTimestamp;
}

export interface BrandsTable {
  id: string;
  organization_id: string;
  name: string;
  slug: string;
  is_default: Generated<boolean>;
  legal_footer_text: string | null;
  footer_address: NullableJson<PostalAddress>;
  /** Brand kit basics (logo, colours, font), merged with defaults in code. */
  kit: Json;
  archived_at: NullableTimestamp;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface RolesTable {
  id: string;
  organization_id: string;
  name: string;
  description: string | null;
  system_key: string | null;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface RolePermissionsTable {
  organization_id: string;
  role_id: string;
  permission: string;
}

export type BrandAccess = "all" | "selected";

export interface OrganizationMembersTable {
  id: string;
  organization_id: string;
  user_id: string;
  role_id: string;
  brand_access: Generated<BrandAccess>;
  status: Generated<"active" | "disabled">;
  joined_at: Generated<Date>;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface MemberBrandsTable {
  organization_id: string;
  member_id: string;
  brand_id: string;
}

export interface InvitationsTable {
  id: string;
  organization_id: string;
  email: string;
  role_id: string;
  brand_access: Generated<BrandAccess>;
  token_hash: Buffer;
  invited_by: string | null;
  expires_at: Timestamp;
  accepted_at: NullableTimestamp;
  revoked_at: NullableTimestamp;
  created_at: Generated<Date>;
}

export interface InvitationBrandsTable {
  organization_id: string;
  invitation_id: string;
  brand_id: string;
}

export interface AuditLogsTable {
  id: string;
  organization_id: string;
  brand_id: string | null;
  actor_type: "user" | "api_key" | "system" | "contact";
  actor_id: string | null;
  action: string;
  subject_type: string;
  subject_id: string | null;
  changes: Json<Record<string, unknown>>;
  request_id: string | null;
  ip: string | null;
  occurred_at: Generated<Date>;
}

export interface ApiKeysTable {
  id: string;
  organization_id: string;
  name: string;
  prefix: string;
  key_hash: Buffer;
  permissions: string[];
  brand_access: Generated<BrandAccess>;
  created_by: string | null;
  last_used_at: NullableTimestamp;
  expires_at: NullableTimestamp;
  revoked_at: NullableTimestamp;
  created_at: Generated<Date>;
}

export interface ApiKeyBrandsTable {
  organization_id: string;
  api_key_id: string;
  brand_id: string;
}

export interface EntitlementsTable {
  organization_id: string;
  plan_code: string;
  limits: Json<Record<string, number | null>>;
  updated_at: Generated<Date>;
}

export interface UsageCountersTable {
  organization_id: string;
  meter: string;
  period_start: string;
  value: ColumnType<string, number | string | undefined, number | string>;
}

export interface FilesTable {
  id: string;
  organization_id: string;
  brand_id: string | null;
  purpose: "asset" | "import" | "export" | "attachment";
  storage_key: string;
  filename: string;
  mime_type: string;
  size_bytes: ColumnType<string, number, number>;
  sha256: string | null;
  status: Generated<"pending" | "uploaded" | "deleted">;
  created_by: string | null;
  created_at: Generated<Date>;
  uploaded_at: NullableTimestamp;
}

export interface OutboxEventsTable {
  id: string;
  organization_id: string;
  event_type: string;
  event_version: Generated<number>;
  subject_type: string;
  subject_id: string;
  actor_type: "user" | "api_key" | "system" | "contact" | "integration";
  actor_id: string | null;
  correlation_id: string | null;
  payload: Json<Record<string, unknown>>;
  occurred_at: Generated<Date>;
  published_at: NullableTimestamp;
  attempts: Generated<number>;
  last_error: string | null;
}

/** Inbound de-duplication: one row per (event, consumer) processed (ADR-0004). */
export interface OutboxConsumptionsTable {
  organization_id: string;
  event_id: string;
  consumer: string;
  consumed_at: Generated<Date>;
}

export interface IdempotencyKeysTable {
  organization_id: string;
  key: string;
  principal_id: string;
  request_hash: string;
  response_body: NullableJson;
  created_at: Generated<Date>;
}

// ===================================================================== audience (0002)
export type LifecycleStage =
  | "subscriber"
  | "lead"
  | "marketing_qualified"
  | "sales_qualified"
  | "opportunity"
  | "customer"
  | "evangelist"
  | "other";
export type ContactSource = "manual" | "import" | "api" | "form" | "integration";
export type MembershipSource = "manual" | "import" | "api" | "form" | "journey";
export type Channel = "email" | "sms" | "whatsapp";
export type ConsentStatus = "opted_in" | "opted_out";
export type ConsentBasis = "consent" | "legitimate_interest" | "contract" | "legal_obligation";
export type ConsentSource =
  | "manual"
  | "import"
  | "api"
  | "form"
  | "preference_centre"
  | "unsubscribe_link"
  | "provider_complaint"
  | "double_opt_in";
export type SuppressionReason =
  "hard_bounce" | "complaint" | "unsubscribe_all" | "manual" | "legal" | "imported";

export interface ContactsTable {
  id: string;
  organization_id: string;
  first_name: string | null;
  last_name: string | null;
  company_name: string | null;
  job_title: string | null;
  primary_email: string | null;
  primary_phone: string | null;
  external_id: string | null;
  country: string | null;
  region: string | null;
  city: string | null;
  locale: string | null;
  time_zone: string | null;
  audience_type: "b2b" | "b2c" | null;
  lifecycle_stage: Generated<LifecycleStage>;
  source: Generated<ContactSource>;
  source_ref: string | null;
  acquired_at: Generated<Date>;
  attributes: ColumnType<Record<string, unknown>, string | undefined, string>;
  last_activity_at: NullableTimestamp;
  version: Generated<number>;
  created_by: string | null;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface ContactIdentifiersTable {
  id: string;
  organization_id: string;
  contact_id: string;
  type: "email" | "phone" | "external_id";
  value_normalised: string;
  is_primary: Generated<boolean>;
  verified_at: NullableTimestamp;
  created_at: Generated<Date>;
}

export type CustomFieldType =
  "text" | "number" | "date" | "datetime" | "boolean" | "url" | "single_select" | "multi_select";

export interface CustomFieldDefinitionsTable {
  id: string;
  organization_id: string;
  key: string;
  label: string;
  description: string | null;
  data_type: CustomFieldType;
  options: ColumnType<{ value: string; label: string }[], string | undefined, string>;
  segmentable: Generated<boolean>;
  archived_at: NullableTimestamp;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface TagsTable {
  id: string;
  organization_id: string;
  name: string;
  color: string | null;
  created_at: Generated<Date>;
}

export interface ContactTagsTable {
  organization_id: string;
  contact_id: string;
  tag_id: string;
  source: Generated<MembershipSource>;
  added_at: Generated<Date>;
}

export interface ListsTable {
  id: string;
  organization_id: string;
  brand_id: string | null;
  name: string;
  description: string | null;
  archived_at: NullableTimestamp;
  created_by: string | null;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface ListMembershipsTable {
  organization_id: string;
  list_id: string;
  contact_id: string;
  source: Generated<MembershipSource>;
  added_at: Generated<Date>;
}

export interface ContactViewsTable {
  id: string;
  organization_id: string;
  owner_member_id: string;
  name: string;
  filters: Json<Record<string, unknown>>;
  shared: Generated<boolean>;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

// ===================================================================== consent (0002)
export interface SubscriptionTopicsTable {
  id: string;
  organization_id: string;
  brand_id: string;
  channel: Generated<Channel>;
  name: string;
  description: string | null;
  default_for_new: Generated<boolean>;
  archived_at: NullableTimestamp;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface ConsentRecordsTable {
  id: string;
  organization_id: string;
  contact_id: string | null;
  channel: Channel;
  topic_id: string | null;
  status: ConsentStatus;
  basis: ConsentBasis | null;
  source: ConsentSource;
  source_ref: string | null;
  evidence: Json<Record<string, unknown>>;
  identifier_hash: Buffer | null;
  actor_type: "user" | "api_key" | "system" | "contact";
  actor_id: string | null;
  occurred_at: Timestamp;
}

export interface ContactSubscriptionsTable {
  id: string;
  organization_id: string;
  contact_id: string;
  channel: Channel;
  topic_id: string | null;
  status: ConsentStatus;
  basis: ConsentBasis | null;
  record_id: string;
  updated_at: Timestamp;
}

export interface SuppressionsTable {
  id: string;
  organization_id: string;
  channel: Channel;
  identifier_hash: Buffer;
  identifier_hint: string | null;
  contact_id: string | null;
  reason: SuppressionReason;
  note: string | null;
  source_ref: string | null;
  expires_at: NullableTimestamp;
  created_by: string | null;
  created_at: Generated<Date>;
}

// ===================================================================== imports and exports (0003)
export type ImportStatus = "uploaded" | "queued" | "running" | "completed" | "failed" | "cancelled";

export interface ImportsTable {
  id: string;
  organization_id: string;
  file_id: string;
  filename: string;
  status: Generated<ImportStatus>;
  delimiter: Generated<string>;
  columns: Json<string[]>;
  mapping: Json<Record<string, string>>;
  options: Json<Record<string, unknown>>;
  consent_attestation: NullableJson<Record<string, unknown>>;
  total_rows: Generated<number>;
  processed_rows: Generated<number>;
  created_count: Generated<number>;
  updated_count: Generated<number>;
  skipped_count: Generated<number>;
  failed_count: Generated<number>;
  consent_kept_count: Generated<number>;
  error: string | null;
  created_by: string | null;
  queued_at: NullableTimestamp;
  started_at: NullableTimestamp;
  finished_at: NullableTimestamp;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface ImportErrorsTable {
  organization_id: string;
  import_id: string;
  row_number: number;
  errors: Json<{ field?: string; code: string; message: string }[]>;
}

export interface ContactMergesTable {
  id: string;
  organization_id: string;
  survivor_id: string;
  merged_ids: string[];
  snapshot: NullableJson<Record<string, unknown>>;
  undo_until: Timestamp;
  undone_at: NullableTimestamp;
  created_by: string | null;
  created_at: Generated<Date>;
}

export interface ExportsTable {
  id: string;
  organization_id: string;
  kind: "contacts" | "data_subject_access";
  status: Generated<"queued" | "running" | "completed" | "failed" | "expired">;
  filters: Json<Record<string, unknown>>;
  fields: ColumnType<string[], string[] | undefined, string[]>;
  contact_id: string | null;
  file_id: string | null;
  row_count: number | null;
  error: string | null;
  requested_by_type: "user" | "api_key" | "system";
  requested_by: string | null;
  created_at: Generated<Date>;
  completed_at: NullableTimestamp;
  expires_at: NullableTimestamp;
}

// ===================================================================== segments (0004)
export interface SegmentsTable {
  id: string;
  organization_id: string;
  brand_id: string | null;
  name: string;
  description: string | null;
  rules: Json<Record<string, unknown>>;
  version: Generated<number>;
  time_based: Generated<boolean>;
  member_count: Generated<number>;
  refresh_status: Generated<"pending" | "refreshing" | "ready" | "failed">;
  last_refreshed_at: NullableTimestamp;
  refresh_error: string | null;
  archived_at: NullableTimestamp;
  created_by: string | null;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface SegmentVersionsTable {
  organization_id: string;
  segment_id: string;
  version: number;
  rules: Json<Record<string, unknown>>;
  created_by: string | null;
  created_at: Generated<Date>;
}

export interface SegmentMembershipsTable {
  organization_id: string;
  segment_id: string;
  contact_id: string;
  entered_at: Generated<Date>;
}

export interface SegmentRefreshesTable {
  id: string;
  organization_id: string;
  segment_id: string;
  version: number;
  trigger: "saved" | "manual" | "scheduled";
  status: "completed" | "failed";
  entered: Generated<number>;
  exited: Generated<number>;
  member_count: Generated<number>;
  duration_ms: Generated<number>;
  error: string | null;
  created_at: Generated<Date>;
}

export interface ContactEventsTable {
  id: string;
  organization_id: string;
  contact_id: string | null;
  anonymous_id: string | null;
  type: string;
  source: "api" | "outbox" | "browser";
  source_module: string | null;
  properties: Json;
  dedupe_key: string | null;
  occurred_at: Date;
  received_at: Generated<Date>;
}

export interface AnonymousProfilesTable {
  organization_id: string;
  anonymous_id: string;
  contact_id: string | null;
  first_seen_at: Generated<Date>;
  last_seen_at: Generated<Date>;
  linked_at: Date | null;
}

export interface TrackingSitesTable {
  id: string;
  organization_id: string;
  name: string;
  public_key: string;
  allowed_origins: string[];
  consent_mode: Generated<"opt_in" | "opt_out">;
  status: Generated<"active" | "disabled">;
  event_count: Generated<string>;
  last_event_at: Date | null;
  created_by: string | null;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface EventDefinitionsTable {
  organization_id: string;
  name: string;
  source: "api" | "outbox" | "browser";
  event_count: Generated<string>;
  first_seen_at: Generated<Date>;
  last_seen_at: Generated<Date>;
}

export interface FormsTable {
  id: string;
  organization_id: string;
  brand_id: string;
  name: string;
  status: Generated<"draft" | "published" | "archived">;
  public_key: string;
  definition: Json;
  settings: Json;
  version: Generated<number>;
  published_version: number | null;
  has_changes: Generated<boolean>;
  submission_count: Generated<number>;
  view_count: Generated<number>;
  created_by: string | null;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface EmailTemplatesTable {
  id: string;
  organization_id: string;
  brand_id: string;
  name: string;
  subject: Generated<string>;
  preheader: Generated<string>;
  document: Json;
  issue_count: Generated<number>;
  version: Generated<number>;
  archived_at: NullableTimestamp;
  created_by: string | null;
  updated_by: string | null;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface LandingPagesTable {
  id: string;
  organization_id: string;
  brand_id: string;
  name: string;
  slug: string;
  status: Generated<"draft" | "published" | "unpublished" | "archived">;
  title: Generated<string>;
  description: Generated<string>;
  og_image_file_id: string | null;
  canonical_url: string | null;
  noindex: Generated<boolean>;
  document: Json;
  issue_count: Generated<number>;
  version: Generated<number>;
  published_version_id: string | null;
  published_at: NullableTimestamp;
  has_changes: Generated<boolean>;
  domain_id: string | null;
  created_by: string | null;
  updated_by: string | null;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface AssetFoldersTable {
  id: string;
  organization_id: string;
  brand_id: string | null;
  parent_id: string | null;
  name: string;
  created_by: string | null;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface AssetsTable {
  file_id: string;
  organization_id: string;
  folder_id: string | null;
  name: string;
  alt_text: Generated<string>;
  tags: Generated<string[]>;
  width: number | null;
  height: number | null;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface SocialPostsTable {
  id: string;
  organization_id: string;
  brand_id: string;
  networks: string[];
  body: Generated<string>;
  media_file_ids: Generated<string[]>;
  link_url: string | null;
  scheduled_at: NullableTimestamp;
  status: Generated<"draft" | "in_review" | "approved" | "archived">;
  issue_count: Generated<number>;
  review_note: string | null;
  submitted_by: string | null;
  submitted_at: NullableTimestamp;
  approved_by: string | null;
  approved_at: NullableTimestamp;
  publish_status: SocialPublishStatus | null;
  version: Generated<number>;
  created_by: string | null;
  updated_by: string | null;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export type SocialPublishStatus = "scheduled" | "publishing" | "published" | "partially_published" | "failed";

/** One network's publication of a social post; published only with the provider's confirmation. */
export interface SocialPublicationsTable {
  id: string;
  organization_id: string;
  post_id: string;
  network: "linkedin" | "facebook" | "instagram" | "x";
  status: "scheduled" | "publishing" | "published" | "failed";
  provider: string;
  provider_post_id: string | null;
  provider_url: string | null;
  provider_response: Json | null;
  error_code: string | null;
  error_message: string | null;
  attempts: Generated<number>;
  scheduled_at: Date;
  published_at: NullableTimestamp;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface UserLegalAcceptancesTable {
  id: string;
  user_id: string;
  document: "terms" | "privacy";
  version: string;
  accepted_at: Generated<Date>;
  ip_hash: string | null;
  user_agent: string | null;
}

export interface OrganizationAgreementsTable {
  id: string;
  organization_id: string;
  document: "dpa";
  version: string;
  accepted_by: string;
  accepted_at: Generated<Date>;
  ip_hash: string | null;
}

export interface OrganizationClosuresTable {
  organization_id: string;
  requested_by: string | null;
  requested_at: Date;
  purge_after: Date;
  purged_at: NullableTimestamp;
  deleted_rows: Record<string, number> | null;
  deleted_files: number | null;
}

export interface PageDomainsTable {
  id: string;
  organization_id: string;
  hostname: string;
  verification_token: string;
  status: Generated<"pending" | "verified">;
  verified_at: NullableTimestamp;
  last_checked_at: NullableTimestamp;
  last_error: string | null;
  created_by: string | null;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface LandingPageVersionsTable {
  id: string;
  organization_id: string;
  page_id: string;
  number: number;
  document: Json;
  title: string;
  description: string;
  og_image_url: string | null;
  canonical_url: string | null;
  noindex: boolean;
  html: string;
  form_keys: Generated<string[]>;
  published_by: string | null;
  published_at: Generated<Date>;
}

export interface LandingPageStatsDailyTable {
  organization_id: string;
  page_id: string;
  day: string;
  views: Generated<number>;
  visitors: Generated<number>;
}

export interface LandingPageSourcesDailyTable {
  organization_id: string;
  page_id: string;
  day: string;
  source: string;
  views: Generated<number>;
}

export interface LandingPageVisitorsTable {
  organization_id: string;
  page_id: string;
  day: string;
  visitor_hash: Buffer;
}

export interface SavedSectionsTable {
  id: string;
  organization_id: string;
  brand_id: string;
  name: string;
  section: Json;
  created_by: string | null;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface FormVersionsTable {
  organization_id: string;
  form_id: string;
  version: number;
  definition: Json;
  settings: Json;
  published_by: string | null;
  published_at: Generated<Date>;
}

export interface FormSubmissionsTable {
  id: string;
  organization_id: string;
  form_id: string;
  form_version: number;
  contact_id: string | null;
  status: "accepted" | "pending_confirmation" | "confirmed" | "spam";
  data: Json | null;
  utm: Json;
  page_url: string | null;
  landing_page_id: string | null;
  ip_hash: Buffer | null;
  user_agent: string | null;
  spam_reason: string | null;
  created_at: Generated<Date>;
  confirmed_at: Date | null;
}

export interface DoubleOptInTokensTable {
  id: string;
  organization_id: string;
  submission_id: string;
  contact_id: string;
  token_hash: Buffer;
  consents: Json;
  expires_at: Date;
  confirmed_at: Date | null;
  created_at: Generated<Date>;
}

export type DnsStatus = "pending" | "verified" | "failed";

export interface SendingDomainsTable {
  id: string;
  organization_id: string;
  domain: string;
  status: Generated<DnsStatus>;
  dkim_selector: string;
  dkim_public_key: string;
  dkim_private_key: string;
  mail_from_domain: string;
  dkim_status: Generated<DnsStatus>;
  mail_from_status: Generated<DnsStatus>;
  dmarc_status: Generated<DnsStatus>;
  check_details: Json;
  provider_status: string | null;
  last_checked_at: NullableTimestamp;
  verified_at: NullableTimestamp;
  created_by: string | null;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface SenderIdentitiesTable {
  id: string;
  organization_id: string;
  brand_id: string | null;
  sending_domain_id: string;
  from_name: string;
  from_email: string;
  reply_to: string | null;
  archived_at: NullableTimestamp;
  created_by: string | null;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export type MessageStatus =
  | "queued"
  | "accepted"
  | "delivered"
  | "deferred"
  | "bounced_soft"
  | "bounced_hard"
  | "complained"
  | "rejected"
  | "failed";

export interface MessagesTable {
  id: string;
  organization_id: string;
  brand_id: string | null;
  channel: Generated<"email">;
  category: "marketing" | "transactional" | "test";
  source_type: "test" | "campaign" | "journey";
  source_id: string | null;
  contact_id: string | null;
  to_address: string;
  sender_identity_id: string | null;
  subject: Generated<string>;
  provider: string | null;
  provider_message_id: string | null;
  status: Generated<MessageStatus>;
  status_reason: string | null;
  status_at: Generated<Date>;
  idempotency_key: string;
  created_by: string | null;
  created_at: Generated<Date>;
  first_opened_at: NullableTimestamp;
  first_clicked_at: NullableTimestamp;
}

export interface TrackedLinksTable {
  id: string;
  organization_id: string;
  source_type: "campaign" | "journey";
  source_id: string;
  url: string;
  created_at: Generated<Date>;
}

export interface LinkClicksTable {
  organization_id: string;
  message_id: string;
  link_id: string;
  clicks: Generated<number>;
  first_at: Generated<Date>;
  last_at: Generated<Date>;
}

export interface SourceMetricRow {
  day?: string;
  domain?: string;
  link_id?: string;
  url?: string;
  [metric: string]: number | string | undefined;
}

export interface SourceMetricsTable {
  organization_id: string;
  source_type: "campaign" | "journey";
  source_id: string;
  messages: number;
  accepted: number;
  delivered: number;
  deferred: number;
  bounced_soft: number;
  bounced_hard: number;
  complained: number;
  rejected: number;
  failed: number;
  opened: number;
  clicked: number;
  clicks: number;
  by_day: ColumnType<SourceMetricRow[], string, string>;
  by_domain: ColumnType<SourceMetricRow[], string, string>;
  by_link: ColumnType<SourceMetricRow[], string, string>;
  computed_at: ColumnType<Date, Date | string, Date | string>;
}

export interface WebhookEndpointsTable {
  id: string;
  organization_id: string;
  url: string;
  description: string | null;
  event_types: ColumnType<string[], string[], string[]>;
  secret_sealed: string;
  secret_hint: string;
  status: Generated<"active" | "disabled">;
  consecutive_failures: Generated<number>;
  last_success_at: NullableTimestamp;
  last_failure_at: NullableTimestamp;
  created_by: string | null;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
  version: Generated<number>;
}

export interface WebhookDeliveriesTable {
  id: string;
  organization_id: string;
  endpoint_id: string;
  event_id: string | null;
  event_type: string;
  test_body: ColumnType<Record<string, unknown> | null, string | null | undefined, string | null>;
  status: Generated<"pending" | "retrying" | "succeeded" | "failed">;
  attempts: Generated<number>;
  next_attempt_at: NullableTimestamp;
  last_status: number | null;
  last_error: string | null;
  last_response: string | null;
  last_duration_ms: number | null;
  delivered_at: NullableTimestamp;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface MessagePayloadsTable {
  message_id: string;
  organization_id: string;
  from_header: string;
  reply_to: string | null;
  subject: string;
  html: string;
  text: string;
  headers: Json<Record<string, string>>;
  created_at: Generated<Date>;
}

export interface MessageEventsTable {
  id: string;
  organization_id: string;
  message_id: string;
  type: MessageStatus | "opened" | "clicked" | "unsubscribed";
  data: Json;
  occurred_at: Generated<Date>;
  dedupe_key: string | null;
}

export interface CapturedEmailsTable {
  id: string;
  organization_id: string;
  message_id: string | null;
  from_header: string;
  to_address: string;
  reply_to: string | null;
  subject: string;
  html: string;
  text: string;
  headers: Json<Record<string, string>>;
  captured_at: Generated<Date>;
}

export interface ConversionsTable {
  id: string;
  organization_id: string;
  contact_id: string | null;
  brand_id: string | null;
  name: string;
  value: ColumnType<string | null, string | number | null, string | number | null>;
  currency: string | null;
  occurred_at: Timestamp;
  source: string;
  external_id: string;
  first_touch_type: "campaign" | "journey" | null;
  first_touch_id: string | null;
  last_touch_type: "campaign" | "journey" | null;
  last_touch_id: string | null;
  recorded_by_api_key: string | null;
  created_at: Generated<Date>;
}

export interface TextTemplatesTable {
  id: string;
  organization_id: string;
  brand_id: string;
  channel: "sms" | "whatsapp";
  name: string;
  body: Generated<string>;
  whatsapp_category: "marketing" | "utility" | null;
  language: Generated<string>;
  issue_count: Generated<number>;
  archived_at: NullableTimestamp;
  version: Generated<number>;
  created_by: string | null;
  updated_by: string | null;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface CapturedTextsTable {
  id: string;
  organization_id: string;
  template_id: string | null;
  channel: "sms" | "whatsapp";
  to_phone: string;
  body: string;
  encoding: "gsm7" | "ucs2" | null;
  parts: number | null;
  created_by: string | null;
  captured_at: Generated<Date>;
}

type TimeOfDay = ColumnType<string | null, string | null | undefined, string | null>;

export interface SendingPoliciesTable {
  organization_id: string;
  frequency_cap_count: number | null;
  frequency_cap_days: Generated<number>;
  quiet_hours_start: TimeOfDay;
  quiet_hours_end: TimeOfDay;
  paused_at: NullableTimestamp;
  pause_reason: string | null;
  max_per_hour: number | null;
  send_tier: Generated<number>;
  tier_changed_at: Generated<Date>;
  tier_reason: string | null;
  tier_reviewed_at: NullableTimestamp;
  updated_by: string | null;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface SendReputationDailyTable {
  organization_id: string;
  day: ColumnType<string, string, string>;
  accepted: Generated<number>;
  delivered: Generated<number>;
  bounced_hard: Generated<number>;
  complained: Generated<number>;
}

export interface InboundWebhooksTable {
  id: string;
  provider: "ses" | "capture";
  received_at: Generated<Date>;
  body: Json;
  processed_at: NullableTimestamp;
  result: string | null;
}

export type CampaignStatus =
  "draft" | "in_review" | "scheduled" | "sending" | "paused" | "completed" | "cancelled" | "failed";

/** Lists and segments a campaign is sent to (include) and not sent to (exclude). */
export interface CampaignAudience {
  include_lists: string[];
  include_segments: string[];
  exclude_lists: string[];
  exclude_segments: string[];
}

export interface CampaignUtm {
  source: string;
  medium: string;
  campaign: string;
}

export interface CampaignSettingsTable {
  organization_id: string;
  approval_required: Generated<boolean>;
  confirm_threshold: Generated<number>;
  updated_by: string | null;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

/** A/B test of the subject line (CMP-09). */
export interface AbTest {
  subject_b: string;
  preheader_b?: string;
  /** Share of the audience in the test, split evenly between A and B (10–50). */
  test_percent: number;
  metric: "opens" | "clicks";
  wait_hours: number;
}
export interface AbVariantResult {
  sent: number;
  delivered: number;
  opened: number;
  clicked: number;
  rate: number | null;
}
export interface AbResult {
  a: AbVariantResult;
  b: AbVariantResult;
  reason: string;
}

export interface CampaignsTable {
  id: string;
  organization_id: string;
  brand_id: string;
  name: string;
  objective: string | null;
  channel: Generated<"email">;
  status: Generated<CampaignStatus>;
  status_reason: string | null;
  sender_identity_id: string | null;
  subject: Generated<string>;
  preheader: Generated<string>;
  document: Json;
  template_id: string | null;
  audience: Json<CampaignAudience>;
  utm: NullableJson<CampaignUtm>;
  track_clicks: Generated<boolean>;
  track_opens: Generated<boolean>;
  send_time: Generated<"organization" | "contact_local">;
  scheduled_at: NullableTimestamp;
  approval_status: "pending" | "approved" | "rejected" | null;
  submitted_by: string | null;
  approved_by: string | null;
  content_version: Generated<number>;
  tested_version: number | null;
  recipient_count: number | null;
  excluded_count: number | null;
  exclusions: NullableJson<Record<string, number>>;
  queued_count: Generated<number>;
  launched_by: string | null;
  launched_at: NullableTimestamp;
  sending_started_at: NullableTimestamp;
  finished_at: NullableTimestamp;
  archived_at: NullableTimestamp;
  version: Generated<number>;
  created_by: string | null;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
  ab_test: NullableJson<AbTest>;
  ab_decide_at: NullableTimestamp;
  ab_winner: "a" | "b" | null;
  ab_decided_at: NullableTimestamp;
  ab_result: NullableJson<AbResult>;
}

export interface CampaignRecipientsTable {
  organization_id: string;
  campaign_id: string;
  contact_id: string;
  email: string | null;
  status: "pending" | "held" | "queued" | "excluded" | "skipped";
  reason: string | null;
  message_id: string | null;
  send_at: NullableTimestamp;
  variant: "a" | "b" | "rest" | null;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface CampaignReviewsTable {
  id: string;
  organization_id: string;
  campaign_id: string;
  action: "submitted" | "approved" | "rejected" | "withdrawn";
  comment: string | null;
  user_id: string | null;
  created_at: Generated<Date>;
}

export interface LinkChecksTable {
  organization_id: string;
  url_hash: Buffer;
  url: string;
  result: "ok" | "broken" | "unverified";
  status: number | null;
  final_url: string | null;
  error: string | null;
  checked_at: Generated<Date>;
}

// ===================================================================== journeys (0017)
export type JourneyStatus = "draft" | "active" | "paused" | "archived";
export type JourneyRunStatus =
  "active" | "waiting" | "completed" | "exited" | "goal_reached" | "failed" | "cancelled";
export type JourneyStepOutcome = "done" | "skipped" | "waiting" | "failed" | "goal" | "exited" | "retried";

export interface JourneysTable {
  id: string;
  organization_id: string;
  brand_id: string;
  name: string;
  description: string | null;
  status: Generated<JourneyStatus>;
  draft: Json;
  published_version_id: string | null;
  trigger_type: string | null;
  version: Generated<number>;
  created_by: string | null;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
  archived_at: Date | null;
}

export interface JourneyVersionsTable {
  id: string;
  organization_id: string;
  journey_id: string;
  number: number;
  definition: Json;
  published_by: string | null;
  published_at: Generated<Date>;
}

export interface JourneyRunsTable {
  id: string;
  organization_id: string;
  journey_id: string;
  version_id: string;
  contact_id: string;
  status: Generated<JourneyRunStatus>;
  current_node: string | null;
  step_seq: Generated<number>;
  wake_at: Date | null;
  trigger_event_id: string | null;
  end_reason: string | null;
  entered_at: Generated<Date>;
  ended_at: Date | null;
  updated_at: Generated<Date>;
}

export interface JourneyRunStepsTable {
  id: string;
  organization_id: string;
  run_id: string;
  seq: number;
  node_id: string;
  node_type: string;
  outcome: JourneyStepOutcome;
  reason: string | null;
  next_node: string | null;
  message_id: string | null;
  attempt: Generated<number>;
  occurred_at: Generated<Date>;
}

export interface JourneyWaitsTable {
  run_id: string;
  organization_id: string;
  contact_id: string;
  node_id: string;
  event_type: string;
  timeout_at: Date;
  created_at: Generated<Date>;
}

export interface Database {
  users: UsersTable;
  user_tokens: UserTokensTable;
  mfa_factors: MfaFactorsTable;
  organizations: OrganizationsTable;
  sessions: SessionsTable;
  brands: BrandsTable;
  roles: RolesTable;
  role_permissions: RolePermissionsTable;
  organization_members: OrganizationMembersTable;
  member_brands: MemberBrandsTable;
  invitations: InvitationsTable;
  invitation_brands: InvitationBrandsTable;
  audit_logs: AuditLogsTable;
  api_keys: ApiKeysTable;
  api_key_brands: ApiKeyBrandsTable;
  entitlements: EntitlementsTable;
  usage_counters: UsageCountersTable;
  files: FilesTable;
  outbox_events: OutboxEventsTable;
  outbox_consumptions: OutboxConsumptionsTable;
  idempotency_keys: IdempotencyKeysTable;
  contacts: ContactsTable;
  contact_identifiers: ContactIdentifiersTable;
  custom_field_definitions: CustomFieldDefinitionsTable;
  tags: TagsTable;
  contact_tags: ContactTagsTable;
  lists: ListsTable;
  list_memberships: ListMembershipsTable;
  contact_views: ContactViewsTable;
  subscription_topics: SubscriptionTopicsTable;
  consent_records: ConsentRecordsTable;
  contact_subscriptions: ContactSubscriptionsTable;
  suppressions: SuppressionsTable;
  imports: ImportsTable;
  import_errors: ImportErrorsTable;
  contact_merges: ContactMergesTable;
  exports: ExportsTable;
  segments: SegmentsTable;
  segment_versions: SegmentVersionsTable;
  segment_memberships: SegmentMembershipsTable;
  segment_refreshes: SegmentRefreshesTable;
  contact_events: ContactEventsTable;
  anonymous_profiles: AnonymousProfilesTable;
  event_definitions: EventDefinitionsTable;
  tracking_sites: TrackingSitesTable;
  forms: FormsTable;
  form_versions: FormVersionsTable;
  form_submissions: FormSubmissionsTable;
  double_opt_in_tokens: DoubleOptInTokensTable;
  email_templates: EmailTemplatesTable;
  landing_pages: LandingPagesTable;
  landing_page_versions: LandingPageVersionsTable;
  page_domains: PageDomainsTable;
  asset_folders: AssetFoldersTable;
  assets: AssetsTable;
  social_posts: SocialPostsTable;
  social_publications: SocialPublicationsTable;
  user_legal_acceptances: UserLegalAcceptancesTable;
  organization_agreements: OrganizationAgreementsTable;
  organization_closures: OrganizationClosuresTable;
  landing_page_stats_daily: LandingPageStatsDailyTable;
  landing_page_sources_daily: LandingPageSourcesDailyTable;
  landing_page_visitors: LandingPageVisitorsTable;
  saved_sections: SavedSectionsTable;
  sending_domains: SendingDomainsTable;
  sender_identities: SenderIdentitiesTable;
  messages: MessagesTable;
  tracked_links: TrackedLinksTable;
  link_clicks: LinkClicksTable;
  source_metrics: SourceMetricsTable;
  webhook_endpoints: WebhookEndpointsTable;
  webhook_deliveries: WebhookDeliveriesTable;
  message_payloads: MessagePayloadsTable;
  message_events: MessageEventsTable;
  captured_emails: CapturedEmailsTable;
  text_templates: TextTemplatesTable;
  conversions: ConversionsTable;
  captured_texts: CapturedTextsTable;
  sending_policies: SendingPoliciesTable;
  send_reputation_daily: SendReputationDailyTable;
  inbound_webhooks: InboundWebhooksTable;
  campaign_settings: CampaignSettingsTable;
  campaigns: CampaignsTable;
  campaign_recipients: CampaignRecipientsTable;
  campaign_reviews: CampaignReviewsTable;
  link_checks: LinkChecksTable;
  journeys: JourneysTable;
  journey_versions: JourneyVersionsTable;
  journey_runs: JourneyRunsTable;
  journey_run_steps: JourneyRunStepsTable;
  journey_waits: JourneyWaitsTable;
}
