/**
 * Application errors map 1:1 onto the ecosystem error format (docs/api/API_DOCUMENTATION.md §1).
 */
export type ErrorCode =
  | "validation_failed"
  | "unauthenticated"
  | "mfa_required"
  | "forbidden"
  | "not_found"
  | "conflict"
  | "invalid_state_transition"
  | "idempotency_mismatch"
  | "rate_limited"
  | "csrf_failed"
  | "limit_exceeded"
  | "unavailable"
  | "provider_not_connected"
  | "internal_error";

const STATUS: Record<ErrorCode, number> = {
  validation_failed: 422,
  unauthenticated: 401,
  mfa_required: 401,
  forbidden: 403,
  not_found: 404,
  conflict: 409,
  invalid_state_transition: 409,
  idempotency_mismatch: 422,
  rate_limited: 429,
  csrf_failed: 403,
  limit_exceeded: 402,
  unavailable: 503,
  provider_not_connected: 409,
  internal_error: 500,
};

export interface ErrorDetail {
  field?: string;
  code: string;
  message: string;
}

export class AppError extends Error {
  readonly status: number;
  constructor(
    readonly code: ErrorCode,
    message: string,
    readonly details: ErrorDetail[] = [],
  ) {
    super(message);
    this.name = "AppError";
    this.status = STATUS[code];
  }
}

export const notFound = (what: string) => new AppError("not_found", `${what} not found`);
export const forbidden = (message = "You do not have permission to do this") =>
  new AppError("forbidden", message);
export const conflict = (message: string, details: ErrorDetail[] = []) =>
  new AppError("conflict", message, details);
export const validation = (message: string, details: ErrorDetail[] = []) =>
  new AppError("validation_failed", message, details);
