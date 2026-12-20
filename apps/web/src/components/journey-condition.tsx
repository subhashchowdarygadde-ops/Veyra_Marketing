"use client";

import { LIFECYCLE_STAGES, type JourneyCondition } from "@/lib/api";
import { UPDATABLE_FIELDS, type Choices } from "@/lib/journey-model";

type Rule = Exclude<JourneyCondition, { type: "all" | "any" | "not" }>;

const RULES: { type: Rule["type"]; label: string }[] = [
  { type: "marketable_email", label: "May receive email marketing" },
  { type: "clicked_email", label: "Clicked an email of this journey" },
  { type: "opened_email", label: "Opened an email of this journey" },
  { type: "has_tag", label: "Has tag" },
  { type: "in_list", label: "Is in list" },
  { type: "in_segment", label: "Is in segment" },
  { type: "lifecycle_stage", label: "Lifecycle stage is" },
  { type: "field", label: "Field" },
];

function defaultRule(type: Rule["type"], c: Choices): Rule | null {
  switch (type) {
    case "marketable_email":
      return { type };
    case "clicked_email":
    case "opened_email":
      return { type, node_id: null };
    case "has_tag":
      return c.tags[0] ? { type, tag_id: c.tags[0].id } : null;
    case "in_list":
      return c.lists[0] ? { type, list_id: c.lists[0].id } : null;
    case "in_segment":
      return c.segments[0] ? { type, segment_id: c.segments[0].id } : null;
    case "lifecycle_stage":
      return { type, in: ["customer"] };
    case "field":
      return { type, field: "job_title", op: "is_set", value: null };
  }
}

/** One rule, or one rule negated. */
interface Line {
  not: boolean;
  rule: Rule;
}

/** A condition as the editor shows it: rules joined by "all" or "any"; null if nested deeper. */
function toLines(c: JourneyCondition): { join: "all" | "any"; lines: Line[] } | null {
  const isRule = (x: JourneyCondition): x is Rule => x.type !== "all" && x.type !== "any" && x.type !== "not";
  const line = (x: JourneyCondition): Line | null => {
    if (x.type === "not") return isRule(x.condition) ? { not: true, rule: x.condition } : null;
    return isRule(x) ? { not: false, rule: x } : null;
  };
  if (c.type === "all" || c.type === "any") {
    const lines = c.conditions.map(line);
    return lines.every(Boolean) ? { join: c.type, lines: lines as Line[] } : null;
  }
  const l = line(c);
  return l ? { join: "all", lines: [l] } : null;
}

function fromLines(join: "all" | "any", lines: Line[]): JourneyCondition {
  const conds = lines.map((l): JourneyCondition => (l.not ? { type: "not", condition: l.rule } : l.rule));
  return conds.length === 1 ? conds[0]! : { type: join, conditions: conds };
}

/**
 * Edits a condition as a list of rules that must all (or any) hold, each of which can be negated.
 * Conditions nested deeper (made through the API) are shown but not edited here.
 */
export function ConditionEditor({
  id,
  value,
  onChange,
  choices,
  emailSteps,
}: {
  id: string;
  value: JourneyCondition;
  onChange: (c: JourneyCondition) => void;
  choices: Choices;
  emailSteps: { id: string; label: string }[];
}) {
  const parsed = toLines(value);
  if (!parsed)
    return (
      <p className="small muted">
        This condition is nested more deeply than the builder shows. It was made through the API and still
        works; change it there, or replace it here by removing the step.
      </p>
    );
  const { join, lines } = parsed;
  const set = (i: number, l: Line) =>
    onChange(
      fromLines(
        join,
        lines.map((x, j) => (j === i ? l : x)),
      ),
    );
  return (
    <div className="stack" data-testid={`condition-${id}`}>
      {lines.length > 1 && (
        <label className="small">
          Contacts must meet{" "}
          <select
            aria-label="Match"
            value={join}
            onChange={(e) => onChange(fromLines(e.target.value as "all" | "any", lines))}
          >
            <option value="all">all of these</option>
            <option value="any">any of these</option>
          </select>
        </label>
      )}
      {lines.map((l, i) => (
        <div key={i} className="fieldset stack">
          <div className="row">
            <select
              aria-label="Rule"
              value={l.rule.type}
              onChange={(e) => {
                const r = defaultRule(e.target.value as Rule["type"], choices);
                if (r) set(i, { ...l, rule: r });
              }}
            >
              {RULES.map((r) => (
                <option key={r.type} value={r.type} disabled={!defaultRule(r.type, choices)}>
                  {r.label}
                </option>
              ))}
            </select>
            <label className="small">
              <input
                type="checkbox"
                checked={l.not}
                onChange={(e) => set(i, { ...l, not: e.target.checked })}
              />{" "}
              Not
            </label>
            {lines.length > 1 && (
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() =>
                  onChange(
                    fromLines(
                      join,
                      lines.filter((_, j) => j !== i),
                    ),
                  )
                }
              >
                Remove
              </button>
            )}
          </div>
          <RuleFields
            rule={l.rule}
            onChange={(r) => set(i, { ...l, rule: r })}
            choices={choices}
            emailSteps={emailSteps}
          />
        </div>
      ))}
      <button
        type="button"
        className="btn btn-ghost btn-sm"
        onClick={() =>
          onChange(fromLines(join, [...lines, { not: false, rule: { type: "marketable_email" } }]))
        }
        disabled={lines.length >= 20}
      >
        Add a rule
      </button>
    </div>
  );
}

function RuleFields({
  rule,
  onChange,
  choices,
  emailSteps,
}: {
  rule: Rule;
  onChange: (r: Rule) => void;
  choices: Choices;
  emailSteps: { id: string; label: string }[];
}) {
  switch (rule.type) {
    case "marketable_email":
      return null;
    case "clicked_email":
    case "opened_email":
      return (
        <select
          aria-label="Email"
          value={rule.node_id ?? ""}
          onChange={(e) => onChange({ ...rule, node_id: e.target.value || null })}
        >
          <option value="">Any email of this journey</option>
          {emailSteps.map((s) => (
            <option key={s.id} value={s.id}>
              {s.label}
            </option>
          ))}
        </select>
      );
    case "has_tag":
      return (
        <Pick
          label="Tag"
          value={rule.tag_id}
          items={choices.tags}
          onChange={(v) => onChange({ ...rule, tag_id: v })}
        />
      );
    case "in_list":
      return (
        <Pick
          label="List"
          value={rule.list_id}
          items={choices.lists}
          onChange={(v) => onChange({ ...rule, list_id: v })}
        />
      );
    case "in_segment":
      return (
        <Pick
          label="Segment"
          value={rule.segment_id}
          items={choices.segments}
          onChange={(v) => onChange({ ...rule, segment_id: v })}
        />
      );
    case "lifecycle_stage":
      return (
        <select
          aria-label="Stages"
          multiple
          value={rule.in}
          onChange={(e) => {
            const picked = [...e.target.selectedOptions].map((o) => o.value);
            if (picked.length) onChange({ ...rule, in: picked });
          }}
        >
          {LIFECYCLE_STAGES.map((s) => (
            <option key={s.value} value={s.value}>
              {s.label}
            </option>
          ))}
        </select>
      );
    case "field":
      return (
        <div className="row">
          <select
            aria-label="Field"
            value={rule.field}
            onChange={(e) => onChange({ ...rule, field: e.target.value })}
          >
            <option value="email">Email</option>
            {UPDATABLE_FIELDS.map((f) => (
              <option key={f.value} value={f.value}>
                {f.label}
              </option>
            ))}
          </select>
          <select
            aria-label="Comparison"
            value={rule.op}
            onChange={(e) => {
              const op = e.target.value as typeof rule.op;
              onChange({
                ...rule,
                op,
                value: op === "is_set" || op === "is_not_set" ? null : (rule.value ?? ""),
              });
            }}
          >
            <option value="is_set">is set</option>
            <option value="is_not_set">is not set</option>
            <option value="equals">equals</option>
            <option value="not_equals">does not equal</option>
            <option value="contains">contains</option>
          </select>
          {rule.op !== "is_set" && rule.op !== "is_not_set" && (
            <input
              aria-label="Value"
              value={rule.value ?? ""}
              maxLength={500}
              onChange={(e) => onChange({ ...rule, value: e.target.value })}
            />
          )}
        </div>
      );
  }
}

export function Pick({
  label,
  value,
  items,
  onChange,
  id,
}: {
  label: string;
  value: string;
  items: { id: string; name: string }[];
  onChange: (v: string) => void;
  id?: string;
}) {
  const known = items.some((i) => i.id === value);
  return (
    <select id={id} aria-label={label} value={value} onChange={(e) => onChange(e.target.value)}>
      {!known && <option value={value}>Missing or archived</option>}
      {items.map((i) => (
        <option key={i.id} value={i.id}>
          {i.name}
        </option>
      ))}
    </select>
  );
}
