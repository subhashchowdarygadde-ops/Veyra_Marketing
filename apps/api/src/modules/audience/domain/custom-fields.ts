import type { ErrorDetail } from "../../../shared/errors.js";

export type CustomFieldType =
  "text" | "number" | "date" | "datetime" | "boolean" | "url" | "single_select" | "multi_select";

export interface FieldDef {
  key: string;
  label: string;
  data_type: CustomFieldType;
  options: { value: string; label: string }[];
  archived_at: Date | null;
}

/** Keys of standard contact fields; a custom field cannot reuse them (imports map both). */
export const RESERVED_KEYS = new Set([
  "id",
  "email",
  "phone",
  "external_id",
  "first_name",
  "last_name",
  "name",
  "company_name",
  "job_title",
  "country",
  "region",
  "city",
  "locale",
  "time_zone",
  "audience_type",
  "lifecycle_stage",
  "source",
  "tags",
  "lists",
  "created_at",
  "updated_at",
]);

export const MAX_CUSTOM_FIELDS = 200;
const MAX_TEXT = 2000;
const MAX_MULTI = 50;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function isRealDate(v: string): boolean {
  if (!DATE_RE.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

/**
 * Validates custom attribute values against the organization's field definitions and returns the
 * stored form. `null` removes a value. Unknown or archived keys are refused, so a typo never creates a
 * field silently. Dates are calendar dates (YYYY-MM-DD) with no time zone, numbers are finite.
 */
export function validateAttributes(
  defs: readonly FieldDef[],
  input: Record<string, unknown>,
): { values: Record<string, unknown>; errors: ErrorDetail[] } {
  const byKey = new Map(defs.map((d) => [d.key, d]));
  const values: Record<string, unknown> = {};
  const errors: ErrorDetail[] = [];
  for (const [key, raw] of Object.entries(input)) {
    const field = `attributes.${key}`;
    const def = byKey.get(key);
    if (!def || def.archived_at) {
      errors.push({ field, code: "unknown_field", message: "No such custom field" });
      continue;
    }
    if (raw === null || raw === "") {
      values[key] = null;
      continue;
    }
    const bad = (message: string) => errors.push({ field, code: "invalid", message });
    const allowed = new Set(def.options.map((o) => o.value));
    switch (def.data_type) {
      case "text":
        if (typeof raw !== "string") bad("Enter text");
        else if (raw.length > MAX_TEXT) bad(`Use at most ${MAX_TEXT} characters`);
        else values[key] = raw;
        break;
      case "number": {
        const n =
          typeof raw === "number" ? raw : typeof raw === "string" && raw.trim() !== "" ? Number(raw) : NaN;
        if (!Number.isFinite(n)) bad("Enter a number");
        else values[key] = n;
        break;
      }
      case "date":
        if (typeof raw !== "string" || !isRealDate(raw)) bad("Enter a date as YYYY-MM-DD");
        else values[key] = raw;
        break;
      case "datetime": {
        // An instant: must carry its offset (or Z) so it means the same moment everywhere; stored in UTC.
        const d = typeof raw === "string" && /(?:Z|[+-]\d{2}:\d{2})$/.test(raw) ? new Date(raw) : null;
        if (!d || Number.isNaN(d.getTime()))
          bad("Enter a date and time with its offset, for example 2027-03-01T09:30:00+05:30");
        else values[key] = d.toISOString();
        break;
      }
      case "url": {
        let u: URL | null;
        try {
          u = typeof raw === "string" && raw.length <= MAX_TEXT ? new URL(raw) : null;
        } catch {
          u = null;
        }
        if (!u || (u.protocol !== "https:" && u.protocol !== "http:"))
          bad("Enter a web address starting with https://");
        else values[key] = u.toString();
        break;
      }
      case "boolean":
        if (typeof raw === "boolean") values[key] = raw;
        else if (raw === "true" || raw === "false") values[key] = raw === "true";
        else bad("Enter true or false");
        break;
      case "single_select":
        if (typeof raw !== "string" || !allowed.has(raw)) bad("Choose one of the field's options");
        else values[key] = raw;
        break;
      case "multi_select": {
        const list = Array.isArray(raw) ? raw : null;
        if (!list || list.length > MAX_MULTI || !list.every((v) => typeof v === "string" && allowed.has(v)))
          bad("Choose from the field's options");
        else values[key] = [...new Set(list as string[])];
        break;
      }
    }
  }
  return { values, errors };
}

/** Merges validated changes into stored attributes (null deletes the key). */
export function applyAttributes(
  current: Record<string, unknown>,
  changes: Record<string, unknown>,
): Record<string, unknown> {
  const next = { ...current };
  for (const [k, v] of Object.entries(changes)) {
    if (v === null) delete next[k];
    else next[k] = v;
  }
  return next;
}
