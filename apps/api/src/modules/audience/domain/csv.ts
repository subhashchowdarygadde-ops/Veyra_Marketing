import type { ErrorDetail } from "../../../shared/errors.js";
import type { CustomFieldType, FieldDef } from "./custom-fields.js";

/**
 * CSV rules for imports and exports (audience module). Pure functions: no I/O.
 */

/** Standard fields a CSV column can be mapped to. Custom fields are `attributes.<key>`. */
export const IMPORT_TARGETS = [
  "email",
  "phone",
  "external_id",
  "first_name",
  "last_name",
  "company_name",
  "job_title",
  "country",
  "region",
  "city",
  "locale",
  "time_zone",
  "audience_type",
  "lifecycle_stage",
  "tags",
] as const;
export type StandardTarget = (typeof IMPORT_TARGETS)[number];

/** Header spellings recognised when a mapping is suggested (compared lower-case, without spaces). */
const SYNONYMS: Record<StandardTarget, string[]> = {
  email: ["email", "emailaddress", "e-mail", "mail", "workemail"],
  phone: ["phone", "phonenumber", "mobile", "mobilenumber", "cell", "telephone", "whatsapp"],
  external_id: ["externalid", "customerid", "crmid", "id", "userid"],
  first_name: ["firstname", "givenname", "first", "fname"],
  last_name: ["lastname", "surname", "familyname", "last", "lname"],
  company_name: ["company", "companyname", "organization", "organisation", "account", "accountname"],
  job_title: ["jobtitle", "title", "position", "role", "designation"],
  country: ["country", "countrycode"],
  region: ["region", "state", "province", "county"],
  city: ["city", "town"],
  locale: ["locale", "language", "lang"],
  time_zone: ["timezone", "tz"],
  audience_type: ["audiencetype", "type"],
  lifecycle_stage: ["lifecyclestage", "stage", "lifecycle"],
  tags: ["tags", "tag", "labels"],
};

function squash(header: string): string {
  return header.toLowerCase().replace(/[\s_.]+/g, "");
}

/** Suggests a target for each header (column index → target); columns it cannot place are left out. */
export function suggestMapping(
  headers: readonly string[],
  fields: readonly FieldDef[],
): Record<string, string> {
  const out: Record<string, string> = {};
  const used = new Set<string>();
  headers.forEach((h, i) => {
    const key = squash(h);
    let target: string | undefined = (Object.keys(SYNONYMS) as StandardTarget[]).find((t) =>
      SYNONYMS[t].includes(key),
    );
    if (!target) {
      const f = fields.find((d) => !d.archived_at && (squash(d.key) === key || squash(d.label) === key));
      if (f) target = `attributes.${f.key}`;
    }
    if (target && !used.has(target)) {
      used.add(target);
      out[String(i)] = target;
    }
  });
  return out;
}

/** Checks a mapping against the file's columns and the organization's custom fields. */
export function validateMapping(
  mapping: Record<string, string>,
  columnCount: number,
  fields: readonly FieldDef[],
): ErrorDetail[] {
  const errors: ErrorDetail[] = [];
  const seen = new Set<string>();
  const active = new Set(fields.filter((f) => !f.archived_at).map((f) => f.key));
  for (const [col, target] of Object.entries(mapping)) {
    const field = `mapping.${col}`;
    const idx = Number(col);
    if (!Number.isInteger(idx) || idx < 0 || idx >= columnCount)
      errors.push({ field, code: "invalid", message: "No such column in the file" });
    else if (target.startsWith("attributes.")) {
      if (!active.has(target.slice("attributes.".length)))
        errors.push({ field, code: "unknown_field", message: "No such custom field" });
    } else if (!(IMPORT_TARGETS as readonly string[]).includes(target))
      errors.push({ field, code: "invalid", message: "Choose a contact field" });
    if (seen.has(target)) errors.push({ field, code: "duplicate", message: "Two columns map to this field" });
    seen.add(target);
  }
  if (![...seen].some((t) => t === "email" || t === "phone" || t === "external_id"))
    errors.push({
      field: "mapping",
      code: "required",
      message: "Map a column to email, phone or external id so contacts can be matched",
    });
  return errors;
}

const TRUE = new Set(["true", "yes", "y", "1"]);
const FALSE = new Set(["false", "no", "n", "0"]);

/**
 * Turns the text of a CSV cell into the value a custom field expects. Validation itself is done by
 * validateAttributes, so a bad value is reported the same way as through the API.
 */
export function coerceCell(type: CustomFieldType, raw: string): unknown {
  const v = raw.trim();
  switch (type) {
    case "number":
      return v === "" ? v : Number(v);
    case "boolean": {
      const l = v.toLowerCase();
      return TRUE.has(l) ? true : FALSE.has(l) ? false : v;
    }
    case "multi_select":
      return v
        .split(/[;,]/)
        .map((x) => x.trim())
        .filter(Boolean);
    default:
      return v;
  }
}

/** Tag names in one cell, separated by commas or semicolons. */
export function splitTags(raw: string): string[] {
  return raw
    .split(/[;,]/)
    .map((t) => t.trim())
    .filter(Boolean);
}

/**
 * One CSV cell for an export or error report. Spreadsheet programs run cells that start with =, +, -,
 * @, tab or carriage return as formulas, so such cells get a leading apostrophe (OWASP CSV injection).
 */
export function csvCell(value: unknown): string {
  if (value === null || value === undefined) return "";
  let s =
    value instanceof Date
      ? value.toISOString()
      : Array.isArray(value)
        ? value.join("; ")
        : typeof value === "object"
          ? JSON.stringify(value)
          : String(value);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) || s !== s.trim() ? `"${s.replace(/"/g, '""')}"` : s;
}

export function csvLine(values: readonly unknown[]): string {
  return `${values.map(csvCell).join(",")}\r\n`;
}
