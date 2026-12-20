"use client";

import { useState } from "react";
import {
  LIFECYCLE_STAGES,
  type Duration,
  type JourneyIssue,
  type JourneyNode,
  type JourneyNodeType,
} from "@/lib/api";
import {
  NOTIFY_PLACEHOLDERS,
  STEP_TYPES,
  UPDATABLE_FIELDS,
  WEEKDAYS,
  missingFor,
  outlets,
  stepLabel,
  type Choices,
} from "@/lib/journey-model";
import { ConditionEditor, Pick } from "./journey-condition";

/** Picks a step type to add; types that need something missing are disabled with the reason. */
export function AddStep({
  label,
  choices,
  onAdd,
  disabled,
}: {
  label: string;
  choices: Choices;
  onAdd: (type: JourneyNodeType) => void;
  disabled?: boolean;
}) {
  const [type, setType] = useState<JourneyNodeType | "">("");
  const reason = type ? missingFor(type, choices) : null;
  return (
    <div className="row">
      <select
        aria-label={label}
        value={type}
        onChange={(e) => setType(e.target.value as JourneyNodeType)}
        disabled={disabled}
      >
        <option value="">{label}…</option>
        {(["Actions", "Timing", "Logic"] as const).map((g) => (
          <optgroup key={g} label={g}>
            {STEP_TYPES.filter((s) => s.group === g).map((s) => (
              <option key={s.type} value={s.type}>
                {s.label}
              </option>
            ))}
          </optgroup>
        ))}
      </select>
      <button
        type="button"
        className="btn btn-sm"
        disabled={disabled || !type || Boolean(reason)}
        onClick={() => {
          if (type) onAdd(type);
          setType("");
        }}
      >
        Add
      </button>
      {reason && <span className="small muted">{reason}</span>}
    </div>
  );
}

function DurationInput({
  id,
  value,
  onChange,
}: {
  id: string;
  value: Duration;
  onChange: (d: Duration) => void;
}) {
  return (
    <div className="row">
      <input
        id={id}
        type="number"
        min={1}
        max={525600}
        style={{ width: 90 }}
        value={value.amount}
        onChange={(e) => onChange({ ...value, amount: Math.max(1, Math.round(Number(e.target.value) || 1)) })}
      />
      <select
        aria-label="Unit"
        value={value.unit}
        onChange={(e) => onChange({ ...value, unit: e.target.value as Duration["unit"] })}
      >
        <option value="minutes">minutes</option>
        <option value="hours">hours</option>
        <option value="days">days</option>
      </select>
    </div>
  );
}

/** The side panel for one step: its settings, where each path goes next, add and remove. */
export function StepPanel({
  node,
  issues,
  choices,
  emailSteps,
  readOnly,
  onChange,
  onAddAfter,
  onRemove,
}: {
  node: JourneyNode;
  issues: JourneyIssue[];
  choices: Choices;
  emailSteps: { id: string; label: string }[];
  readOnly: boolean;
  onChange: (n: JourneyNode) => void;
  onAddAfter: (key: string, type: JourneyNodeType) => void;
  onRemove: () => void;
}) {
  const f = (name: string) => `step-${node.id}-${name}`;
  const others = emailSteps.filter((s) => s.id !== node.id);
  return (
    <div className="stack">
      <h2>{stepLabel(node.type)}</h2>
      <p className="small muted">
        Step id <code>{node.id}</code>
      </p>
      {issues.length > 0 && (
        <div className="alert alert-warning" role="status">
          <ul className="issue-list">
            {issues.map((i, k) => (
              <li key={k}>{i.message}</li>
            ))}
          </ul>
        </div>
      )}
      <fieldset disabled={readOnly} className="stack" style={{ border: 0, padding: 0, margin: 0 }}>
        <div className="field">
          <label htmlFor={f("label")}>Name on the canvas</label>
          <input
            id={f("label")}
            value={node.label ?? ""}
            maxLength={120}
            placeholder={stepLabel(node.type)}
            onChange={(e) => onChange({ ...node, label: e.target.value || undefined })}
          />
        </div>
        {node.type === "send_email" && (
          <>
            <div className="field">
              <label htmlFor={f("template")}>Template</label>
              <Pick
                id={f("template")}
                label="Template"
                value={node.template_id}
                items={choices.templates}
                onChange={(v) => onChange({ ...node, template_id: v })}
              />
              <span className="hint">The template&apos;s content is copied in when you publish.</span>
            </div>
            <div className="field">
              <label htmlFor={f("sender")}>From</label>
              <Pick
                id={f("sender")}
                label="From"
                value={node.sender_identity_id}
                items={choices.senders.map((s) => ({ id: s.id, name: s.label }))}
                onChange={(v) => onChange({ ...node, sender_identity_id: v })}
              />
            </div>
            <label className="small">
              <input
                type="checkbox"
                checked={node.track_clicks}
                onChange={(e) => onChange({ ...node, track_clicks: e.target.checked })}
              />{" "}
              Track clicks
            </label>
            <label className="small">
              <input
                type="checkbox"
                checked={node.track_opens}
                onChange={(e) => onChange({ ...node, track_opens: e.target.checked })}
              />{" "}
              Track opens
            </label>
          </>
        )}
        {(node.type === "add_tag" || node.type === "remove_tag") && (
          <div className="field">
            <label htmlFor={f("tag")}>Tag</label>
            <Pick
              id={f("tag")}
              label="Tag"
              value={node.tag_id}
              items={choices.tags}
              onChange={(v) => onChange({ ...node, tag_id: v })}
            />
          </div>
        )}
        {(node.type === "add_to_list" || node.type === "remove_from_list") && (
          <div className="field">
            <label htmlFor={f("list")}>List</label>
            <Pick
              id={f("list")}
              label="List"
              value={node.list_id}
              items={choices.lists}
              onChange={(v) => onChange({ ...node, list_id: v })}
            />
          </div>
        )}
        {node.type === "set_lifecycle_stage" && (
          <div className="field">
            <label htmlFor={f("stage")}>Stage</label>
            <select
              id={f("stage")}
              value={node.stage}
              onChange={(e) => onChange({ ...node, stage: e.target.value })}
            >
              {LIFECYCLE_STAGES.map((s) => (
                <option key={s.value} value={s.value}>
                  {s.label}
                </option>
              ))}
            </select>
          </div>
        )}
        {node.type === "update_field" && (
          <>
            <div className="field">
              <label htmlFor={f("field")}>Field</label>
              <select
                id={f("field")}
                value={node.field}
                onChange={(e) => onChange({ ...node, field: e.target.value })}
              >
                {UPDATABLE_FIELDS.map((x) => (
                  <option key={x.value} value={x.value}>
                    {x.label}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor={f("value")}>New value</label>
              <input
                id={f("value")}
                value={node.value ?? ""}
                maxLength={500}
                onChange={(e) => onChange({ ...node, value: e.target.value || null })}
              />
              <span className="hint">Leave it empty to clear the field.</span>
            </div>
          </>
        )}
        {node.type === "wait" && (
          <div className="field">
            <label htmlFor={f("duration")}>Wait for</label>
            <DurationInput
              id={f("duration")}
              value={node.duration}
              onChange={(d) => onChange({ ...node, duration: d })}
            />
          </div>
        )}
        {node.type === "wait_until" && (
          <>
            <div className="field">
              <label htmlFor={f("time")}>Until</label>
              <input
                id={f("time")}
                type="time"
                value={node.time}
                onChange={(e) => e.target.value && onChange({ ...node, time: e.target.value })}
              />
            </div>
            <div className="field">
              <span className="label">On</span>
              <div className="row">
                {WEEKDAYS.map((d) => (
                  <label key={d.value} className="small">
                    <input
                      type="checkbox"
                      checked={node.days.includes(d.value)}
                      onChange={(e) =>
                        onChange({
                          ...node,
                          days: e.target.checked
                            ? [...node.days, d.value]
                            : node.days.filter((x) => x !== d.value),
                        })
                      }
                    />{" "}
                    {d.label}
                  </label>
                ))}
              </div>
              <span className="hint">No day ticked: any day.</span>
            </div>
            <div className="field">
              <label htmlFor={f("zone")}>Time zone</label>
              <select
                id={f("zone")}
                value={node.time_zone}
                onChange={(e) =>
                  onChange({ ...node, time_zone: e.target.value as "contact" | "organization" })
                }
              >
                <option value="contact">The contact&apos;s (else the organization&apos;s)</option>
                <option value="organization">The organization&apos;s</option>
              </select>
            </div>
          </>
        )}
        {node.type === "notify" && (
          <>
            <fieldset className="stack" style={{ border: 0, padding: 0, margin: 0 }}>
              <legend className="small">Email these team members</legend>
              {choices.members.map((m) => (
                <label key={m.id} className="row small">
                  <input
                    type="checkbox"
                    checked={node.member_ids.includes(m.id)}
                    onChange={(e) => {
                      const ids = e.target.checked
                        ? [...node.member_ids, m.id].slice(0, 10)
                        : node.member_ids.filter((x) => x !== m.id);
                      onChange({ ...node, member_ids: ids });
                    }}
                  />{" "}
                  {m.name}
                </label>
              ))}
            </fieldset>
            <div className="field">
              <label htmlFor={f("subject")}>Subject</label>
              <input
                id={f("subject")}
                value={node.subject}
                maxLength={150}
                onChange={(e) => onChange({ ...node, subject: e.target.value })}
              />
            </div>
            <div className="field">
              <label htmlFor={f("message")}>Message</label>
              <textarea
                id={f("message")}
                value={node.message}
                maxLength={2000}
                rows={4}
                onChange={(e) => onChange({ ...node, message: e.target.value })}
              />
              <span className="small muted">
                Plain text. You can use {NOTIFY_PLACEHOLDERS.map((p) => `{{ ${p} }}`).join(", ")}. A link to
                the contact is added. Only members with access to this brand and its contacts are emailed.
              </span>
            </div>
          </>
        )}
        {node.type === "wait_for_event" && (
          <>
            <div className="field">
              <label htmlFor={f("event")}>Wait until the contact</label>
              <select
                id={f("event")}
                value={node.event.type}
                onChange={(e) => {
                  const t = e.target.value;
                  const event =
                    t === "form_submitted" && choices.forms[0]
                      ? { type: t, form_id: choices.forms[0].id }
                      : t === "tag_added" && choices.tags[0]
                        ? { type: t, tag_id: choices.tags[0].id }
                        : t === "custom_event"
                          ? { type: t, event: "" }
                          : t === "email_clicked" || t === "email_opened"
                            ? { type: t, node_id: null }
                            : null;
                  if (event) onChange({ ...node, event: event as typeof node.event });
                }}
              >
                <option value="email_clicked">clicks an email of this journey</option>
                <option value="email_opened">opens an email of this journey</option>
                <option value="form_submitted" disabled={!choices.forms.length}>
                  submits a form
                </option>
                <option value="tag_added" disabled={!choices.tags.length}>
                  gets a tag
                </option>
                <option value="custom_event">does something your website or app tracks</option>
              </select>
            </div>
            {(node.event.type === "email_clicked" || node.event.type === "email_opened") && (
              <select
                aria-label="Which email"
                value={node.event.node_id ?? ""}
                onChange={(e) =>
                  onChange({
                    ...node,
                    event: {
                      type: (node.event as { type: "email_clicked" }).type,
                      node_id: e.target.value || null,
                    },
                  })
                }
              >
                <option value="">Any email of this journey</option>
                {others.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.label}
                  </option>
                ))}
              </select>
            )}
            {node.event.type === "form_submitted" && (
              <Pick
                label="Form"
                value={node.event.form_id}
                items={choices.forms}
                onChange={(v) => onChange({ ...node, event: { type: "form_submitted", form_id: v } })}
              />
            )}
            {node.event.type === "custom_event" && (
              <div className="field">
                <label htmlFor={f("custom-event")}>Event name</label>
                <input
                  id={f("custom-event")}
                  value={node.event.event}
                  maxLength={64}
                  placeholder="plan.upgraded"
                  onChange={(e) =>
                    onChange({ ...node, event: { type: "custom_event", event: e.target.value.trim() } })
                  }
                />
              </div>
            )}
            {node.event.type === "tag_added" && (
              <Pick
                label="Tag"
                value={node.event.tag_id}
                items={choices.tags}
                onChange={(v) => onChange({ ...node, event: { type: "tag_added", tag_id: v } })}
              />
            )}
            <div className="field">
              <label htmlFor={f("timeout")}>At most</label>
              <DurationInput
                id={f("timeout")}
                value={node.timeout}
                onChange={(d) => onChange({ ...node, timeout: d })}
              />
            </div>
          </>
        )}
        {node.type === "condition" && (
          <ConditionEditor
            id={node.id}
            value={node.condition}
            onChange={(c) => onChange({ ...node, condition: c })}
            choices={choices}
            emailSteps={others}
          />
        )}
        {node.type === "split" && (
          <>
            {node.branches.map((b, i) => (
              <div key={i} className="fieldset stack">
                <div className="row">
                  <input
                    aria-label={`Branch ${i + 1} name`}
                    value={b.label}
                    maxLength={60}
                    onChange={(e) =>
                      onChange({
                        ...node,
                        branches: node.branches.map((x, j) =>
                          j === i ? { ...x, label: e.target.value || `Branch ${i + 1}` } : x,
                        ),
                      })
                    }
                  />
                  {node.branches.length > 1 && (
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={() => onChange({ ...node, branches: node.branches.filter((_, j) => j !== i) })}
                    >
                      Remove branch
                    </button>
                  )}
                </div>
                <ConditionEditor
                  id={`${node.id}-${i}`}
                  value={b.condition}
                  onChange={(c) =>
                    onChange({
                      ...node,
                      branches: node.branches.map((x, j) => (j === i ? { ...x, condition: c } : x)),
                    })
                  }
                  choices={choices}
                  emailSteps={others}
                />
              </div>
            ))}
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              disabled={node.branches.length >= 5}
              onClick={() =>
                onChange({
                  ...node,
                  branches: [
                    ...node.branches,
                    {
                      label: `Branch ${node.branches.length + 1}`,
                      condition: { type: "marketable_email" },
                      next: node.else_next,
                    },
                  ],
                })
              }
            >
              Add a branch
            </button>
            <p className="small muted">Each contact takes the first branch they match.</p>
          </>
        )}
        {node.type === "exit" && (
          <p className="small muted">Contacts who reach this step leave the journey.</p>
        )}
      </fieldset>

      {!readOnly && (
        <>
          {outlets(node).map((o) => (
            <div key={o.key} className="field">
              <span className="label">
                {o.label ? `Add a step on "${o.label}"` : "Add a step after this one"}
              </span>
              <AddStep
                label={o.label ? `Next step on "${o.label}"` : "Next step"}
                choices={choices}
                onAdd={(t) => onAddAfter(o.key, t)}
              />
            </div>
          ))}
          <button type="button" className="btn btn-danger btn-sm" onClick={onRemove}>
            Remove step
          </button>
        </>
      )}
    </div>
  );
}
