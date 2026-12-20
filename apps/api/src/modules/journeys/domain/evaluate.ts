import type { Condition } from "./definition.js";

/** What conditions are evaluated against: one contact as it is now, within one run. */
export interface ContactFacts {
  lifecycle_stage: string;
  fields: Record<string, string | null>;
  tags: ReadonlySet<string>;
  lists: ReadonlySet<string>;
  segments: ReadonlySet<string>;
  /** The emails this run sent, by step id. */
  emails: ReadonlyMap<string, { opened: boolean; clicked: boolean }>;
  /** Whether the contact may receive email marketing now (consent, suppression, address). */
  marketable: boolean;
}

const norm = (v: string | null | undefined) => (v ?? "").trim().toLowerCase();

/** Whether the contact meets the condition. Text comparisons ignore case and outer spaces. */
export function evaluate(c: Condition, f: ContactFacts): boolean {
  switch (c.type) {
    case "all":
      return c.conditions.every((x) => evaluate(x, f));
    case "any":
      return c.conditions.some((x) => evaluate(x, f));
    case "not":
      return !evaluate(c.condition, f);
    case "lifecycle_stage":
      return (c.in as string[]).includes(f.lifecycle_stage);
    case "has_tag":
      return f.tags.has(c.tag_id);
    case "in_list":
      return f.lists.has(c.list_id);
    case "in_segment":
      return f.segments.has(c.segment_id);
    case "clicked_email":
    case "opened_email": {
      const key = c.type === "clicked_email" ? "clicked" : "opened";
      if (c.node_id) return f.emails.get(c.node_id)?.[key] ?? false;
      return [...f.emails.values()].some((e) => e[key]);
    }
    case "field": {
      const value = f.fields[c.field] ?? null;
      switch (c.op) {
        case "is_set":
          return norm(value) !== "";
        case "is_not_set":
          return norm(value) === "";
        case "equals":
          return norm(value) === norm(c.value);
        case "not_equals":
          return norm(value) !== norm(c.value);
        case "contains":
          return norm(c.value) !== "" && norm(value).includes(norm(c.value));
      }
      return false;
    }
    case "marketable_email":
      return f.marketable;
  }
}

/** Whether evaluating the condition needs the run's email engagement or the contact's eligibility. */
export function needs(c: Condition | null, what: "emails" | "marketable" | "segments"): boolean {
  if (!c) return false;
  if (c.type === "all" || c.type === "any") return c.conditions.some((x) => needs(x, what));
  if (c.type === "not") return needs(c.condition, what);
  if (what === "emails") return c.type === "clicked_email" || c.type === "opened_email";
  if (what === "segments") return c.type === "in_segment";
  return c.type === "marketable_email";
}
