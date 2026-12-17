"use client";

import { CHANNEL_LABELS } from "@/components/audience";
import {
  LIFECYCLE_STAGES,
  type Channel,
  type ContactList,
  type CustomField,
  type SegmentCondition,
  type SegmentGroup,
  type SegmentNode,
  type Tag,
  type Topic,
} from "@/lib/api";

/**
 * Rule builder for segments: nested "all"/"any" groups of conditions on contact fields, custom
 * fields, tags, lists and consent. The API validates the tree again (domain/rules.ts) and reports
 * errors by path, such as rules.conditions.1.value, which are shown next to the condition.
 */
type Kind = "text" | "enum" | "number" | "boolean" | "date" | "datetime" | "multi";
interface FieldOption {
  value: string;
  label: string;
  kind: Kind;
  options: { value: string; label: string }[] | null;
}

const MAX_DEPTH = 3;

const STANDARD: FieldOption[] = [
  { value: "email", label: "Email", kind: "text", options: null },
  { value: "phone", label: "Phone", kind: "text", options: null },
  { value: "first_name", label: "First name", kind: "text", options: null },
  { value: "last_name", label: "Last name", kind: "text", options: null },
  { value: "company_name", label: "Company", kind: "text", options: null },
  { value: "job_title", label: "Job title", kind: "text", options: null },
  { value: "external_id", label: "External id", kind: "text", options: null },
  { value: "country", label: "Country (ISO code)", kind: "enum", options: null },
  { value: "region", label: "Region", kind: "text", options: null },
  { value: "city", label: "City", kind: "text", options: null },
  { value: "locale", label: "Language", kind: "text", options: null },
  { value: "time_zone", label: "Time zone", kind: "text", options: null },
  {
    value: "audience_type",
    label: "Audience type",
    kind: "enum",
    options: [
      { value: "b2b", label: "B2B" },
      { value: "b2c", label: "B2C" },
    ],
  },
  { value: "lifecycle_stage", label: "Lifecycle stage", kind: "enum", options: LIFECYCLE_STAGES },
  {
    value: "source",
    label: "Source",
    kind: "enum",
    options: ["manual", "import", "api", "form", "integration"].map((v) => ({
      value: v,
      label: v[0]!.toUpperCase() + v.slice(1),
    })),
  },
  { value: "created_at", label: "Created", kind: "datetime", options: null },
  { value: "acquired_at", label: "Acquired", kind: "datetime", options: null },
  { value: "last_activity_at", label: "Last activity", kind: "datetime", options: null },
];

const OPERATOR_LABELS: Record<string, string> = {
  equals: "is",
  not_equals: "is not",
  contains: "contains",
  not_contains: "does not contain",
  starts_with: "starts with",
  ends_with: "ends with",
  in: "is any of",
  not_in: "is none of",
  gt: "is greater than",
  gte: "is at least",
  lt: "is less than",
  lte: "is at most",
  between: "is between",
  is_true: "is yes",
  is_false: "is no",
  on: "is on",
  before: "is before",
  after: "is after",
  within_last_days: "is within the last … days",
  more_than_days_ago: "is more than … days ago",
  includes_any: "includes any of",
  includes_all: "includes all of",
  excludes_all: "includes none of",
  is_set: "has a value",
  is_not_set: "is empty",
};
const SET = ["is_set", "is_not_set"];
const OPERATORS: Record<Kind, string[]> = {
  text: ["equals", "not_equals", "contains", "not_contains", "starts_with", "ends_with", ...SET],
  enum: ["in", "not_in", ...SET],
  number: ["equals", "not_equals", "gt", "gte", "lt", "lte", "between", ...SET],
  boolean: ["is_true", "is_false", ...SET],
  date: ["on", "before", "after", "between", "within_last_days", "more_than_days_ago", ...SET],
  datetime: ["on", "before", "after", "between", "within_last_days", "more_than_days_ago", ...SET],
  multi: ["includes_any", "includes_all", "excludes_all", ...SET],
};
const CONSENT_STATES = [
  { value: "marketable", label: "can be marketed to" },
  { value: "opted_in", label: "subscribed" },
  { value: "opted_out", label: "unsubscribed" },
  { value: "not_set", label: "has no consent" },
  { value: "suppressed", label: "suppressed" },
] as const;

function customKind(t: CustomField["data_type"]): Kind {
  if (t === "number" || t === "boolean" || t === "date" || t === "datetime") return t;
  if (t === "single_select") return "enum";
  if (t === "multi_select") return "multi";
  return "text";
}

export interface BuilderData {
  customFields: CustomField[];
  tags: Tag[];
  lists: ContactList[];
  topics: Topic[];
}

export function fieldOptions(customFields: CustomField[]): FieldOption[] {
  return [
    ...STANDARD,
    ...customFields
      .filter((f) => f.segmentable && !f.archived_at)
      .map((f) => ({
        value: `attributes.${f.key}`,
        label: f.label,
        kind: customKind(f.data_type),
        options: f.options.length ? f.options : null,
      })),
  ];
}

export const emptyRules = (): SegmentGroup => ({
  type: "group",
  match: "all",
  conditions: [{ type: "field", field: "email", operator: "is_set" }],
});

function defaultValue(kind: Kind, op: string): unknown {
  if (SET.includes(op) || op === "is_true" || op === "is_false") return undefined;
  if (op === "within_last_days" || op === "more_than_days_ago") return 30;
  if (op === "between") return kind === "number" ? [0, 100] : ["", ""];
  if (kind === "enum" || kind === "multi") return [];
  if (kind === "number") return 0;
  return "";
}

function newCondition(type: SegmentCondition["type"]): SegmentCondition {
  switch (type) {
    case "tag":
      return { type: "tag", operator: "has_any", tag_ids: [] };
    case "list":
      return { type: "list", operator: "in_any", list_ids: [] };
    case "consent":
      return { type: "consent", channel: "email", operator: "is", state: "marketable", topic_id: null };
    default:
      return { type: "field", field: "email", operator: "is_set" };
  }
}

interface Props {
  value: SegmentGroup;
  onChange: (g: SegmentGroup) => void;
  data: BuilderData;
  errors: Record<string, string>;
  disabled?: boolean;
}

export function SegmentBuilder({ value, onChange, data, errors, disabled }: Props) {
  return (
    <fieldset className="rule-builder" disabled={disabled}>
      <legend className="sr-only">Rules</legend>
      {errors.rules && (
        <p className="error" role="alert">
          {errors.rules}
        </p>
      )}
      <GroupEditor group={value} path="rules" depth={1} onChange={onChange} data={data} errors={errors} />
    </fieldset>
  );
}

function GroupEditor({
  group,
  path,
  depth,
  onChange,
  onRemove,
  data,
  errors,
}: {
  group: SegmentGroup;
  path: string;
  depth: number;
  onChange: (g: SegmentGroup) => void;
  onRemove?: () => void;
  data: BuilderData;
  errors: Record<string, string>;
}) {
  const set = (i: number, n: SegmentNode) =>
    onChange({ ...group, conditions: group.conditions.map((c, j) => (j === i ? n : c)) });
  const remove = (i: number) =>
    onChange({ ...group, conditions: group.conditions.filter((_, j) => j !== i) });
  const add = (n: SegmentNode) => onChange({ ...group, conditions: [...group.conditions, n] });
  return (
    <div className="rule-group" role="group" aria-label={depth === 1 ? "All rules" : "Group of rules"}>
      <div className="row">
        <label className="small">
          Contacts that match{" "}
          <select
            aria-label="Match"
            value={group.match}
            onChange={(e) => onChange({ ...group, match: e.target.value as "all" | "any" })}
          >
            <option value="all">all</option>
            <option value="any">any</option>
          </select>{" "}
          of these conditions
        </label>
        {onRemove && (
          <button type="button" className="btn btn-sm btn-ghost" onClick={onRemove}>
            Remove group
          </button>
        )}
      </div>
      {errors[`${path}.conditions`] && (
        <p className="error" role="alert">
          {errors[`${path}.conditions`]}
        </p>
      )}
      {group.conditions.map((c, i) =>
        c.type === "group" ? (
          <GroupEditor
            key={i}
            group={c}
            path={`${path}.conditions.${i}`}
            depth={depth + 1}
            onChange={(g) => set(i, g)}
            onRemove={() => remove(i)}
            data={data}
            errors={errors}
          />
        ) : (
          <ConditionEditor
            key={i}
            condition={c}
            path={`${path}.conditions.${i}`}
            onChange={(n) => set(i, n)}
            onRemove={() => remove(i)}
            data={data}
            errors={errors}
          />
        ),
      )}
      <div className="row">
        <button type="button" className="btn btn-sm" onClick={() => add(newCondition("field"))}>
          Add condition
        </button>
        {depth < MAX_DEPTH && (
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => add({ type: "group", match: "any", conditions: [newCondition("field")] })}
          >
            Add group
          </button>
        )}
      </div>
    </div>
  );
}

function ConditionEditor({
  condition: c,
  path,
  onChange,
  onRemove,
  data,
  errors,
}: {
  condition: SegmentCondition;
  path: string;
  onChange: (c: SegmentCondition) => void;
  onRemove: () => void;
  data: BuilderData;
  errors: Record<string, string>;
}) {
  const fields = fieldOptions(data.customFields);
  const errorText = Object.entries(errors)
    .filter(([k]) => k === path || k.startsWith(`${path}.`))
    .map(([, v]) => v)
    .join(" ");
  return (
    <div className="rule" role="group" aria-label="Condition">
      <select
        aria-label="Condition type"
        value={c.type}
        onChange={(e) => onChange(newCondition(e.target.value as SegmentCondition["type"]))}
      >
        <option value="field">Field</option>
        <option value="tag">Tag</option>
        <option value="list">List</option>
        <option value="consent">Consent</option>
      </select>
      {c.type === "field" && <FieldCondition c={c} fields={fields} onChange={onChange} />}
      {c.type === "tag" && (
        <>
          <select
            aria-label="Tag operator"
            value={c.operator}
            onChange={(e) => onChange({ ...c, operator: e.target.value as typeof c.operator })}
          >
            <option value="has_any">has any of</option>
            <option value="has_all">has all of</option>
            <option value="has_none">has none of</option>
          </select>
          <MultiSelect
            label="Tags"
            options={data.tags.map((t) => ({ value: t.id, label: t.name }))}
            value={c.tag_ids}
            onChange={(tag_ids) => onChange({ ...c, tag_ids })}
          />
        </>
      )}
      {c.type === "list" && (
        <>
          <select
            aria-label="List operator"
            value={c.operator}
            onChange={(e) => onChange({ ...c, operator: e.target.value as typeof c.operator })}
          >
            <option value="in_any">is in any of</option>
            <option value="in_none">is in none of</option>
          </select>
          <MultiSelect
            label="Lists"
            options={data.lists.filter((l) => !l.archived_at).map((l) => ({ value: l.id, label: l.name }))}
            value={c.list_ids}
            onChange={(list_ids) => onChange({ ...c, list_ids })}
          />
        </>
      )}
      {c.type === "consent" && (
        <>
          <select
            aria-label="Channel"
            value={c.channel}
            onChange={(e) => onChange({ ...c, channel: e.target.value as Channel, topic_id: null })}
          >
            {(Object.keys(CHANNEL_LABELS) as Channel[]).map((ch) => (
              <option key={ch} value={ch}>
                {CHANNEL_LABELS[ch]}
              </option>
            ))}
          </select>
          <select
            aria-label="Topic"
            value={c.topic_id ?? ""}
            onChange={(e) => {
              const topic_id = e.target.value || null;
              const state =
                topic_id && (c.state === "marketable" || c.state === "suppressed") ? "opted_in" : c.state;
              onChange({ ...c, topic_id, state });
            }}
          >
            <option value="">Channel overall</option>
            {data.topics
              .filter((t) => t.channel === c.channel && !t.archived_at)
              .map((t) => (
                <option key={t.id} value={t.id}>
                  Topic: {t.name}
                </option>
              ))}
          </select>
          <select
            aria-label="Consent operator"
            value={c.operator}
            onChange={(e) => onChange({ ...c, operator: e.target.value as "is" | "is_not" })}
          >
            <option value="is">is</option>
            <option value="is_not">is not</option>
          </select>
          <select
            aria-label="Consent state"
            value={c.state}
            onChange={(e) => onChange({ ...c, state: e.target.value as typeof c.state })}
          >
            {CONSENT_STATES.filter(
              (s) => !c.topic_id || (s.value !== "marketable" && s.value !== "suppressed"),
            ).map((s) => (
              <option key={s.value} value={s.value}>
                {s.label}
              </option>
            ))}
          </select>
        </>
      )}
      <button type="button" className="btn btn-sm btn-ghost" onClick={onRemove} aria-label="Remove condition">
        Remove
      </button>
      {errorText && (
        <span className="error rule-error" role="alert">
          {errorText}
        </span>
      )}
    </div>
  );
}

function FieldCondition({
  c,
  fields,
  onChange,
}: {
  c: Extract<SegmentCondition, { type: "field" }>;
  fields: FieldOption[];
  onChange: (c: SegmentCondition) => void;
}) {
  const f = fields.find((x) => x.value === c.field);
  const kind = f?.kind ?? "text";
  const ops = OPERATORS[kind];
  return (
    <>
      <select
        aria-label="Field"
        value={c.field}
        onChange={(e) => {
          const next = fields.find((x) => x.value === e.target.value)!;
          const op = OPERATORS[next.kind][0]!;
          onChange({ type: "field", field: next.value, operator: op, value: defaultValue(next.kind, op) });
        }}
      >
        {!f && <option value={c.field}>{c.field} (unavailable)</option>}
        <optgroup label="Contact">
          {fields
            .filter((x) => !x.value.startsWith("attributes."))
            .map((x) => (
              <option key={x.value} value={x.value}>
                {x.label}
              </option>
            ))}
        </optgroup>
        {fields.some((x) => x.value.startsWith("attributes.")) && (
          <optgroup label="Custom fields">
            {fields
              .filter((x) => x.value.startsWith("attributes."))
              .map((x) => (
                <option key={x.value} value={x.value}>
                  {x.label}
                </option>
              ))}
          </optgroup>
        )}
      </select>
      <select
        aria-label="Operator"
        value={c.operator}
        onChange={(e) =>
          onChange({ ...c, operator: e.target.value, value: defaultValue(kind, e.target.value) })
        }
      >
        {ops.map((op) => (
          <option key={op} value={op}>
            {OPERATOR_LABELS[op]}
          </option>
        ))}
      </select>
      <ValueInput
        kind={kind}
        op={c.operator}
        options={f?.options ?? null}
        value={c.value}
        onChange={(value) => onChange({ ...c, value })}
      />
    </>
  );
}

function ValueInput({
  kind,
  op,
  options,
  value,
  onChange,
}: {
  kind: Kind;
  op: string;
  options: { value: string; label: string }[] | null;
  value: unknown;
  onChange: (v: unknown) => void;
}) {
  if (SET.includes(op) || op === "is_true" || op === "is_false") return null;
  if (op === "within_last_days" || op === "more_than_days_ago")
    return (
      <input
        aria-label="Days"
        type="number"
        min={1}
        max={36500}
        value={Number(value ?? 0)}
        onChange={(e) => onChange(Number(e.target.value))}
        style={{ width: 90 }}
      />
    );
  if (op === "between") {
    const [a, b] = (Array.isArray(value) ? value : ["", ""]) as [unknown, unknown];
    const type = kind === "number" ? "number" : "date";
    const conv = (v: string) => (kind === "number" ? Number(v) : v);
    return (
      <>
        <input
          aria-label="From"
          type={type}
          value={String(a ?? "")}
          onChange={(e) => onChange([conv(e.target.value), b])}
        />
        <span className="small muted">and</span>
        <input
          aria-label="To"
          type={type}
          value={String(b ?? "")}
          onChange={(e) => onChange([a, conv(e.target.value)])}
        />
      </>
    );
  }
  if (kind === "enum" || kind === "multi") {
    const list = Array.isArray(value) ? (value as string[]) : [];
    if (options) return <MultiSelect label="Values" options={options} value={list} onChange={onChange} />;
    // Free values (country codes): comma separated.
    return (
      <input
        aria-label="Values"
        placeholder="DE, IN, FR"
        value={list.join(", ")}
        onChange={(e) =>
          onChange(
            e.target.value
              .split(",")
              .map((x) => x.trim())
              .filter(Boolean),
          )
        }
      />
    );
  }
  if (kind === "number")
    return (
      <input
        aria-label="Value"
        type="number"
        value={Number(value ?? 0)}
        onChange={(e) => onChange(Number(e.target.value))}
      />
    );
  if (kind === "date" || kind === "datetime")
    return (
      <input
        aria-label="Date"
        type="date"
        value={String(value ?? "")}
        onChange={(e) => onChange(e.target.value)}
      />
    );
  return (
    <input
      aria-label="Value"
      maxLength={200}
      value={String(value ?? "")}
      onChange={(e) => onChange(e.target.value)}
    />
  );
}

/** A compact multi-select: a native <select multiple> keeps keyboard and screen reader support. */
function MultiSelect({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: { value: string; label: string }[];
  value: string[];
  onChange: (v: string[]) => void;
}) {
  return (
    <select
      multiple
      aria-label={label}
      value={value}
      size={Math.min(4, Math.max(2, options.length))}
      onChange={(e) => onChange([...e.target.selectedOptions].map((o) => o.value))}
    >
      {options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  );
}
