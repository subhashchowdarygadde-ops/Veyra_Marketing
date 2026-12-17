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
  actor_type: "user" | "api_key" | "system";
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
}
