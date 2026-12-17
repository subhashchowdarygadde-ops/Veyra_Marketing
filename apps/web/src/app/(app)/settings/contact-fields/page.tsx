"use client";

import { useState, type FormEvent } from "react";
import { Badge, EmptyState, ErrorAlert, Field, PageHeader } from "@/components/ui";
import { ApiError, get, patch, post, type CustomField } from "@/lib/api";
import { useSession } from "@/lib/session";
import { useAction, useLoad } from "@/lib/use-async";

const TYPES: Record<CustomField["data_type"], string> = {
  text: "Text",
  number: "Number",
  date: "Date",
  datetime: "Date and time",
  boolean: "Yes / no",
  url: "Web address",
  single_select: "One choice",
  multi_select: "Several choices",
};

const toKey = (label: string) =>
  label
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .replace(/^(\d)/, "f_$1")
    .slice(0, 50);

/** "Gold, Silver" -> [{ value: "gold", label: "Gold" }, ...] */
const toOptions = (text: string) =>
  text
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .map((label) => ({ value: toKey(label) || label, label }));

export default function ContactFieldsPage() {
  const { permissions, allBrands } = useSession();
  const canManage = permissions.has("contact_fields.manage") && allBrands;
  const [showArchived, setShowArchived] = useState(false);
  const fields = useLoad(
    () => get<CustomField[]>(`/custom-fields${showArchived ? "?include_archived=true" : ""}`),
    [showArchived],
  );
  const action = useAction();
  const errors = action.error instanceof ApiError ? action.error.fieldErrors() : {};
  const [form, setForm] = useState({
    label: "",
    key: "",
    data_type: "text" as CustomField["data_type"],
    options: "",
  });
  const [editing, setEditing] = useState<{ id: string; label: string; options: string } | null>(null);
  const isSelect = (t: string) => t === "single_select" || t === "multi_select";

  async function create(e: FormEvent) {
    e.preventDefault();
    const body = {
      label: form.label,
      key: form.key || toKey(form.label),
      data_type: form.data_type,
      ...(isSelect(form.data_type) && { options: toOptions(form.options) }),
    };
    if (await action.run(() => post("/custom-fields", body))) {
      setForm({ label: "", key: "", data_type: "text", options: "" });
      await fields.reload();
    }
  }

  async function save(e: FormEvent, f: CustomField) {
    e.preventDefault();
    if (!editing) return;
    // Keep existing option values; new labels get new values.
    const existing = new Map(f.options.map((o) => [o.label, o.value]));
    const options = toOptions(editing.options).map((o) => ({
      ...o,
      value: existing.get(o.label) ?? o.value,
    }));
    if (
      await action.run(() =>
        patch(`/custom-fields/${f.id}`, { label: editing.label, ...(isSelect(f.data_type) && { options }) }),
      )
    ) {
      setEditing(null);
      await fields.reload();
    }
  }

  async function act(id: string, what: "archive" | "restore") {
    if (await action.run(() => post(`/custom-fields/${id}/${what}`))) await fields.reload();
  }

  return (
    <>
      <PageHeader
        title="Contact fields"
        description="Extra fields on every contact, for example plan, industry or renewal date. A field's type cannot change once created."
      />
      <ErrorAlert error={fields.error ?? action.error} />
      {canManage && (
        <form className="section" onSubmit={create} aria-label="New contact field">
          <div className="grid-2">
            <Field label="Label" name="cf-label" error={errors.label}>
              <input
                id="cf-label"
                required
                maxLength={100}
                value={form.label}
                onChange={(e) => setForm({ ...form, label: e.target.value })}
              />
            </Field>
            <Field
              label="Key"
              name="cf-key"
              error={errors.key}
              hint="Used by imports and the API. Cannot change later."
            >
              <input
                id="cf-key"
                maxLength={50}
                placeholder={toKey(form.label)}
                value={form.key}
                onChange={(e) => setForm({ ...form, key: e.target.value })}
              />
            </Field>
            <Field label="Type" name="cf-type">
              <select
                id="cf-type"
                value={form.data_type}
                onChange={(e) => setForm({ ...form, data_type: e.target.value as CustomField["data_type"] })}
              >
                {Object.entries(TYPES).map(([v, l]) => (
                  <option key={v} value={v}>
                    {l}
                  </option>
                ))}
              </select>
            </Field>
            {isSelect(form.data_type) && (
              <Field label="Options" name="cf-options" error={errors.options} hint="Separate with commas">
                <input
                  id="cf-options"
                  value={form.options}
                  onChange={(e) => setForm({ ...form, options: e.target.value })}
                />
              </Field>
            )}
          </div>
          <button className="btn btn-primary" type="submit" disabled={action.pending || !form.label.trim()}>
            Add field
          </button>
        </form>
      )}
      <div className="section">
        <label className="row small" style={{ marginBottom: 12 }}>
          <input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} />{" "}
          Show archived fields
        </label>
        {fields.data?.length === 0 ? (
          <EmptyState title="No custom fields yet">
            Add fields for the information your team tracks about contacts.
          </EmptyState>
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>Label</th>
                <th>Key</th>
                <th>Type</th>
                <th>Options</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {fields.data?.map((f) =>
                editing?.id === f.id ? (
                  <tr key={f.id}>
                    <td colSpan={5}>
                      <form className="row" onSubmit={(e) => void save(e, f)}>
                        <input
                          aria-label="Field label"
                          value={editing.label}
                          onChange={(e) => setEditing({ ...editing, label: e.target.value })}
                        />
                        {isSelect(f.data_type) && (
                          <input
                            aria-label="Options"
                            style={{ flex: 1 }}
                            value={editing.options}
                            onChange={(e) => setEditing({ ...editing, options: e.target.value })}
                          />
                        )}
                        <button className="btn btn-sm btn-primary" type="submit">
                          Save
                        </button>
                        <button className="btn btn-sm" type="button" onClick={() => setEditing(null)}>
                          Cancel
                        </button>
                      </form>
                    </td>
                  </tr>
                ) : (
                  <tr key={f.id}>
                    <td>
                      {f.label} {f.archived_at && <Badge>Archived</Badge>}
                    </td>
                    <td className="mono">{f.key}</td>
                    <td>{TYPES[f.data_type]}</td>
                    <td className="small">{f.options.map((o) => o.label).join(", ") || "—"}</td>
                    <td className="actions">
                      {canManage && !f.archived_at && (
                        <>
                          <button
                            className="btn btn-sm btn-ghost"
                            onClick={() =>
                              setEditing({
                                id: f.id,
                                label: f.label,
                                options: f.options.map((o) => o.label).join(", "),
                              })
                            }
                          >
                            Edit
                          </button>
                          <button className="btn btn-sm btn-ghost" onClick={() => void act(f.id, "archive")}>
                            Archive
                          </button>
                        </>
                      )}
                      {canManage && f.archived_at && (
                        <button className="btn btn-sm btn-ghost" onClick={() => void act(f.id, "restore")}>
                          Restore
                        </button>
                      )}
                    </td>
                  </tr>
                ),
              )}
            </tbody>
          </table>
        )}
      </div>
    </>
  );
}
