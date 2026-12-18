/**
 * Personalization variables (ADR-0009): the only values a template can read. Rendering builds a
 * context with exactly these, so nothing else about the contact, the organization or the system is
 * reachable from a template. Custom contact fields are added per organization as
 * contact.attributes.<key>.
 */
export interface Variable {
  path: string;
  label: string;
  /** "url" variables may stand alone as a link's address. */
  kind: "text" | "url";
  /** Shown in previews when no contact is chosen. */
  sample: string;
}

export const VARIABLES: readonly Variable[] = [
  { path: "contact.first_name", label: "First name", kind: "text", sample: "Asha" },
  { path: "contact.last_name", label: "Last name", kind: "text", sample: "Rao" },
  { path: "contact.email", label: "Email", kind: "text", sample: "asha.rao@example.com" },
  { path: "contact.phone", label: "Phone", kind: "text", sample: "+919876543210" },
  { path: "contact.company_name", label: "Company", kind: "text", sample: "Nimbus Labs" },
  { path: "contact.job_title", label: "Job title", kind: "text", sample: "Head of Growth" },
  { path: "contact.city", label: "City", kind: "text", sample: "Bengaluru" },
  { path: "contact.region", label: "Region", kind: "text", sample: "Karnataka" },
  { path: "contact.country", label: "Country code", kind: "text", sample: "IN" },
  { path: "organization.name", label: "Organization name", kind: "text", sample: "Your organization" },
  { path: "brand.name", label: "Brand name", kind: "text", sample: "Your brand" },
  {
    path: "unsubscribe_url",
    label: "Unsubscribe link",
    kind: "url",
    sample: "https://example.com/unsubscribe",
  },
  {
    path: "preferences_url",
    label: "Preference centre link",
    kind: "url",
    sample: "https://example.com/preferences",
  },
];

/** Liquid filters a template may use. Anything else is refused when the template is saved. */
export const ALLOWED_FILTERS: readonly string[] = [
  "default",
  "upcase",
  "downcase",
  "capitalize",
  "strip",
  "lstrip",
  "rstrip",
  "truncate",
  "truncatewords",
  "append",
  "prepend",
  "replace",
  "replace_first",
  "remove",
  "remove_first",
  "split",
  "first",
  "last",
  "join",
  "size",
  "date",
  "plus",
  "minus",
  "times",
  "divided_by",
  "round",
  "abs",
  "escape",
  "url_encode",
];

/** Liquid tags a template may use. No include, render or layout: templates never read files. */
export const ALLOWED_TAGS: readonly string[] = [
  "if",
  "elsif",
  "else",
  "endif",
  "unless",
  "endunless",
  "case",
  "when",
  "endcase",
  "for",
  "endfor",
  "break",
  "continue",
  "assign",
  "capture",
  "endcapture",
  "comment",
  "endcomment",
  "raw",
  "endraw",
];

export const customFieldPath = (key: string) => `contact.attributes.${key}`;
