import type { ErrorDetail } from "../../../shared/errors.js";

/**
 * Forms (forms module): what a form is made of and how a submission maps onto a contact. Pure; the
 * application layer checks ids (lists, tags, topics, custom fields) against the database.
 */
export type Channel = "email" | "sms" | "whatsapp";
export type FieldType =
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
  /** Stable key of the answer in submissions; also the input name. */
  id: string;
  type: FieldType;
  label: string;
  required?: boolean;
  placeholder?: string | null;
  help?: string | null;
  /** Contact field the answer is saved to: a standard field or attributes.<custom key>. */
  maps_to?: string | null;
  options?: { value: string; label: string }[];
  /** Hidden fields only. */
  default_value?: string | null;
  /** Consent checkboxes only: never pre-ticked. */
  consent?: { channel: Channel; topic_id?: string | null; text: string };
  /** Multi-step forms: the step (0-based) the field is on. Steps follow the order of the fields. */
  step?: number;
  /**
   * Conditional fields: shown (and checked, and saved) only when an earlier choice field has one of
   * these values. For a single checkbox the values are "true" or "false".
   */
  show_if?: { field: string; values: string[] } | null;
}

/** Whether a field is shown, given the answers so far (also used by the browser renderers). */
export function isShown(field: FormField, values: Record<string, unknown>): boolean {
  if (!field.show_if) return true;
  const v = values[field.show_if.field];
  const given = Array.isArray(v) ? v.map(String) : v === undefined || v === null ? [] : [String(v)];
  return field.show_if.values.some((x) => given.includes(x));
}

export interface FormDefinition {
  title?: string | null;
  description?: string | null;
  submit_label: string;
  fields: FormField[];
  /** Multi-step forms: one title per step, empty for none (steps = the highest field step + 1). */
  step_titles?: string[] | null;
}

export interface FormSettings {
  success_message: string;
  /** https URL to send people to after submitting, instead of the message. */
  redirect_url: string | null;
  list_ids: string[];
  tag_ids: string[];
  /** off: consent is recorded at once; on: always confirm by email; countries: only for these countries. */
  double_opt_in: "off" | "on" | "countries";
  double_opt_in_countries: string[];
  /** Sites (https origins) that may embed the form. The hosted page always may. */
  allowed_origins: string[];
}

export const MAPPABLE_FIELDS = [
  "email",
  "phone",
  "first_name",
  "last_name",
  "company_name",
  "job_title",
  "country",
  "region",
  "city",
  "locale",
] as const;

export const LIMITS = {
  fields: 30,
  options: 100,
  labelLength: 200,
  consentText: 1000,
  valueLength: 2000,
  origins: 20,
  steps: 10,
  stepTitle: 120,
};
const CHOICE_TYPES = new Set<FieldType>(["select", "radio", "checkboxes", "checkbox"]);
const FIELD_ID = /^[a-z][a-z0-9_]{0,39}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const COUNTRY = /^[A-Z]{2}$/;

export const DEFAULT_SETTINGS: FormSettings = {
  success_message: "Thank you. You are signed up.",
  redirect_url: null,
  list_ids: [],
  tag_ids: [],
  double_opt_in: "off",
  double_opt_in_countries: [],
  allowed_origins: [],
};

export const DEFAULT_DEFINITION: FormDefinition = {
  title: null,
  description: null,
  submit_label: "Sign up",
  fields: [{ id: "email", type: "email", label: "Email", required: true, maps_to: "email" }],
};

const isHttps = (v: string) => {
  try {
    const u = new URL(v);
    return u.protocol === "https:";
  } catch {
    return false;
  }
};

/** The origin (scheme, host and port) of an https URL, or null. */
export function originOf(v: string): string | null {
  try {
    const u = new URL(v);
    if (
      u.protocol !== "https:" &&
      !(u.protocol === "http:" && ["localhost", "127.0.0.1"].includes(u.hostname))
    )
      return null;
    return u.origin;
  } catch {
    return null;
  }
}

/**
 * Checks a form's structure. `customFields` maps custom field keys to their type, for fields that map
 * to attributes.<key>. Returns errors by path (definition.fields.2.label) and the ids it refers to.
 */
export function validateForm(
  definition: FormDefinition,
  settings: FormSettings,
  customFields: Map<string, string>,
): { errors: ErrorDetail[]; topicIds: Set<string> } {
  const errors: ErrorDetail[] = [];
  const topicIds = new Set<string>();
  const err = (field: string, message: string, code = "invalid") => errors.push({ field, code, message });
  const fields = definition.fields ?? [];
  if (fields.length === 0) err("definition.fields", "Add at least one field", "required");
  if (fields.length > LIMITS.fields) err("definition.fields", `A form has at most ${LIMITS.fields} fields`);
  const ids = new Set<string>();
  const mapped = new Set<string>();
  fields.forEach((f, i) => {
    const p = `definition.fields.${i}`;
    if (!FIELD_ID.test(f.id ?? "")) err(`${p}.id`, "Use lower case letters, digits and underscores");
    else if (ids.has(f.id)) err(`${p}.id`, "Each field needs its own key", "duplicate");
    ids.add(f.id);
    if (!f.label?.trim() || f.label.length > LIMITS.labelLength) err(`${p}.label`, "Enter a label");
    const target = f.maps_to ?? null;
    if (f.type === "consent") {
      if (target) err(`${p}.maps_to`, "Consent is recorded in the consent ledger, not a contact field");
      if (!f.consent || !["email", "sms", "whatsapp"].includes(f.consent.channel))
        err(`${p}.consent.channel`, "Choose a channel");
      if (!f.consent?.text?.trim() || f.consent.text.length > LIMITS.consentText)
        err(`${p}.consent.text`, "Enter the consent wording people agree to");
      if (f.consent?.topic_id) {
        if (!UUID.test(f.consent.topic_id)) err(`${p}.consent.topic_id`, "Invalid topic");
        else topicIds.add(f.consent.topic_id);
      }
      return;
    }
    if (f.type === "email" && target !== "email")
      err(`${p}.maps_to`, "An email field saves to the contact's email");
    if (f.type === "phone" && target !== "phone")
      err(`${p}.maps_to`, "A phone field saves to the contact's phone");
    if (target) {
      const custom = target.startsWith("attributes.") ? target.slice("attributes.".length) : null;
      if (
        custom !== null ? !customFields.has(custom) : !(MAPPABLE_FIELDS as readonly string[]).includes(target)
      )
        err(`${p}.maps_to`, "No such contact field");
      else if (mapped.has(target))
        err(`${p}.maps_to`, "Two fields save to the same contact field", "duplicate");
      mapped.add(target);
      if (custom !== null && f.type === "checkboxes" && customFields.get(custom) !== "multi_select")
        err(`${p}.maps_to`, "Several choices can only be saved to a multi-select field");
    } else if (f.type === "hidden") err(`${p}.maps_to`, "A hidden field must save to a contact field");
    if (["select", "radio", "checkboxes"].includes(f.type)) {
      const opts = f.options ?? [];
      if (opts.length === 0 || opts.length > LIMITS.options) err(`${p}.options`, "Add the choices");
      else if (opts.some((o) => !o.value?.trim() || !o.label?.trim()))
        err(`${p}.options`, "Every choice needs a value and a label");
    }
  });
  if (!mapped.has("email") && !mapped.has("phone"))
    err(
      "definition.fields",
      "A form needs an email or phone field to know who submitted it",
      "identifier_required",
    );
  for (const [i, f] of fields.entries()) {
    if (f.type !== "consent" || !f.consent) continue;
    const need = f.consent.channel === "email" ? "email" : "phone";
    if (!mapped.has(need))
      err(`definition.fields.${i}.consent.channel`, `Add a ${need} field for this consent`);
  }
  if (!definition.submit_label?.trim()) err("definition.submit_label", "Enter the button text");

  // Steps and conditions.
  let step = 0;
  fields.forEach((f, i) => {
    const p = `definition.fields.${i}`;
    const s = f.step ?? 0;
    if (!Number.isInteger(s) || s < 0 || s >= LIMITS.steps)
      err(`${p}.step`, `Use a step from 1 to ${LIMITS.steps}`);
    else if (s < step || s > step + 1)
      err(
        `${p}.step`,
        "Steps follow the order of the fields: keep each step's fields together, without gaps",
      );
    else step = s;
    if (i === 0 && s !== 0) err(`${p}.step`, "The first field is on the first step");
    if (!f.show_if) return;
    const at = fields.findIndex((x) => x.id === f.show_if!.field);
    const source = at >= 0 ? fields[at]! : null;
    if (!source || at >= i) err(`${p}.show_if.field`, "Choose a field above this one");
    else if (!CHOICE_TYPES.has(source.type) || source.show_if)
      err(`${p}.show_if.field`, "Conditions can use a choice field that is always shown");
    else {
      const allowed =
        source.type === "checkbox"
          ? new Set(["true", "false"])
          : new Set((source.options ?? []).map((o) => o.value));
      if (!f.show_if.values?.length || f.show_if.values.some((v) => !allowed.has(v)))
        err(`${p}.show_if.values`, "Choose one or more of that field's options");
    }
    if (f.maps_to === "email" || f.maps_to === "phone" || f.type === "hidden")
      err(`${p}.show_if`, "Email, phone and hidden fields are always included");
  });
  const steps = step + 1;
  const titles = definition.step_titles ?? [];
  if (titles.length > 0 && titles.length !== steps)
    err("definition.step_titles", `Give one title per step (${steps}); leave a title empty for none`);
  if (titles.some((t) => typeof t !== "string" || t.length > LIMITS.stepTitle))
    err("definition.step_titles", "Step titles are at most 120 characters");

  if (!settings.success_message?.trim() && !settings.redirect_url)
    err("settings.success_message", "Enter a message or a page to show after submitting");
  if (settings.redirect_url && !isHttps(settings.redirect_url))
    err("settings.redirect_url", "Use an https:// address");
  if (!["off", "on", "countries"].includes(settings.double_opt_in))
    err("settings.double_opt_in", "Choose off, on or countries");
  if (settings.double_opt_in === "countries" && settings.double_opt_in_countries.length === 0)
    err("settings.double_opt_in_countries", "Choose the countries that need confirmation");
  if (settings.double_opt_in_countries.some((c) => !COUNTRY.test(c)))
    err("settings.double_opt_in_countries", "Use two-letter country codes");
  if (settings.allowed_origins.length > LIMITS.origins)
    err("settings.allowed_origins", `At most ${LIMITS.origins} sites`);
  settings.allowed_origins.forEach((o, i) => {
    if (originOf(o) !== o)
      err(`settings.allowed_origins.${i}`, "Use an origin such as https://www.example.com");
  });
  return { errors, topicIds };
}

export interface ParsedSubmission {
  /** Values for the contact (as ContactInput); custom fields under attributes. */
  contact: Record<string, unknown> & { attributes: Record<string, unknown> };
  /** Consent boxes that were ticked. */
  consents: { channel: Channel; topic_id: string | null; text: string; field_id: string }[];
  /** What was submitted, by field key (kept with the submission). */
  data: Record<string, unknown>;
  errors: ErrorDetail[];
}

/** Maps submitted values onto the published form. Unknown keys are ignored. */
export function parseSubmission(
  definition: FormDefinition,
  values: Record<string, unknown>,
): ParsedSubmission {
  const out: ParsedSubmission = { contact: { attributes: {} }, consents: [], data: {}, errors: [] };
  const err = (field: string, message: string, code = "invalid") => out.errors.push({ field, code, message });
  for (const f of definition.fields) {
    // Fields whose condition is not met are ignored, as if they were not on the form.
    if (!isShown(f, out.data)) continue;
    const raw = f.type === "hidden" ? (f.default_value ?? values[f.id]) : values[f.id];
    let value: unknown;
    if (f.type === "consent" || f.type === "checkbox")
      value = raw === true || raw === "true" || raw === "on" || raw === "1";
    else if (f.type === "checkboxes")
      value = (Array.isArray(raw) ? raw : typeof raw === "string" && raw ? [raw] : []).filter(
        (v): v is string => typeof v === "string",
      );
    else value = typeof raw === "string" ? raw.trim() : raw === undefined || raw === null ? "" : String(raw);

    const empty = value === "" || value === false || (Array.isArray(value) && value.length === 0);
    if (f.required && empty) {
      err(f.id, f.type === "consent" ? "Tick the box to continue" : "This field is required", "required");
      continue;
    }
    if (typeof value === "string" && value.length > LIMITS.valueLength) {
      err(f.id, "This answer is too long");
      continue;
    }
    if (f.options && !empty) {
      const allowed = new Set(f.options.map((o) => o.value));
      const chosen = Array.isArray(value) ? value : [value];
      if (!chosen.every((v) => allowed.has(v as string))) {
        err(f.id, "Choose one of the options");
        continue;
      }
    }
    if (f.type === "consent") {
      if (value && f.consent)
        out.consents.push({
          channel: f.consent.channel,
          topic_id: f.consent.topic_id ?? null,
          text: f.consent.text,
          field_id: f.id,
        });
      out.data[f.id] = value;
      continue;
    }
    out.data[f.id] = value;
    if (empty || !f.maps_to) continue;
    if (f.maps_to.startsWith("attributes."))
      out.contact.attributes[f.maps_to.slice("attributes.".length)] = value;
    else out.contact[f.maps_to] = f.maps_to === "country" ? String(value).toUpperCase() : value;
  }
  return out;
}

/**
 * Whether a submission must be confirmed by email before consent is recorded. In "countries" mode a
 * contact whose country is unknown confirms too: the safer reading when the law may require it.
 */
export function needsDoubleOptIn(settings: FormSettings, country: string | null): boolean {
  if (settings.double_opt_in === "on") return true;
  if (settings.double_opt_in === "countries")
    return !country || settings.double_opt_in_countries.includes(country);
  return false;
}
