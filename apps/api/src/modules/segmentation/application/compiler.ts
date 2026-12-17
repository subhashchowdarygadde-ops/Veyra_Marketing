import { sql, type RawBuilder } from "kysely";
import { consentCondition } from "../../consent/index.js";
import { validation } from "../../../shared/errors.js";
import type { Condition, FieldInfo, Group, Node } from "../domain/rules.js";

/**
 * Compiles a validated rule tree into one SQL condition on the `contacts` row. Every value is a bound
 * parameter; column names come from a fixed allow-list and custom field keys are passed as values
 * (`attributes ->> $1`), so rules can never inject SQL.
 */
export interface CompileContext {
  orgId: string;
  now: Date;
  /** IANA time zone of the organization: calendar dates of timestamps are read in it. */
  timeZone: string;
  fieldInfo: (field: string) => FieldInfo | null;
}

const COLUMN: Record<string, string> = {
  email: "primary_email",
  phone: "primary_phone",
  external_id: "external_id",
  first_name: "first_name",
  last_name: "last_name",
  company_name: "company_name",
  job_title: "job_title",
  region: "region",
  city: "city",
  locale: "locale",
  time_zone: "time_zone",
  country: "country",
  audience_type: "audience_type",
  lifecycle_stage: "lifecycle_stage",
  source: "source",
  created_at: "created_at",
  acquired_at: "acquired_at",
  last_activity_at: "last_activity_at",
};

const escapeLike = (v: string) => v.replace(/[\\%_]/g, (c) => `\\${c}`);

/** The calendar date (YYYY-MM-DD) of an instant in a time zone. */
export function dateIn(timeZone: string, at: Date): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(at);
}

function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

const and = (parts: RawBuilder<unknown>[]) => sql<boolean>`(${sql.join(parts, sql` AND `)})`;
const or = (parts: RawBuilder<unknown>[]) => sql<boolean>`(${sql.join(parts, sql` OR `)})`;

export function compile(root: Group, c: CompileContext): RawBuilder<boolean> {
  return node(root, c);
}

function node(n: Node, c: CompileContext): RawBuilder<boolean> {
  if (n.type === "group") {
    const parts = n.conditions.map((x) => node(x, c));
    return n.match === "all" ? and(parts) : or(parts);
  }
  return condition(n, c);
}

function condition(n: Condition, c: CompileContext): RawBuilder<boolean> {
  switch (n.type) {
    case "tag": {
      const ids = sql`${n.tag_ids}::uuid[]`;
      if (n.operator === "has_all")
        return sql<boolean>`((SELECT count(DISTINCT ct.tag_id) FROM contact_tags ct
          WHERE ct.contact_id = contacts.id AND ct.tag_id = ANY(${ids})) = ${new Set(n.tag_ids).size})`;
      const exists = sql<boolean>`EXISTS (SELECT 1 FROM contact_tags ct WHERE ct.contact_id = contacts.id AND ct.tag_id = ANY(${ids}))`;
      return n.operator === "has_any" ? exists : sql<boolean>`NOT ${exists}`;
    }
    case "list": {
      const exists = sql<boolean>`EXISTS (SELECT 1 FROM list_memberships lm
        WHERE lm.contact_id = contacts.id AND lm.list_id = ANY(${n.list_ids}::uuid[]))`;
      return n.operator === "in_any" ? exists : sql<boolean>`NOT ${exists}`;
    }
    case "consent": {
      const cond = consentCondition({
        orgId: c.orgId,
        channel: n.channel,
        topicId: n.topic_id ?? null,
        state: n.state,
        now: c.now,
      });
      return n.operator === "is" ? cond : sql<boolean>`NOT ${cond}`;
    }
    case "field":
      return field(n, c);
  }
}

function field(n: Extract<Condition, { type: "field" }>, c: CompileContext): RawBuilder<boolean> {
  const info = c.fieldInfo(n.field);
  // A saved rule may name a custom field that was deleted since: the refresh fails with a message.
  if (!info) throw validation(`The field ${n.field} no longer exists. Edit the segment's rules.`);
  const custom = n.field.startsWith("attributes.");
  const key = custom ? n.field.slice("attributes.".length) : null;
  const op = n.operator;
  const v = n.value;

  if (custom) {
    const json = sql`(contacts.attributes -> ${key})`;
    const text = sql`(contacts.attributes ->> ${key})`;
    const present = sql<boolean>`(jsonb_exists(contacts.attributes, ${key}) AND ${json} <> 'null'::jsonb)`;
    if (op === "is_set") return present;
    if (op === "is_not_set") return sql<boolean>`NOT ${present}`;
    switch (info.kind) {
      case "boolean":
        return sql<boolean>`(${json} = ${op === "is_true" ? "true" : "false"}::jsonb)`;
      case "number":
        return compare(sql`(CASE WHEN jsonb_typeof(${json}) = 'number' THEN (${text})::numeric END)`, op, v);
      case "multi": {
        const arr = sql`${v as string[]}::text[]`;
        const isArray = sql`jsonb_typeof(${json}) = 'array'`;
        if (op === "includes_any") return sql<boolean>`(${isArray} AND jsonb_exists_any(${json}, ${arr}))`;
        if (op === "includes_all") return sql<boolean>`(${isArray} AND jsonb_exists_all(${json}, ${arr}))`;
        return sql<boolean>`NOT coalesce(${isArray} AND jsonb_exists_any(${json}, ${arr}), false)`;
      }
      case "date":
        return dates(text, op, v, c, "date-text");
      case "datetime":
        return dates(
          sql`(CASE WHEN ${text} ~ '^\\d{4}-\\d{2}-\\d{2}T' THEN (${text})::timestamptz END)`,
          op,
          v,
          c,
          "instant",
        );
      case "enum":
        return members(text, op, v as string[]);
      default:
        return texts(text, op, v as string);
    }
  }

  const column = sql.ref(`contacts.${COLUMN[n.field]!}`);
  const col = n.field === "email" ? sql`(${column})::text` : sql`${column}`;
  if (op === "is_set") return sql<boolean>`(${col} IS NOT NULL AND (${col})::text <> '')`;
  if (op === "is_not_set") return sql<boolean>`(${col} IS NULL OR (${col})::text = '')`;
  switch (info.kind) {
    case "datetime":
      return dates(col, op, v, c, "instant");
    case "enum": {
      const values = n.field === "country" ? (v as string[]).map((x) => x.toUpperCase()) : (v as string[]);
      // country is char(2): compare it as char so the planner uses its statistics.
      if (n.field === "country") return members(col, op, values, "bpchar");
      return members(sql`(${col})::text`, op, values);
    }
    default:
      return texts(col, op, v as string);
  }
}

function texts(col: RawBuilder<unknown>, op: string, v: string): RawBuilder<boolean> {
  const value = v.trim();
  switch (op) {
    case "equals":
      return sql<boolean>`(lower(${col}) = lower(${value}))`;
    case "not_equals":
      return sql<boolean>`(${col} IS NULL OR lower(${col}) <> lower(${value}))`;
    case "contains":
      return sql<boolean>`(${col} ILIKE ${`%${escapeLike(value)}%`})`;
    case "not_contains":
      return sql<boolean>`(${col} IS NULL OR ${col} NOT ILIKE ${`%${escapeLike(value)}%`})`;
    case "starts_with":
      return sql<boolean>`(${col} ILIKE ${`${escapeLike(value)}%`})`;
    default: // ends_with
      return sql<boolean>`(${col} ILIKE ${`%${escapeLike(value)}`})`;
  }
}

function members(
  col: RawBuilder<unknown>,
  op: string,
  v: string[],
  type: "text" | "bpchar" = "text",
): RawBuilder<boolean> {
  const arr = type === "bpchar" ? sql`${v}::bpchar[]` : sql`${v}::text[]`;
  return op === "in"
    ? sql<boolean>`(${col} = ANY(${arr}))`
    : sql<boolean>`(${col} IS NULL OR NOT (${col} = ANY(${arr})))`;
}

function compare(col: RawBuilder<unknown>, op: string, v: unknown): RawBuilder<boolean> {
  switch (op) {
    case "equals":
      return sql<boolean>`(${col} = ${v})`;
    case "not_equals":
      return sql<boolean>`(${col} IS NULL OR ${col} <> ${v})`;
    case "gt":
      return sql<boolean>`(${col} > ${v})`;
    case "gte":
      return sql<boolean>`(${col} >= ${v})`;
    case "lt":
      return sql<boolean>`(${col} < ${v})`;
    case "lte":
      return sql<boolean>`(${col} <= ${v})`;
    default: {
      const [a, b] = v as [number, number];
      return sql<boolean>`(${col} BETWEEN ${Math.min(a, b)} AND ${Math.max(a, b)})`;
    }
  }
}

/**
 * Date conditions. "date-text" values are calendar dates stored as YYYY-MM-DD (compared as text,
 * which orders correctly); "instant" values are timestamps whose calendar date is taken in the
 * organization's time zone. Relative windows count whole days back from today in that time zone.
 */
function dates(
  col: RawBuilder<unknown>,
  op: string,
  v: unknown,
  c: CompileContext,
  kind: "date-text" | "instant",
): RawBuilder<boolean> {
  const day = kind === "instant" ? sql`((${col}) AT TIME ZONE ${c.timeZone})::date` : sql`(${col})::date`;
  const today = dateIn(c.timeZone, c.now);
  switch (op) {
    case "on":
      return sql<boolean>`(${day} = ${v}::date)`;
    case "before":
      return sql<boolean>`(${day} < ${v}::date)`;
    case "after":
      return sql<boolean>`(${day} > ${v}::date)`;
    case "between": {
      const [a, b] = v as [string, string];
      return sql<boolean>`(${day} BETWEEN ${a}::date AND ${b}::date)`;
    }
    case "within_last_days":
      return sql<boolean>`(${day} BETWEEN ${addDays(today, -(v as number))}::date AND ${today}::date)`;
    default: // more_than_days_ago
      return sql<boolean>`(${day} < ${addDays(today, -(v as number))}::date)`;
  }
}
