import type { ErrorDetail } from "../../../shared/errors.js";

/**
 * Segment rules (segmentation module): a tree of groups ("all" = AND, "any" = OR) whose leaves are
 * conditions on contact fields, custom fields, tags, lists and consent. Pure: no I/O. The compiler
 * (application/compiler.ts) turns a validated tree into SQL with bound parameters only.
 */
export type Channel = "email" | "sms" | "whatsapp";

export interface Group {
  type: "group";
  match: "all" | "any";
  conditions: Node[];
}

export type Node = Group | Condition;

export type Condition =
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

export type ValueKind = "text" | "enum" | "number" | "boolean" | "date" | "datetime" | "multi";

export interface FieldInfo {
  kind: ValueKind;
  /** Allowed values for enum and multi fields (null = any). */
  options: string[] | null;
}

/** Standard contact fields usable in rules, with how they are compared. */
export const STANDARD_FIELDS: Record<string, FieldInfo> = {
  email: { kind: "text", options: null },
  phone: { kind: "text", options: null },
  external_id: { kind: "text", options: null },
  first_name: { kind: "text", options: null },
  last_name: { kind: "text", options: null },
  company_name: { kind: "text", options: null },
  job_title: { kind: "text", options: null },
  region: { kind: "text", options: null },
  city: { kind: "text", options: null },
  locale: { kind: "text", options: null },
  time_zone: { kind: "text", options: null },
  country: { kind: "enum", options: null },
  audience_type: { kind: "enum", options: ["b2b", "b2c"] },
  lifecycle_stage: {
    kind: "enum",
    options: [
      "subscriber",
      "lead",
      "marketing_qualified",
      "sales_qualified",
      "opportunity",
      "customer",
      "evangelist",
      "other",
    ],
  },
  source: { kind: "enum", options: ["manual", "import", "api", "form", "integration"] },
  created_at: { kind: "datetime", options: null },
  acquired_at: { kind: "datetime", options: null },
  last_activity_at: { kind: "datetime", options: null },
};

const SET = ["is_set", "is_not_set"];
export const OPERATORS: Record<ValueKind, string[]> = {
  text: ["equals", "not_equals", "contains", "not_contains", "starts_with", "ends_with", ...SET],
  enum: ["in", "not_in", ...SET],
  number: ["equals", "not_equals", "gt", "gte", "lt", "lte", "between", ...SET],
  boolean: ["is_true", "is_false", ...SET],
  date: ["on", "before", "after", "between", "within_last_days", "more_than_days_ago", ...SET],
  datetime: ["on", "before", "after", "between", "within_last_days", "more_than_days_ago", ...SET],
  multi: ["includes_any", "includes_all", "excludes_all", ...SET],
};

export const LIMITS = { depth: 3, conditions: 50, groupSize: 20, values: 100, textLength: 200 };
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Custom field type → how rules compare it. */
export function kindOfCustomField(dataType: string): ValueKind {
  switch (dataType) {
    case "number":
      return "number";
    case "boolean":
      return "boolean";
    case "date":
      return "date";
    case "datetime":
      return "datetime";
    case "single_select":
      return "enum";
    case "multi_select":
      return "multi";
    default:
      return "text";
  }
}

export interface RuleRefs {
  tagIds: Set<string>;
  listIds: Set<string>;
  topicIds: Set<string>;
}

/**
 * Checks the shape of a rule tree against the fields it may use. Returns errors with paths such as
 * `rules.conditions.1.value`, the ids it refers to (checked against the database by the caller), and
 * whether it depends on the current time.
 */
export function validateRules(
  root: unknown,
  fieldInfo: (field: string) => FieldInfo | null,
): { errors: ErrorDetail[]; refs: RuleRefs; timeBased: boolean } {
  const errors: ErrorDetail[] = [];
  const refs: RuleRefs = { tagIds: new Set(), listIds: new Set(), topicIds: new Set() };
  let timeBased = false;
  let count = 0;
  const err = (field: string, message: string, code = "invalid") => errors.push({ field, code, message });
  const isDate = (v: unknown) => typeof v === "string" && DATE.test(v) && !Number.isNaN(Date.parse(v));
  const ids = (v: unknown, path: string, into: Set<string>) => {
    if (
      !Array.isArray(v) ||
      v.length === 0 ||
      v.length > LIMITS.values ||
      !v.every((x) => typeof x === "string" && UUID.test(x))
    )
      return err(path, "Choose at least one");
    for (const x of v) into.add(x as string);
  };

  function walk(node: unknown, path: string, depth: number) {
    if (!node || typeof node !== "object") return err(path, "Invalid rule");
    const n = node as Record<string, unknown>;
    if (n.type === "group") {
      if (depth > LIMITS.depth)
        return err(path, `Groups can be nested ${LIMITS.depth} levels deep`, "too_deep");
      if (n.match !== "all" && n.match !== "any") err(`${path}.match`, "Use all or any");
      const list = n.conditions;
      if (!Array.isArray(list) || list.length === 0)
        return err(`${path}.conditions`, "Add at least one condition", "required");
      if (list.length > LIMITS.groupSize)
        return err(`${path}.conditions`, `A group has at most ${LIMITS.groupSize} conditions`);
      list.forEach((c, i) => walk(c, `${path}.conditions.${i}`, depth + 1));
      return;
    }
    if (++count > LIMITS.conditions) {
      if (count === LIMITS.conditions + 1)
        err("rules", `A segment has at most ${LIMITS.conditions} conditions`, "too_many");
      return;
    }
    switch (n.type) {
      case "tag":
        if (!["has_any", "has_all", "has_none"].includes(n.operator as string))
          err(`${path}.operator`, "Unknown operator");
        ids(n.tag_ids, `${path}.tag_ids`, refs.tagIds);
        return;
      case "list":
        if (!["in_any", "in_none"].includes(n.operator as string))
          err(`${path}.operator`, "Unknown operator");
        ids(n.list_ids, `${path}.list_ids`, refs.listIds);
        return;
      case "consent":
        if (!["email", "sms", "whatsapp"].includes(n.channel as string))
          err(`${path}.channel`, "Unknown channel");
        if (!["is", "is_not"].includes(n.operator as string)) err(`${path}.operator`, "Unknown operator");
        if (!["marketable", "opted_in", "opted_out", "not_set", "suppressed"].includes(n.state as string))
          err(`${path}.state`, "Unknown consent state");
        if (n.topic_id !== undefined && n.topic_id !== null) {
          if (typeof n.topic_id !== "string" || !UUID.test(n.topic_id))
            err(`${path}.topic_id`, "Invalid topic");
          else refs.topicIds.add(n.topic_id);
          if (n.state === "marketable" || n.state === "suppressed")
            err(`${path}.state`, "Topics have opted in, opted out or not set only");
        }
        return;
      case "field": {
        const info = typeof n.field === "string" ? fieldInfo(n.field) : null;
        if (!info) return err(`${path}.field`, "No such field", "unknown_field");
        const op = n.operator as string;
        if (!OPERATORS[info.kind].includes(op))
          return err(`${path}.operator`, "This operator does not fit the field");
        const v = n.value;
        const vp = `${path}.value`;
        if (SET.includes(op) || op === "is_true" || op === "is_false") return;
        switch (info.kind) {
          case "text":
            if (typeof v !== "string" || v.length === 0 || v.length > LIMITS.textLength)
              err(vp, "Enter text");
            return;
          case "enum":
          case "multi":
            if (
              !Array.isArray(v) ||
              v.length === 0 ||
              v.length > LIMITS.values ||
              !v.every((x) => typeof x === "string")
            )
              return err(vp, "Choose at least one value");
            if (info.options && !v.every((x) => info.options!.includes(x as string)))
              err(vp, "Choose from the field's options");
            return;
          case "number":
            if (op === "between") {
              if (
                !Array.isArray(v) ||
                v.length !== 2 ||
                !v.every((x) => typeof x === "number" && Number.isFinite(x))
              )
                err(vp, "Enter two numbers");
            } else if (typeof v !== "number" || !Number.isFinite(v)) err(vp, "Enter a number");
            return;
          case "date":
          case "datetime":
            if (op === "within_last_days" || op === "more_than_days_ago") {
              timeBased = true;
              if (typeof v !== "number" || !Number.isInteger(v) || v < 1 || v > 36_500)
                err(vp, "Enter a number of days");
            } else if (op === "between") {
              if (
                !Array.isArray(v) ||
                v.length !== 2 ||
                !v.every(isDate) ||
                (v[0] as string) > (v[1] as string)
              )
                err(vp, "Enter two dates, earliest first");
            } else if (!isDate(v)) err(vp, "Enter a date as YYYY-MM-DD");
            return;
        }
        return;
      }
      default:
        err(`${path}.type`, "Unknown condition type");
    }
  }

  const r = root as Record<string, unknown> | null;
  if (!r || r.type !== "group") err("rules", "Rules start with a group", "invalid");
  else walk(root, "rules", 1);
  return { errors, refs, timeBased };
}
