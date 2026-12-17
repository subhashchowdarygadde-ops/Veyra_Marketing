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
export const patch = async <T>(path: string, body: unknown) => (await api<T>("PATCH", path, body)).data;
export const del = async (path: string) => {
  await api("DELETE", path);
};

// ----- API shapes used by the screens -----

export interface Me {
  id: string;
  email: string;
  name: string;
  locale: string | null;
  time_zone: string | null;
  email_verified: boolean;
  mfa_enabled: boolean;
}
export interface Membership {
  organization_id: string;
  slug: string;
  display_name: string;
  member_id: string;
  role_id: string;
  status: string;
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
}
export interface Brand {
  id: string;
  name: string;
  slug: string;
  is_default: boolean;
  legal_footer_text: string | null;
  archived_at: string | null;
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
