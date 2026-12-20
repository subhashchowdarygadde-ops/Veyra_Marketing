"use client";

import { useState } from "react";
import { Badge, ErrorAlert, Field } from "@/components/ui";
import {
  ApiError,
  patch,
  type ContactList,
  type CustomField,
  type Form,
  type FormDefinition,
  type FormField,
  type FormFieldType,
  type FormSettings,
  type Tag,
  type Topic,
} from "@/lib/api";
import { useAction } from "@/lib/use-async";

export function FormStatusBadge({ status }: { status: Form["status"] }) {
  if (status === "published") return <Badge kind="success">Published</Badge>;
  if (status === "archived") return <Badge>Archived</Badge>;
  return <Badge kind="accent">Draft</Badge>;
}

const TYPES: { value: FormFieldType; label: string }[] = [
  { value: "email", label: "Email" },
  { value: "phone", label: "Phone" },
  { value: "text", label: "Short text" },
  { value: "textarea", label: "Long text" },
  { value: "select", label: "Drop-down" },
  { value: "radio", label: "One choice" },
  { value: "checkboxes", label: "Several choices" },
  { value: "checkbox", label: "Checkbox" },
  { value: "hidden", label: "Hidden value" },
  { value: "consent", label: "Consent checkbox" },
];
const STANDARD: { value: string; label: string }[] = [
  { value: "first_name", label: "First name" },
  { value: "last_name", label: "Last name" },
  { value: "company_name", label: "Company" },
  { value: "job_title", label: "Job title" },
  { value: "country", label: "Country (two-letter code)" },
  { value: "region", label: "Region" },
  { value: "city", label: "City" },
  { value: "locale", label: "Language (locale)" },
];
const hasOptions = (t: FormFieldType) => t === "select" || t === "radio" || t === "checkboxes";

function newField(type: FormFieldType, taken: Set<string>): FormField {
  let base = type === "consent" ? "consent" : type;
  let id = base;
  for (let i = 2; taken.has(id); i++) id = `${base}_${i}`;
  base = TYPES.find((t) => t.value === type)!.label;
  return {
    id,
    type,
    label: base,
    required: type === "email",
    ...(type === "email" && { maps_to: "email" }),
    ...(type === "phone" && { maps_to: "phone" }),
    ...(hasOptions(type) && { options: [{ value: "option_1", label: "Option 1" }] }),
    ...(type === "consent" && {
      label: "Consent",
      consent: { channel: "email" as const, topic_id: null, text: "Yes, send me news and offers by email." },
    }),
  };
}

/** "value | label" per line, to keep the option editor a plain text box. */
const optionsToText = (o: FormField["options"]) => (o ?? []).map((x) => `${x.value} | ${x.label}`).join("\n");
const textToOptions = (t: string) =>
  t
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => {
      const [value, ...rest] = l.split("|");
      const v = value!.trim();
      return { value: v, label: rest.join("|").trim() || v };
    });

/**
 * Edits a form's working copy: its fields and its settings. Saving does not change what visitors see
 * until the form is published again.
 */
/** Whether each field starts a new step (the first field always starts the first one). */
const breaksOf = (fields: FormField[]) =>
  fields.map((f, j) => j > 0 && (f.step ?? 0) > (fields[j - 1]!.step ?? 0));
/** Step numbers from the "new step here" marks, so steps always follow the order of the fields. */
const withSteps = (fields: FormField[], breaks: boolean[]) => {
  let step = 0;
  return fields.map((f, j) => {
    if (j > 0 && breaks[j]) step += 1;
    return { ...f, step };
  });
};
const CHOICE: FormFieldType[] = ["select", "radio", "checkboxes", "checkbox"];

export function FormBuilder({
  form,
  customFields,
  topics,
  lists,
  tags,
  canWrite,
  onSaved,
}: {
  form: Form;
  customFields: CustomField[];
  topics: Topic[];
  lists: ContactList[];
  tags: Tag[];
  canWrite: boolean;
  onSaved: (f: Form) => void;
}) {
  const [def, setDef] = useState<FormDefinition>(form.definition);
  const [settings, setSettings] = useState<FormSettings>(form.settings);
  const [originsText, setOriginsText] = useState(form.settings.allowed_origins.join("\n"));
  const [countriesText, setCountriesText] = useState(form.settings.double_opt_in_countries.join(", "));
  const [optionsText, setOptionsText] = useState<Record<number, string>>({});
  const [addType, setAddType] = useState<FormFieldType>("text");
  const [saved, setSaved] = useState(false);
  const save = useAction();
  const errors = save.error instanceof ApiError ? save.error.fieldErrors() : {};
  const disabled = !canWrite || form.status === "archived";
  const brandTopics = topics.filter((t) => t.brand_id === form.brand_id && !t.archived_at);
  const usableLists = lists.filter(
    (l) => !l.archived_at && (l.brand_id === null || l.brand_id === form.brand_id),
  );
  const fieldErr = (i: number, key: string) => errors[`definition.fields.${i}.${key}`];

  const update = (i: number, change: Partial<FormField>) =>
    setDef((d) => ({ ...d, fields: d.fields.map((f, j) => (j === i ? { ...f, ...change } : f)) }));
  const move = (i: number, by: number) =>
    setDef((d) => {
      const fields = [...d.fields];
      const breaks = breaksOf(fields);
      const [f] = fields.splice(i, 1);
      const [b] = breaks.splice(i, 1);
      fields.splice(i + by, 0, f!);
      breaks.splice(i + by, 0, b!);
      return { ...d, fields: withSteps(fields, breaks) };
    });
  const setBreak = (i: number, on: boolean) =>
    setDef((d) => {
      const breaks = breaksOf(d.fields);
      breaks[i] = on;
      return { ...d, fields: withSteps(d.fields, breaks) };
    });
  const stepCount = Math.max(0, ...def.fields.map((f) => f.step ?? 0)) + 1;
  const toggle = (key: "list_ids" | "tag_ids", id: string, on: boolean) =>
    setSettings((s) => ({ ...s, [key]: on ? [...s[key], id] : s[key].filter((x) => x !== id) }));

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setSaved(false);
    const body = {
      version: form.version,
      definition: {
        ...def,
        step_titles:
          stepCount > 1 && (def.step_titles ?? []).some((t) => t?.trim())
            ? Array.from({ length: stepCount }, (_, j) => def.step_titles?.[j] ?? "")
            : null,
      },
      settings: {
        ...settings,
        allowed_origins: originsText
          .split(/[\s,]+/)
          .map((o) => o.trim().replace(/\/$/, ""))
          .filter(Boolean),
        double_opt_in_countries: countriesText
          .split(/[\s,]+/)
          .map((c) => c.trim().toUpperCase())
          .filter(Boolean),
      },
    };
    const f = await save.run(() => patch<Form>(`/forms/${form.id}`, body));
    if (f) {
      setSaved(true);
      onSaved(f);
    }
  }

  return (
    <form onSubmit={(e) => void submit(e)} noValidate aria-label="Form builder">
      <div className="section">
        <h2>Fields</h2>
        <div className="grid-2">
          <Field label="Heading" name="def-title" error={errors["definition.title"]}>
            <input
              id="def-title"
              value={def.title ?? ""}
              disabled={disabled}
              maxLength={200}
              onChange={(e) => setDef({ ...def, title: e.target.value || null })}
            />
          </Field>
          <Field label="Button text" name="def-submit" error={errors["definition.submit_label"]}>
            <input
              id="def-submit"
              value={def.submit_label}
              disabled={disabled}
              maxLength={80}
              onChange={(e) => setDef({ ...def, submit_label: e.target.value })}
            />
          </Field>
        </div>
        <Field label="Introduction" name="def-description">
          <textarea
            id="def-description"
            rows={2}
            value={def.description ?? ""}
            disabled={disabled}
            maxLength={1000}
            onChange={(e) => setDef({ ...def, description: e.target.value || null })}
          />
        </Field>
        {errors["definition.fields"] && (
          <p className="rule-error" role="alert">
            {errors["definition.fields"]}
          </p>
        )}
        <ol className="form-fields">
          {def.fields.map((f, i) => (
            <li key={i} className="form-field-card">
              {i > 0 && (
                <label className="row small" style={{ marginBottom: 8 }}>
                  <input
                    type="checkbox"
                    checked={breaksOf(def.fields)[i]}
                    disabled={disabled}
                    onChange={(e) => setBreak(i, e.target.checked)}
                  />{" "}
                  Start a new step with this field
                  {stepCount > 1 && <span className="muted"> (step {(f.step ?? 0) + 1})</span>}
                </label>
              )}
              {fieldErr(i, "step") && (
                <p className="rule-error" role="alert">
                  {fieldErr(i, "step")}
                </p>
              )}
              <div className="row" style={{ justifyContent: "space-between" }}>
                <strong>
                  {TYPES.find((t) => t.value === f.type)?.label}: {f.label || "Untitled"}
                </strong>
                {!disabled && (
                  <div className="row">
                    <button
                      type="button"
                      className="btn btn-sm btn-ghost"
                      disabled={i === 0}
                      onClick={() => move(i, -1)}
                      aria-label={`Move ${f.label} up`}
                    >
                      ↑
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm btn-ghost"
                      disabled={i === def.fields.length - 1}
                      onClick={() => move(i, 1)}
                      aria-label={`Move ${f.label} down`}
                    >
                      ↓
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm btn-ghost"
                      onClick={() => setDef({ ...def, fields: def.fields.filter((_, j) => j !== i) })}
                    >
                      Remove
                    </button>
                  </div>
                )}
              </div>
              <div className="grid-2">
                <Field label="Label" name={`f${i}-label`} error={fieldErr(i, "label")}>
                  <input
                    id={`f${i}-label`}
                    value={f.label}
                    disabled={disabled}
                    onChange={(e) => update(i, { label: e.target.value })}
                  />
                </Field>
                <Field
                  label="Key"
                  name={`f${i}-id`}
                  error={fieldErr(i, "id")}
                  hint="Column name in submissions and exports."
                >
                  <input
                    id={`f${i}-id`}
                    value={f.id}
                    disabled={disabled}
                    onChange={(e) => update(i, { id: e.target.value })}
                  />
                </Field>
              </div>
              {f.type !== "consent" && f.type !== "email" && f.type !== "phone" && (
                <Field
                  label="Save to contact field"
                  name={`f${i}-maps`}
                  error={fieldErr(i, "maps_to")}
                  hint="Answers that are not saved to a field are kept with the submission only."
                >
                  <select
                    id={`f${i}-maps`}
                    value={f.maps_to ?? ""}
                    disabled={disabled}
                    onChange={(e) => update(i, { maps_to: e.target.value || null })}
                  >
                    <option value="">Don&apos;t save to the contact</option>
                    <optgroup label="Contact">
                      {STANDARD.map((s) => (
                        <option key={s.value} value={s.value}>
                          {s.label}
                        </option>
                      ))}
                    </optgroup>
                    {customFields.length > 0 && (
                      <optgroup label="Custom fields">
                        {customFields
                          .filter((c) => !c.archived_at)
                          .map((c) => (
                            <option key={c.key} value={`attributes.${c.key}`}>
                              {c.label}
                            </option>
                          ))}
                      </optgroup>
                    )}
                  </select>
                </Field>
              )}
              {f.type === "hidden" ? (
                <Field
                  label="Value"
                  name={`f${i}-default`}
                  hint="Saved with every submission, for example the campaign or page."
                >
                  <input
                    id={`f${i}-default`}
                    value={f.default_value ?? ""}
                    disabled={disabled}
                    onChange={(e) => update(i, { default_value: e.target.value || null })}
                  />
                </Field>
              ) : f.type === "consent" ? (
                <>
                  <div className="grid-2">
                    <Field label="Channel" name={`f${i}-channel`} error={fieldErr(i, "consent.channel")}>
                      <select
                        id={`f${i}-channel`}
                        value={f.consent?.channel ?? "email"}
                        disabled={disabled}
                        onChange={(e) =>
                          update(i, {
                            consent: {
                              text: f.consent?.text ?? "",
                              channel: e.target.value as "email",
                              topic_id: null,
                            },
                          })
                        }
                      >
                        <option value="email">Email</option>
                        <option value="sms">SMS</option>
                        <option value="whatsapp">WhatsApp</option>
                      </select>
                    </Field>
                    <Field
                      label="Topic"
                      name={`f${i}-topic`}
                      error={fieldErr(i, "consent.topic_id")}
                      hint="Optional: subscribe to one topic of this brand."
                    >
                      <select
                        id={`f${i}-topic`}
                        value={f.consent?.topic_id ?? ""}
                        disabled={disabled}
                        onChange={(e) =>
                          update(i, { consent: { ...f.consent!, topic_id: e.target.value || null } })
                        }
                      >
                        <option value="">The whole channel</option>
                        {brandTopics
                          .filter((t) => t.channel === (f.consent?.channel ?? "email"))
                          .map((t) => (
                            <option key={t.id} value={t.id}>
                              {t.name}
                            </option>
                          ))}
                      </select>
                    </Field>
                  </div>
                  <Field
                    label="Consent wording"
                    name={`f${i}-text`}
                    error={fieldErr(i, "consent.text")}
                    hint="Shown next to the box and kept as proof with each consent. The box is never ticked in advance."
                  >
                    <textarea
                      id={`f${i}-text`}
                      rows={2}
                      value={f.consent?.text ?? ""}
                      disabled={disabled}
                      onChange={(e) => update(i, { consent: { ...f.consent!, text: e.target.value } })}
                    />
                  </Field>
                </>
              ) : (
                hasOptions(f.type) && (
                  <Field
                    label="Choices"
                    name={`f${i}-options`}
                    error={fieldErr(i, "options")}
                    hint="One per line: value | label"
                  >
                    <textarea
                      id={`f${i}-options`}
                      rows={3}
                      value={optionsText[i] ?? optionsToText(f.options)}
                      disabled={disabled}
                      onChange={(e) => {
                        setOptionsText({ ...optionsText, [i]: e.target.value });
                        update(i, { options: textToOptions(e.target.value) });
                      }}
                    />
                  </Field>
                )
              )}
              {f.type !== "hidden" && f.type !== "email" && f.type !== "phone" && i > 0 && (
                <ShowIf
                  i={i}
                  field={f}
                  earlier={def.fields.slice(0, i).filter((x) => CHOICE.includes(x.type) && !x.show_if)}
                  disabled={disabled}
                  error={
                    fieldErr(i, "show_if.field") ?? fieldErr(i, "show_if.values") ?? fieldErr(i, "show_if")
                  }
                  onChange={(show_if) => update(i, { show_if })}
                />
              )}
              {f.type !== "hidden" && (
                <label className="row small">
                  <input
                    type="checkbox"
                    checked={Boolean(f.required)}
                    disabled={disabled}
                    onChange={(e) => update(i, { required: e.target.checked })}
                  />{" "}
                  Required
                </label>
              )}
            </li>
          ))}
        </ol>
        {stepCount > 1 && (
          <fieldset className="section-sub">
            <legend>Step titles (optional)</legend>
            {errors["definition.step_titles"] && (
              <p className="rule-error" role="alert">
                {errors["definition.step_titles"]}
              </p>
            )}
            <div className="grid-2">
              {Array.from({ length: stepCount }, (_, j) => (
                <Field key={j} label={`Step ${j + 1} title`} name={`step-title-${j}`}>
                  <input
                    id={`step-title-${j}`}
                    maxLength={120}
                    disabled={disabled}
                    value={def.step_titles?.[j] ?? ""}
                    onChange={(e) => {
                      const titles = Array.from({ length: stepCount }, (_, k) => def.step_titles?.[k] ?? "");
                      titles[j] = e.target.value;
                      setDef({ ...def, step_titles: titles });
                    }}
                  />
                </Field>
              ))}
            </div>
          </fieldset>
        )}
        {!disabled && (
          <div className="row">
            <label htmlFor="add-type" className="sr-only">
              Field type
            </label>
            <select
              id="add-type"
              value={addType}
              onChange={(e) => setAddType(e.target.value as FormFieldType)}
            >
              {TYPES.map((t) => (
                <option key={t.value} value={t.value}>
                  {t.label}
                </option>
              ))}
            </select>
            <button
              type="button"
              className="btn"
              disabled={def.fields.length >= 30}
              onClick={() => {
                setOptionsText({});
                setDef({
                  ...def,
                  fields: [...def.fields, newField(addType, new Set(def.fields.map((f) => f.id)))],
                });
              }}
            >
              Add field
            </button>
          </div>
        )}
      </div>

      <div className="section">
        <h2>After submitting</h2>
        <Field label="Thank-you message" name="set-success" error={errors["settings.success_message"]}>
          <input
            id="set-success"
            value={settings.success_message}
            disabled={disabled}
            maxLength={500}
            onChange={(e) => setSettings({ ...settings, success_message: e.target.value })}
          />
        </Field>
        <Field
          label="Or send people to a page"
          name="set-redirect"
          error={errors["settings.redirect_url"]}
          hint="An https:// address. Leave empty to show the message."
        >
          <input
            id="set-redirect"
            value={settings.redirect_url ?? ""}
            disabled={disabled}
            placeholder="https://www.example.com/thanks"
            onChange={(e) => setSettings({ ...settings, redirect_url: e.target.value.trim() || null })}
          />
        </Field>
        <div className="grid-2">
          <fieldset className="checks" disabled={disabled}>
            <legend>Add to lists</legend>
            {errors["settings.list_ids"] && <span className="error">{errors["settings.list_ids"]}</span>}
            {usableLists.length === 0 && <span className="small muted">No lists for this brand.</span>}
            {usableLists.map((l) => (
              <label key={l.id}>
                <input
                  type="checkbox"
                  checked={settings.list_ids.includes(l.id)}
                  onChange={(e) => toggle("list_ids", l.id, e.target.checked)}
                />{" "}
                {l.name}
              </label>
            ))}
          </fieldset>
          <fieldset className="checks" disabled={disabled}>
            <legend>Apply tags</legend>
            {tags.length === 0 && <span className="small muted">No tags yet.</span>}
            {tags.map((t) => (
              <label key={t.id}>
                <input
                  type="checkbox"
                  checked={settings.tag_ids.includes(t.id)}
                  onChange={(e) => toggle("tag_ids", t.id, e.target.checked)}
                />{" "}
                {t.name}
              </label>
            ))}
          </fieldset>
        </div>
      </div>

      <div className="section">
        <h2>Double opt-in</h2>
        <p className="small muted">
          With double opt-in, people confirm by email before their consent is recorded. Their details, lists
          and tags are saved at once either way.
        </p>
        <Field label="Ask people to confirm" name="set-doi" error={errors["settings.double_opt_in"]}>
          <select
            id="set-doi"
            value={settings.double_opt_in}
            disabled={disabled}
            onChange={(e) =>
              setSettings({ ...settings, double_opt_in: e.target.value as FormSettings["double_opt_in"] })
            }
          >
            <option value="off">Never</option>
            <option value="on">Always</option>
            <option value="countries">For some countries</option>
          </select>
        </Field>
        {settings.double_opt_in === "countries" && (
          <Field
            label="Countries"
            name="set-countries"
            error={errors["settings.double_opt_in_countries"]}
            hint="Two-letter codes, for example DE, AT, CH. People whose country is unknown confirm too."
          >
            <input
              id="set-countries"
              value={countriesText}
              disabled={disabled}
              onChange={(e) => setCountriesText(e.target.value)}
            />
          </Field>
        )}
      </div>

      <div className="section">
        <h2>Embedding</h2>
        <Field
          label="Sites that may embed this form"
          name="set-origins"
          error={Object.entries(errors).find(([k]) => k.startsWith("settings.allowed_origins"))?.[1]}
          hint="One per line, such as https://www.example.com. The hosted page always works."
        >
          <textarea
            id="set-origins"
            rows={3}
            value={originsText}
            disabled={disabled}
            onChange={(e) => setOriginsText(e.target.value)}
          />
        </Field>
      </div>

      <ErrorAlert error={save.error} />
      {saved && !save.error && (
        <p className="small" role="status">
          Saved. {form.status === "published" ? "Publish to update what visitors see." : ""}
        </p>
      )}
      {!disabled && (
        <button className="btn btn-primary" disabled={save.pending}>
          Save changes
        </button>
      )}
    </form>
  );
}

/** "Show only when": a condition on an earlier choice field that is always shown. */
function ShowIf({
  i,
  field,
  earlier,
  disabled,
  error,
  onChange,
}: {
  i: number;
  field: FormField;
  earlier: FormField[];
  disabled: boolean;
  error?: string;
  onChange: (v: FormField["show_if"]) => void;
}) {
  const source = earlier.find((x) => x.id === field.show_if?.field);
  const choices =
    source?.type === "checkbox"
      ? [
          { value: "true", label: "Ticked" },
          { value: "false", label: "Not ticked" },
        ]
      : (source?.options ?? []);
  if (earlier.length === 0 && !field.show_if) return null;
  return (
    <div className="grid-2">
      <Field label="Show only when" name={`f${i}-showif`} error={error}>
        <select
          id={`f${i}-showif`}
          value={field.show_if?.field ?? ""}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value ? { field: e.target.value, values: [] } : null)}
        >
          <option value="">Always show</option>
          {earlier.map((x) => (
            <option key={x.id} value={x.id}>
              {x.label || x.id}
            </option>
          ))}
        </select>
      </Field>
      {field.show_if && (
        <fieldset className="checks">
          <legend>is one of</legend>
          {choices.map((o) => (
            <label key={o.value}>
              <input
                type="checkbox"
                disabled={disabled}
                checked={field.show_if!.values.includes(o.value)}
                onChange={(e) =>
                  onChange({
                    field: field.show_if!.field,
                    values: e.target.checked
                      ? [...field.show_if!.values, o.value]
                      : field.show_if!.values.filter((v) => v !== o.value),
                  })
                }
              />{" "}
              {o.label}
            </label>
          ))}
        </fieldset>
      )}
    </div>
  );
}
