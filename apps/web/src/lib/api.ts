import type { BrandKit, EmailDocument, PageDocument, Section } from "@veyra-marketing/content-model";

/**
 * Browser client for the VEYRA Marketing API (same origin, /api/v1). Sends the CSRF header that the
 * API checks on every cookie-authenticated change, and turns error envelopes into ApiError.
 */
export interface ErrorDetail {
  field?: string;
  code: string;
  message: string;
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details: ErrorDetail[] = [],
    readonly requestId?: string,
  ) {
    super(message);
  }
  fieldErrors(): Record<string, string> {
    return Object.fromEntries(this.details.filter((d) => d.field).map((d) => [d.field!, d.message]));
  }
}

function csrfToken(): string | undefined {
  if (typeof document === "undefined") return undefined;
  return document.cookie
    .split("; ")
    .find((c) => c.startsWith("vm_csrf="))
    ?.slice("vm_csrf=".length);
}

export async function api<T = unknown>(
  method: string,
  path: string,
  body?: unknown,
): Promise<{ data: T; meta: Record<string, unknown> }> {
  const headers: Record<string, string> = {};
  if (method !== "GET") headers["content-type"] = "application/json";
  if (method !== "GET") {
    const csrf = csrfToken();
    if (csrf) headers["x-csrf-token"] = decodeURIComponent(csrf);
  }
  let res: Response;
  try {
    res = await fetch(`/api/v1${path}`, {
      method,
      headers,
      body: body === undefined ? (method === "GET" ? undefined : "{}") : JSON.stringify(body),
      credentials: "same-origin",
    });
  } catch {
    throw new ApiError(
      0,
      "network_error",
      "Can't reach VEYRA Marketing. Check your connection and try again.",
    );
  }
  if (res.status === 204) return { data: undefined as T, meta: {} };
  const json = await res.json().catch(() => null);
  if (!res.ok) {
    const e = json?.error;
    throw new ApiError(
      res.status,
      e?.code ?? "internal_error",
      e?.message ?? "Something went wrong. Try again.",
      e?.details ?? [],
      e?.request_id,
    );
  }
  return json;
}

export const get = async <T>(path: string) => (await api<T>("GET", path)).data;
export const post = async <T>(path: string, body?: unknown) => (await api<T>("POST", path, body ?? {})).data;
export const put = async <T>(path: string, body: unknown) => (await api<T>("PUT", path, body)).data;
export const patch = async <T>(path: string, body: unknown) => (await api<T>("PATCH", path, body)).data;
/** Resolves to true, so `if (await action.run(() => del(...)))` can tell success from failure. */
export const del = async (path: string): Promise<true> => {
  await api("DELETE", path);
  return true;
};

// ----- API shapes used by the screens -----

export interface Me {
  id: string;
  email: string;
  name: string;
  locale: string | null;
  time_zone: string | null;
  email_verified: boolean;
  /** Documents whose current version the user has not accepted yet. */
  legal_pending: ("terms" | "privacy")[];
  mfa_enabled: boolean;
}
export interface Membership {
  organization_id: string;
  slug: string;
  display_name: string;
  member_id: string;
  role_id: string;
  status: string;
  organization_status: "active" | "closed";
  active: boolean;
}
export interface Organization {
  id: string;
  slug: string;
  display_name: string;
  legal_name: string;
  country: string;
  default_locale: string;
  time_zone: string;
  currency: string;
  data_region: string;
  plan_code: string;
  status: "active" | "suspended" | "closed";
  /** Nobody has accepted the current Data Processing Agreement for the organization yet. */
  dpa_pending: boolean;
}
/** Organization closure: data is deleted after the grace period unless an owner cancels. */
export interface ClosureView {
  status: Organization["status"];
  closure: { requested_at: string; purge_after: string; grace_days: number } | null;
}
export interface Brand {
  id: string;
  name: string;
  slug: string;
  is_default: boolean;
  legal_footer_text: string | null;
  footer_address: PostalAddress | null;
  kit: BrandKit;
  archived_at: string | null;
}
export interface PostalAddress {
  lines: string[];
  city?: string;
  region?: string;
  postal_code?: string;
  country: string;
}
export interface Role {
  id: string;
  name: string;
  description: string | null;
  system_key: string | null;
  is_system: boolean;
  permissions: string[];
  member_count?: number;
}
export interface Permission {
  code: string;
  group: string;
  label: string;
  available: boolean;
}
export interface Member {
  id: string;
  user_id: string;
  name: string;
  email: string;
  role_id: string;
  role_name: string;
  role_key: string | null;
  brand_access: "all" | "selected";
  brand_ids: string[] | null;
  status: "active" | "disabled";
  joined_at: string;
}
export interface Invitation {
  id: string;
  email: string;
  role_id: string;
  role_name: string;
  brand_access: "all" | "selected";
  expires_at: string;
  created_at: string;
}
export interface ApiKey {
  id: string;
  name: string;
  prefix: string;
  permissions: string[];
  brand_access: "all" | "selected";
  brand_ids: string[] | null;
  last_used_at: string | null;
  expires_at: string | null;
  revoked_at: string | null;
  created_at: string;
  secret?: string;
}
export interface AuditEntry {
  id: string;
  brand_id: string | null;
  actor_type: string;
  actor_name: string | null;
  action: string;
  subject_type: string;
  subject_id: string | null;
  changes: Record<string, unknown>;
  ip: string | null;
  occurred_at: string;
}
export interface Usage {
  plan_code: string;
  plan_name: string;
  period_start: string;
  limits: Record<string, number | null>;
  usage: Record<string, number>;
}
export interface SessionInfo {
  id: string;
  ip: string | null;
  user_agent: string | null;
  created_at: string;
  last_seen_at: string;
  current: boolean;
}

// ----- audience and consent (Phase 2) -----

export type Channel = "email" | "sms" | "whatsapp";
export interface ChannelState {
  status: "opted_in" | "opted_out" | "not_set";
  basis: string | null;
  reachable: boolean;
  suppressed: boolean;
  marketable: boolean;
}
export interface Contact {
  id: string;
  email: string | null;
  phone: string | null;
  external_id: string | null;
  name: string | null;
  first_name: string | null;
  last_name: string | null;
  company_name: string | null;
  job_title: string | null;
  country: string | null;
  region: string | null;
  city: string | null;
  locale: string | null;
  time_zone: string | null;
  audience_type: "b2b" | "b2c" | null;
  lifecycle_stage: string;
  source: string;
  attributes: Record<string, unknown>;
  version: number;
  created_at: string;
  updated_at: string;
  marketing: Record<Channel, ChannelState> | null;
}
export interface ContactDetail extends Contact {
  tags: { id: string; name: string; color: string | null }[];
  lists: { id: string; name: string; brand_id: string | null; archived_at: string | null }[];
}
export interface Tag {
  id: string;
  name: string;
  color: string | null;
  contact_count: number;
}
export interface ContactList {
  id: string;
  brand_id: string | null;
  name: string;
  description: string | null;
  archived_at: string | null;
  member_count: number;
}
export interface CustomField {
  id: string;
  key: string;
  label: string;
  description: string | null;
  data_type: "text" | "number" | "date" | "datetime" | "boolean" | "url" | "single_select" | "multi_select";
  options: { value: string; label: string }[];
  segmentable: boolean;
  archived_at: string | null;
}
export interface ContactView {
  id: string;
  name: string;
  filters: Record<string, string>;
  shared: boolean;
  mine: boolean;
}
export interface Topic {
  id: string;
  brand_id: string;
  channel: Channel;
  name: string;
  description: string | null;
  default_for_new: boolean;
  archived_at: string | null;
}
export interface ConsentState {
  channels: Record<Channel, ChannelState>;
  topics: {
    topic_id: string;
    name: string;
    brand_id: string;
    channel: Channel;
    archived: boolean;
    status: "opted_in" | "opted_out" | "not_set";
    basis: string | null;
  }[];
  records?: {
    id: string;
    channel: Channel;
    topic_id: string | null;
    topic_name: string | null;
    status: string;
    basis: string | null;
    source: string;
    evidence: Record<string, unknown>;
    actor_type: string;
    occurred_at: string;
  }[];
}
export interface Suppression {
  id: string;
  channel: Channel;
  identifier_hint: string | null;
  contact_id: string | null;
  reason: string;
  note: string | null;
  expires_at: string | null;
  created_at: string;
}

export const LIFECYCLE_STAGES: { value: string; label: string }[] = [
  { value: "subscriber", label: "Subscriber" },
  { value: "lead", label: "Lead" },
  { value: "marketing_qualified", label: "Marketing qualified" },
  { value: "sales_qualified", label: "Sales qualified" },
  { value: "opportunity", label: "Opportunity" },
  { value: "customer", label: "Customer" },
  { value: "evangelist", label: "Evangelist" },
  { value: "other", label: "Other" },
];
export const lifecycleLabel = (v: string) => LIFECYCLE_STAGES.find((s) => s.value === v)?.label ?? v;

// ----------------------------------------------------------------- imports, exports and merges
export interface ImportOptions {
  mode: "upsert" | "create_only" | "update_only";
  blank_values: "ignore" | "clear";
  tag_names: string[];
  list_id: string | null;
  consent: { channel: Channel; status: "opted_in" | "opted_out"; basis: string | null } | null;
}
export interface ContactImport {
  id: string;
  filename: string;
  status: "uploaded" | "queued" | "running" | "completed" | "failed" | "cancelled";
  delimiter: string;
  columns: string[];
  mapping: Record<string, string>;
  options: ImportOptions;
  total_rows: number;
  processed_rows: number;
  created_count: number;
  updated_count: number;
  skipped_count: number;
  failed_count: number;
  consent_kept_count: number;
  error: string | null;
  created_at: string;
  finished_at: string | null;
  error_report_available: boolean;
  preview?: string[][];
}
export interface ImportRowError {
  row_number: number;
  errors: ErrorDetail[];
}
export interface ContactExport {
  id: string;
  kind: "contacts" | "data_subject_access";
  status: "queued" | "running" | "completed" | "failed" | "expired";
  filters: Record<string, unknown>;
  fields: string[];
  contact_id: string | null;
  row_count: number | null;
  error: string | null;
  created_at: string;
  completed_at: string | null;
  expires_at: string | null;
  download_available: boolean;
}
export interface ContactMerge {
  id: string;
  merged_ids: string[];
  undo_until: string;
  undone_at: string | null;
  created_at: string;
  can_undo: boolean;
}

/**
 * Uploads a file: registers it, sends the bytes (straight to object storage with a presigned URL, or
 * through the API with local storage), then confirms it. Returns the file id.
 */
// ----------------------------------------------------------------- segments
export type SegmentNode = SegmentGroup | SegmentCondition;
export interface SegmentGroup {
  type: "group";
  match: "all" | "any";
  conditions: SegmentNode[];
}
export type SegmentCondition =
  | { type: "field"; field: string; operator: string; value?: unknown }
  | { type: "tag"; operator: "has_any" | "has_all" | "has_none"; tag_ids: string[] }
  | { type: "list"; operator: "in_any" | "in_none"; list_ids: string[] }
  | {
      type: "consent";
      channel: Channel;
      topic_id?: string | null;
      operator: "is" | "is_not";
      state: "marketable" | "opted_in" | "opted_out" | "not_set" | "suppressed";
    };
export interface Segment {
  id: string;
  brand_id: string | null;
  name: string;
  description: string | null;
  rules: SegmentGroup;
  version: number;
  time_based: boolean;
  member_count: number;
  refresh_status: "pending" | "refreshing" | "ready" | "failed";
  last_refreshed_at: string | null;
  refresh_error: string | null;
  archived_at: string | null;
  created_at: string;
  updated_at: string;
}
export interface SegmentDetail extends Segment {
  refreshes: {
    version: number;
    trigger: "saved" | "manual" | "scheduled";
    status: "completed" | "failed";
    entered: number;
    exited: number;
    member_count: number;
    duration_ms: number | null;
    error: string | null;
    created_at: string;
  }[];
}
export interface SegmentPerson {
  id: string;
  name: string | null;
  email: string | null;
  phone: string | null;
  external_id: string | null;
}
export interface SegmentEstimate {
  count: number;
  sample: SegmentPerson[];
}

// ----------------------------------------------------------------- tracking
export interface TimelineEntry {
  id: string;
  type: string;
  source: "api" | "outbox" | "browser";
  source_module: string | null;
  properties: Record<string, unknown>;
  anonymous_id: string | null;
  occurred_at: string;
}

export async function uploadFile(
  file: File,
  purpose: "import" | "asset",
  brandId: string | null = null,
  folderId: string | null = null,
) {
  const created = await post<{
    file: { id: string };
    upload: { method: "PUT"; url: string; headers: Record<string, string> };
  }>("/files", {
    filename: file.name,
    // Spreadsheet programs label CSV files differently per system; imports are always read as CSV.
    mime_type: purpose === "import" ? "text/csv" : file.type || "application/octet-stream",
    size_bytes: file.size,
    purpose,
    brand_id: brandId,
  });
  const { id } = created.file;
  // Through the API (local storage): same origin, so the session cookie and CSRF header apply.
  const viaApi = created.upload.url.includes(`/api/v1/files/${id}/content`);
  const headers: Record<string, string> = { ...created.upload.headers };
  if (viaApi) {
    const csrf = csrfToken();
    if (csrf) headers["x-csrf-token"] = decodeURIComponent(csrf);
  }
  let res: Response;
  try {
    res = await fetch(viaApi ? `/api/v1/files/${id}/content` : created.upload.url, {
      method: "PUT",
      headers,
      body: file,
      credentials: viaApi ? "same-origin" : "omit",
    });
  } catch {
    throw new ApiError(0, "network_error", "The upload failed. Check your connection and try again.");
  }
  if (!res.ok) throw new ApiError(res.status, "upload_failed", "The upload failed. Try again.");
  await post(`/files/${id}/complete`);
  // Every uploaded asset goes into the asset library (name, image size), wherever it was uploaded.
  if (purpose === "asset") await post(`/assets/${id}/register`, folderId ? { folder_id: folderId } : {});
  return id;
}

// ----- forms -----
export type FormFieldType =
  | "email"
  | "phone"
  | "text"
  | "textarea"
  | "select"
  | "radio"
  | "checkboxes"
  | "checkbox"
  | "hidden"
  | "consent";
export interface FormField {
  id: string;
  type: FormFieldType;
  label: string;
  required?: boolean;
  placeholder?: string | null;
  help?: string | null;
  maps_to?: string | null;
  options?: { value: string; label: string }[];
  default_value?: string | null;
  consent?: { channel: Channel; topic_id?: string | null; text: string };
  /** Multi-step forms: the step (0-based) the field is on. */
  step?: number;
  /** Shown only when an earlier choice field has one of these values. */
  show_if?: { field: string; values: string[] } | null;
}
export interface FormDefinition {
  title?: string | null;
  description?: string | null;
  submit_label: string;
  fields: FormField[];
  step_titles?: string[] | null;
}
export interface FormSettings {
  success_message: string;
  redirect_url: string | null;
  list_ids: string[];
  tag_ids: string[];
  double_opt_in: "off" | "on" | "countries";
  double_opt_in_countries: string[];
  allowed_origins: string[];
}
export interface Form {
  id: string;
  brand_id: string;
  name: string;
  status: "draft" | "published" | "archived";
  public_key: string;
  definition: FormDefinition;
  settings: FormSettings;
  version: number;
  published_version: number | null;
  has_changes: boolean;
  submission_count: number;
  view_count: number;
  created_at: string;
  updated_at: string;
}
export interface FormSubmission {
  id: string;
  form_version: number;
  contact_id: string | null;
  status: "accepted" | "pending_confirmation" | "confirmed" | "spam";
  data: Record<string, unknown> | null;
  utm: Record<string, string>;
  page_url: string | null;
  spam_reason: string | null;
  created_at: string;
  confirmed_at: string | null;
}
/** What the public form endpoint returns: no contact field mapping, no hidden fields. */
export interface PublicForm {
  key: string;
  brand: string;
  title: string | null;
  description: string | null;
  submit_label: string;
  fields: {
    id: string;
    type: FormFieldType;
    label: string;
    required: boolean;
    placeholder: string | null;
    help: string | null;
    options: { value: string; label: string }[] | null;
    consent_text: string | null;
    step: number;
    show_if: { field: string; values: string[] } | null;
  }[];
  step_titles: string[] | null;
}

// ----- content -----
export interface ContentIssue {
  path: string;
  message: string;
}
export interface EmailTemplateSummary {
  id: string;
  brand_id: string;
  name: string;
  subject: string;
  issue_count: number;
  version: number;
  archived_at: string | null;
  updated_at: string;
}
export interface EmailTemplate extends EmailTemplateSummary {
  preheader: string;
  document: EmailDocument;
  issues: ContentIssue[];
}
export interface EmailPreview {
  issues: ContentIssue[];
  subject: string | null;
  html: string | null;
  text: string | null;
}
export interface LandingPageSummary {
  id: string;
  brand_id: string;
  name: string;
  slug: string;
  status: "draft" | "published" | "unpublished" | "archived";
  title: string;
  issue_count: number;
  has_changes: boolean;
  published_at: string | null;
  version: number;
  updated_at: string;
  public_url: string;
  domain_id: string | null;
}
export interface LandingPage extends LandingPageSummary {
  description: string;
  og_image_file_id: string | null;
  canonical_url: string | null;
  noindex: boolean;
  document: PageDocument;
  issues: ContentIssue[];
  published_version: number | null;
}
export interface LandingPageReport {
  days: number;
  from: string;
  totals: { views: number; visitors: number; submissions: number; conversion_rate: number | null };
  by_day: { day: string; views: number; visitors: number; submissions: number }[];
  sources: { source: string; views: number }[];
  definitions: Record<"views" | "visitors" | "submissions" | "conversion_rate", string>;
}
export interface LandingPageVersion {
  id: string;
  number: number;
  title: string;
  published_at: string;
  published_by_name: string | null;
  live: boolean;
}
export interface PublicLandingPage {
  id: string;
  /** The organization's slug (for the view beacon). */
  org: string;
  title: string;
  description: string;
  og_image_url: string | null;
  canonical_url: string | null;
  noindex: boolean;
  html: string;
  forms: string[];
  brand_name: string;
  url: string;
}

export interface SavedSection {
  id: string;
  brand_id: string;
  name: string;
  section: Section;
}

// ----- Sending (messaging module, Phase 3 slice 3b) -----
export type DnsStatus = "pending" | "verified" | "failed";
export interface DnsRecord {
  purpose: "dkim" | "mail_from_mx" | "mail_from_spf" | "dmarc";
  type: "TXT" | "MX";
  name: string;
  value: string;
  priority?: number;
  required: boolean;
}
export interface SendingDomain {
  id: string;
  domain: string;
  status: DnsStatus;
  dkim_selector: string;
  mail_from_domain: string;
  dkim_status: DnsStatus;
  mail_from_status: DnsStatus;
  dmarc_status: DnsStatus;
  check_details: { found?: Record<string, string[]>; provider_error?: string | null };
  provider_status: string | null;
  last_checked_at: string | null;
  verified_at: string | null;
  created_at: string;
  records: DnsRecord[];
  test_domain: boolean;
}
export interface SenderIdentity {
  id: string;
  brand_id: string | null;
  sending_domain_id: string;
  from_name: string;
  from_email: string;
  reply_to: string | null;
  archived_at: string | null;
  domain: string;
  domain_status: DnsStatus;
}
export interface SendingStatus {
  mode: "capture" | "allowlist" | "live";
  provider: "capture" | "ses";
  allowlist_size: number;
}
export interface CapturedEmailSummary {
  id: string;
  message_id: string | null;
  from_header: string;
  to_address: string;
  subject: string;
  captured_at: string;
}
export interface CapturedEmail extends CapturedEmailSummary {
  reply_to: string | null;
  html: string;
  text: string;
  headers: Record<string, string>;
}
export interface TestSendResult {
  mode: SendingStatus["mode"];
  messages: { id: string; to_address: string; status: string }[];
}
export interface SendingPolicy {
  frequency_cap_count: number | null;
  frequency_cap_days: number;
  quiet_hours_start: string | null;
  quiet_hours_end: string | null;
  max_per_hour: number | null;
  send_tier: {
    tier: number;
    daily_limit: number;
    tiers: number[];
    changed_at: string;
    reason: string | null;
  };
  paused_at: string | null;
  pause_reason: string | null;
  reputation: {
    window_days: number;
    accepted: number;
    delivered: number;
    bounced_hard: number;
    complained: number;
    bounce_rate: number;
    complaint_rate: number;
    limits: { bounce_rate: number; complaint_rate: number };
  };
}
export interface MessageSummary {
  id: string;
  brand_id: string | null;
  category: "marketing" | "transactional" | "test";
  source_type: "test" | "campaign" | "journey";
  source_id: string | null;
  to_address: string;
  subject: string;
  provider: string | null;
  status: string;
  status_reason: string | null;
  status_at: string;
  created_at: string;
}
export interface MessageDetail extends MessageSummary {
  events: { type: string; data: Record<string, string>; occurred_at: string }[];
}

export type CampaignStatus =
  "draft" | "in_review" | "scheduled" | "sending" | "paused" | "completed" | "cancelled" | "failed";
export interface CampaignAudience {
  include_lists: string[];
  include_segments: string[];
  exclude_lists: string[];
  exclude_segments: string[];
}
export interface CampaignSummary {
  id: string;
  brand_id: string;
  name: string;
  status: CampaignStatus;
  status_reason: string | null;
  subject: string;
  scheduled_at: string | null;
  approval_status: "pending" | "approved" | "rejected" | null;
  recipient_count: number | null;
  excluded_count: number | null;
  queued_count: number;
  launched_at: string | null;
  finished_at: string | null;
  archived_at: string | null;
  created_at: string;
  updated_at: string;
}
export interface Campaign extends CampaignSummary {
  objective: string | null;
  sender_identity_id: string | null;
  preheader: string;
  document: EmailDocument;
  template_id: string | null;
  audience: CampaignAudience;
  utm: { source: string; medium: string; campaign: string } | null;
  track_clicks: boolean;
  track_opens: boolean;
  send_time: "organization" | "contact_local";
  submitted_by: string | null;
  approved_by: string | null;
  content_version: number;
  tested_version: number | null;
  exclusions: Record<string, number> | null;
  sending_started_at: string | null;
  ab_test: CampaignAbTest | null;
  ab_decide_at: string | null;
  ab_winner: "a" | "b" | null;
  version: number;
  issues: ContentIssue[];
  audience_names: Record<string, string>;
  reviews: { action: string; comment: string | null; created_at: string; user_name: string | null }[];
  exclusion_labels: Record<string, string>;
  settings: CampaignSettings;
}
export interface CampaignAbTest {
  subject_b: string;
  preheader_b?: string;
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
export interface CampaignSettings {
  approval_required: boolean;
  confirm_threshold: number;
}
export interface ReadinessItem {
  code: string;
  message: string;
  step: "audience" | "sender" | "subject" | "content" | "tracking" | "schedule" | "review" | "sending";
}
export interface CampaignReadiness {
  ready: boolean;
  blocking: ReadinessItem[];
  warnings: ReadinessItem[];
  audience: {
    included: number;
    eligible: number;
    excluded: number;
    exclusions: Record<string, number>;
  } | null;
  confirm_threshold: number;
  requires_typed_count: boolean;
  approval_required: boolean;
  exclusion_labels: Record<string, string>;
}
export interface CampaignRecipient {
  contact_id: string;
  email: string | null;
  status: "pending" | "held" | "queued" | "excluded" | "skipped";
  reason: string | null;
  message_id: string | null;
  variant: "a" | "b" | "rest" | null;
  first_name: string | null;
  last_name: string | null;
}

export interface MetricDefinition {
  label: string;
  formula: string;
  caveat?: string;
}
export interface CampaignReport {
  campaign: {
    id: string;
    name: string;
    status: CampaignStatus;
    subject: string;
    launched_at: string | null;
    sending_started_at: string | null;
    finished_at: string | null;
    track_opens: boolean;
    track_clicks: boolean;
  };
  counts: Record<string, number | null>;
  rates: Record<string, number | null>;
  exclusions: Record<string, number>;
  exclusion_labels: Record<string, string>;
  by_day: { day: string; delivered: number; opened: number; clicked: number; bounced: number }[];
  by_domain: {
    domain: string;
    accepted: number;
    delivered: number;
    bounced: number;
    complained: number;
    opened: number;
    clicked: number;
  }[];
  by_link: { link_id: string; url: string; clicked: number; clicks: number }[];
  ab: {
    test: CampaignAbTest;
    subject_a: string;
    decide_at: string | null;
    winner: "a" | "b" | null;
    decided_at: string | null;
    result: { a?: AbVariantResult; b?: AbVariantResult; reason: string } | null;
    live: { a: AbVariantResult; b: AbVariantResult } | null;
  } | null;
  computed_at: string;
  metrics: Record<string, MetricDefinition>;
}

export interface WebhookEndpoint {
  id: string;
  url: string;
  description: string | null;
  event_types: string[];
  secret_hint: string;
  status: "active" | "disabled";
  consecutive_failures: number;
  last_success_at: string | null;
  last_failure_at: string | null;
  created_at: string;
  version: number;
  /** Only when it was just created or rotated. */
  secret?: string;
}
export interface WebhookDelivery {
  id: string;
  endpoint_id: string;
  event_id: string | null;
  event_type: string;
  status: "pending" | "retrying" | "succeeded" | "failed";
  attempts: number;
  next_attempt_at: string | null;
  last_status: number | null;
  last_error: string | null;
  last_response: string | null;
  last_duration_ms: number | null;
  delivered_at: string | null;
  created_at: string;
}

/** Home (HOME-01 to HOME-03). */
export interface AttentionItem {
  key: string;
  rule: string;
  severity: "critical" | "warning" | "info";
  title: string;
  detail: string;
  action: { label: string; href: string };
}
export interface HomeKpi {
  key: string;
  label: string;
  value: number | null;
  previous: number | null;
  format: "count" | "rate";
  definition: string;
  available: boolean;
}
export interface HomeKpis {
  days: 7 | 30 | 90;
  from: string;
  to: string;
  kpis: HomeKpi[];
}
export interface UpcomingCampaign {
  id: string;
  name: string;
  status: string;
  scheduled_at: string | null;
  send_time: "organization" | "contact_local";
  recipient_count: number | null;
  brand_id: string;
  brand_name: string;
  updated_at: string;
}
export interface HomeUpcoming {
  scheduled: UpcomingCampaign[];
  in_review: UpcomingCampaign[];
}

/** One link of a campaign's content and whether it could be reached (CMP-04). */
export interface LinkCheckResult {
  url: string;
  result: "ok" | "broken" | "unverified";
  status: number | null;
  final_url: string | null;
  error: string | null;
  checked_at: string;
  message: string;
}

// ------------------------------------------------------------------ journeys (Phase 4)

export type JourneyStatus = "draft" | "active" | "paused" | "archived";
export type JourneyRunStatus =
  "active" | "waiting" | "completed" | "exited" | "goal_reached" | "failed" | "cancelled";
export interface Duration {
  amount: number;
  unit: "minutes" | "hours" | "days";
}
export type JourneyTrigger =
  | { type: "contact_created" }
  | { type: "form_submitted"; form_id: string }
  | { type: "list_joined"; list_id: string }
  | { type: "tag_added"; tag_id: string }
  | { type: "segment_entered" | "segment_exited"; segment_id: string }
  | { type: "email_clicked"; campaign_id: string | null }
  | { type: "lifecycle_stage_changed"; to: string | null }
  | { type: "custom_event"; event: string }
  | {
      type: "date";
      /** "created_at", or "custom:<key>" for a date or datetime custom field. */
      field: string;
      match: "anniversary" | "on_date";
      offset_days: number;
      time: string;
    };
export type JourneyCondition =
  | { type: "all" | "any"; conditions: JourneyCondition[] }
  | { type: "not"; condition: JourneyCondition }
  | { type: "lifecycle_stage"; in: string[] }
  | { type: "has_tag"; tag_id: string }
  | { type: "in_list"; list_id: string }
  | { type: "in_segment"; segment_id: string }
  | { type: "clicked_email" | "opened_email"; node_id: string | null }
  | {
      type: "field";
      field: string;
      op: "is_set" | "is_not_set" | "equals" | "not_equals" | "contains";
      value: string | null;
    }
  | { type: "marketable_email" };
export type JourneyWaitEvent =
  | { type: "email_clicked" | "email_opened"; node_id: string | null }
  | { type: "form_submitted"; form_id: string }
  | { type: "tag_added"; tag_id: string }
  | { type: "custom_event"; event: string };
interface NodeBase {
  id: string;
  label?: string;
}
export type JourneyNode = NodeBase &
  (
    | {
        type: "send_email";
        template_id: string;
        sender_identity_id: string;
        track_clicks: boolean;
        track_opens: boolean;
        next: string | null;
      }
    | { type: "add_tag" | "remove_tag"; tag_id: string; next: string | null }
    | { type: "add_to_list" | "remove_from_list"; list_id: string; next: string | null }
    | { type: "set_lifecycle_stage"; stage: string; next: string | null }
    | { type: "update_field"; field: string; value: string | null; next: string | null }
    | { type: "notify"; member_ids: string[]; subject: string; message: string; next: string | null }
    | { type: "wait"; duration: Duration; next: string | null }
    | {
        type: "wait_until";
        time: string;
        days: string[];
        time_zone: "contact" | "organization";
        next: string | null;
      }
    | {
        type: "wait_for_event";
        event: JourneyWaitEvent;
        timeout: Duration;
        next: string | null;
        timeout_next: string | null;
      }
    | { type: "condition"; condition: JourneyCondition; yes: string | null; no: string | null }
    | {
        type: "split";
        branches: { label: string; condition: JourneyCondition; next: string | null }[];
        else_next: string | null;
      }
    | { type: "exit" }
  );
export type JourneyNodeType = JourneyNode["type"];
export interface JourneyDefinition {
  schema_version: 1;
  trigger: JourneyTrigger | null;
  entry: { mode: "once" | "every_time" | "once_per_period"; period_days: number | null };
  goal: JourneyCondition | null;
  exit_when: JourneyCondition | null;
  start: string | null;
  nodes: JourneyNode[];
}
export interface JourneyIssue {
  node_id: string | null;
  path: string;
  message: string;
}
export interface JourneySummary {
  id: string;
  brand_id: string;
  name: string;
  description: string | null;
  status: JourneyStatus;
  trigger_type: string | null;
  published_version: number | null;
  active_runs: number;
  version: number;
  updated_at: string;
}
export interface Journey extends Omit<JourneySummary, "published_version"> {
  draft: JourneyDefinition;
  issues: JourneyIssue[];
  published_version: { id: string; number: number; published_at: string } | null;
  created_at: string;
}
export interface JourneyVersion {
  id: string;
  number: number;
  definition: JourneyDefinition;
  published_at: string;
  published_by_name: string | null;
  active_runs: number;
}
export interface JourneyRun {
  id: string;
  contact_id: string;
  contact_email: string | null;
  version: number;
  status: JourneyRunStatus;
  current_node: string | null;
  wake_at: string | null;
  end_reason: string | null;
  entered_at: string;
  ended_at: string | null;
}
export interface JourneyTrace extends JourneyRun {
  journey_id: string;
  journey_name: string;
  steps: {
    seq: number;
    node_id: string;
    node_type: string;
    outcome: "done" | "skipped" | "waiting" | "failed" | "goal" | "exited";
    reason: string | null;
    next_node: string | null;
    message_id: string | null;
    occurred_at: string;
  }[];
  wait: { node_id: string; event_type: string; timeout_at: string } | null;
}
export interface JourneyStats {
  totals: Record<
    "entered" | "active" | "waiting" | "completed" | "goal_reached" | "exited" | "failed" | "cancelled",
    number
  >;
  failure_rate: number;
  nodes: Record<string, { now: number; passed: number; skipped: number; failed: number }>;
}
export interface JourneyTestResult {
  outcome: string;
  steps: { node_id: string; node_type: string; outcome: string; reason: string }[];
  emails: { node_id: string; subject: string }[];
  sent_to: string | null;
}
export interface JourneyPlaybook {
  key: string;
  name: string;
  description: string;
  needs: ("form" | "segment" | "tag")[];
  emails: string[];
}
export interface JourneyReport {
  period: { days: number; from: string; to: string; time_zone: string };
  outcome: Record<
    "entered" | "in_progress" | "completed" | "goal_reached" | "exited" | "failed" | "cancelled",
    number
  >;
  conversion_rate: number | null;
  by_day: { day: string; entered: number; goal_reached: number }[];
  steps: {
    node_id: string;
    type: string;
    label: string | null;
    reached: number;
    done: number;
    skipped: number;
    failed: number;
  }[];
  emails: {
    node_id: string;
    label: string | null;
    subject: string | null;
    track_opens: boolean;
    sent: number;
    delivered: number;
    bounced: number;
    complained: number;
    opened: number;
    clicked: number;
    delivery_rate: number | null;
    open_rate: number | null;
    click_rate: number | null;
  }[];
}

export interface TrackingSite {
  id: string;
  name: string;
  public_key: string;
  allowed_origins: string[];
  consent_mode: "opt_in" | "opt_out";
  status: "active" | "disabled";
  event_count: string;
  last_event_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface PageDomain {
  id: string;
  hostname: string;
  status: "pending" | "verified";
  verified_at: string | null;
  last_checked_at: string | null;
  last_error: string | null;
  created_at: string;
  records: { type: "TXT" | "CNAME"; name: string; value: string }[];
}

// ----- asset library (Phase 6) -----
export interface AssetFolder {
  id: string;
  brand_id: string | null;
  parent_id: string | null;
  name: string;
  created_at: string;
}
export interface Asset {
  id: string;
  brand_id: string | null;
  filename: string;
  mime_type: string;
  size_bytes: number;
  created_at: string;
  name: string;
  alt_text: string;
  tags: string[];
  folder_id: string | null;
  width: number | null;
  height: number | null;
  in_library: boolean;
}
export interface AssetDetail extends Asset {
  used_in: {
    type: "email_template" | "saved_section" | "landing_page" | "brand_kit" | "campaign";
    id: string;
    name: string;
  }[];
}

// ----- social -----
export type SocialNetwork = "linkedin" | "facebook" | "instagram" | "x";
export type SocialPostStatus = "draft" | "in_review" | "approved" | "archived";
export interface SocialNetworkRules {
  key: SocialNetwork;
  label: string;
  maxChars: number;
  maxImages: number;
  needsImage: boolean;
}
export interface SocialPost {
  id: string;
  brand_id: string;
  networks: SocialNetwork[];
  body: string;
  media_file_ids: string[];
  link_url: string | null;
  scheduled_at: string | null;
  status: SocialPostStatus;
  issue_count: number;
  review_note: string | null;
  submitted_by: string | null;
  submitted_at: string | null;
  approved_by: string | null;
  approved_at: string | null;
  publish_status: SocialPublishStatus | null;
  version: number;
  created_at: string;
  updated_at: string;
}
export type SocialPublishStatus = "scheduled" | "publishing" | "published" | "partially_published" | "failed";
export type ConnectionStatus = "connected" | "disconnected" | "not_configured";
export interface SocialConnection {
  network: SocialNetwork;
  label: string;
  provider: string | null;
  status: ConnectionStatus;
  message: string;
}
export interface SocialPublication {
  network: SocialNetwork;
  status: "scheduled" | "publishing" | "published" | "failed";
  provider: string;
  provider_post_id: string | null;
  provider_url: string | null;
  error_code: string | null;
  error_message: string | null;
  attempts: number;
  scheduled_at: string;
  published_at: string | null;
}
export interface ChannelsOverview {
  email: {
    status: "available" | "connected" | "not_configured";
    detail: string;
    message: string;
    verified_domains: number;
  };
  social: SocialConnection[];
  sms: { status: ConnectionStatus; provider: string | null; message: string };
  whatsapp: { status: ConnectionStatus; provider: string | null; message: string };
}
export interface SocialPostDetail extends SocialPost {
  issues: ErrorDetail[];
}

// ----- text messages -----
export type TextChannel = "sms" | "whatsapp";
export interface TextLength {
  encoding: "gsm7" | "ucs2";
  units: number;
  parts: number;
  remaining: number;
}
export interface TextTemplate {
  id: string;
  brand_id: string;
  channel: TextChannel;
  name: string;
  body: string;
  whatsapp_category: "marketing" | "utility" | null;
  language: string;
  issue_count: number;
  archived_at: string | null;
  version: number;
  created_at: string;
  updated_at: string;
}
export interface TextEvaluation {
  issues: ErrorDetail[];
  text: string;
  length: TextLength;
}
export type TextTemplateDetail = TextTemplate & TextEvaluation;
export interface CapturedText {
  id: string;
  template_id: string | null;
  channel: TextChannel;
  to_phone: string;
  body: string;
  encoding: "gsm7" | "ucs2" | null;
  parts: number | null;
  captured_at: string;
}

// ----- analytics -----
export interface EmailTotals {
  sent: number;
  delivered: number;
  opened: number;
  clicked: number;
  unsubscribed: number;
  bounced: number;
  complained: number;
}
export interface SourcePerformance {
  id: string;
  name: string;
  sent: number;
  delivered: number;
  opened: number;
  clicked: number;
  unsubscribed: number;
}
export interface AnalyticsOverview {
  period: { days: number; from: string; to: string; time_zone: string };
  email: { current: EmailTotals; previous: EmailTotals };
  by_day: { day: string; sent: number; opened: number; clicked: number }[];
  campaigns: SourcePerformance[];
  journeys: SourcePerformance[];
  definitions: Record<keyof EmailTotals, string>;
}
export type HealthStatus = "good" | "watch" | "poor" | "not_enough_data";
export interface MarketingHealth {
  period: { days: number; from: string; to: string };
  score: number | null;
  signs: {
    key: string;
    label: string;
    value: number | null;
    status: HealthStatus;
    target: string;
    advice: string;
  }[];
}
export interface CreditedSource {
  source_type: "campaign" | "journey";
  id: string;
  name: string;
  conversions: number;
  values: { currency: string; value: string }[];
}
export interface RevenueReport {
  period: { days: number; from: string; to: string };
  window_days: number;
  conversions: number;
  attributed: number;
  values: { currency: string; value: string }[];
  last_touch: CreditedSource[];
  first_touch: CreditedSource[];
}
