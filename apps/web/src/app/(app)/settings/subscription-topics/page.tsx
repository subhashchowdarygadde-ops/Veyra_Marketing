"use client";

import { useState, type FormEvent } from "react";
import { CHANNEL_LABELS } from "@/components/audience";
import { Badge, EmptyState, ErrorAlert, Field, PageHeader } from "@/components/ui";
import { ApiError, get, patch, post, type Brand, type Channel, type Topic } from "@/lib/api";
import { useSession } from "@/lib/session";
import { useAction, useLoad } from "@/lib/use-async";

export default function SubscriptionTopicsPage() {
  const { permissions } = useSession();
  const canManage = permissions.has("compliance.manage");
  const [showArchived, setShowArchived] = useState(false);
  const topics = useLoad(
    () => get<Topic[]>(`/subscription-topics${showArchived ? "?include_archived=true" : ""}`),
    [showArchived],
  );
  const brands = useLoad(() => get<Brand[]>("/brands"));
  const action = useAction();
  const errors = action.error instanceof ApiError ? action.error.fieldErrors() : {};
  const [form, setForm] = useState({
    brand_id: "",
    channel: "email" as Channel,
    name: "",
    description: "",
    default_for_new: false,
  });
  const brandName = (id: string) => brands.data?.find((b) => b.id === id)?.name ?? "—";

  async function create(e: FormEvent) {
    e.preventDefault();
    const brand_id = form.brand_id || brands.data?.find((b) => b.is_default)?.id || brands.data?.[0]?.id;
    if (
      await action.run(() =>
        post("/subscription-topics", { ...form, brand_id, description: form.description || null }),
      )
    ) {
      setForm({ ...form, name: "", description: "", default_for_new: false });
      await topics.reload();
    }
  }

  async function toggleDefault(t: Topic) {
    if (
      await action.run(() => patch(`/subscription-topics/${t.id}`, { default_for_new: !t.default_for_new }))
    )
      await topics.reload();
  }

  async function act(id: string, what: "archive" | "restore") {
    if (await action.run(() => post(`/subscription-topics/${id}/${what}`))) await topics.reload();
  }

  return (
    <>
      <PageHeader
        title="Subscription topics"
        description="What people can subscribe to, per brand: for example a newsletter or product news. Consent to a channel and to each topic is recorded separately."
      />
      <ErrorAlert error={topics.error ?? action.error} />
      {canManage && (
        <form className="section" onSubmit={create} aria-label="New topic">
          <div className="grid-2">
            <Field label="Topic name" name="t-name" error={errors.name}>
              <input
                id="t-name"
                required
                maxLength={120}
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
              />
            </Field>
            <Field label="Brand" name="t-brand" error={errors.brand_id}>
              <select
                id="t-brand"
                value={form.brand_id}
                onChange={(e) => setForm({ ...form, brand_id: e.target.value })}
              >
                {brands.data?.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Channel" name="t-channel">
              <select
                id="t-channel"
                value={form.channel}
                onChange={(e) => setForm({ ...form, channel: e.target.value as Channel })}
              >
                {(Object.keys(CHANNEL_LABELS) as Channel[]).map((c) => (
                  <option key={c} value={c}>
                    {CHANNEL_LABELS[c]}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Description" name="t-description">
              <input
                id="t-description"
                maxLength={500}
                value={form.description}
                onChange={(e) => setForm({ ...form, description: e.target.value })}
              />
            </Field>
          </div>
          <label className="row small" style={{ marginBottom: 12 }}>
            <input
              type="checkbox"
              checked={form.default_for_new}
              onChange={(e) => setForm({ ...form, default_for_new: e.target.checked })}
            />{" "}
            Subscribe new opt-ins to this topic
          </label>
          <button className="btn btn-primary" type="submit" disabled={action.pending || !form.name.trim()}>
            Add topic
          </button>
        </form>
      )}
      <div className="section">
        <label className="row small" style={{ marginBottom: 12 }}>
          <input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} />{" "}
          Show archived topics
        </label>
        {topics.data?.length === 0 ? (
          <EmptyState title="No topics yet">
            Without topics, people opt in or out of all marketing on a channel.
          </EmptyState>
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>Topic</th>
                <th>Brand</th>
                <th>Channel</th>
                <th>New opt-ins</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {topics.data?.map((t) => (
                <tr key={t.id}>
                  <td>
                    {t.name} {t.archived_at && <Badge>Archived</Badge>}
                    {t.description && <div className="small muted">{t.description}</div>}
                  </td>
                  <td>{brandName(t.brand_id)}</td>
                  <td>{CHANNEL_LABELS[t.channel]}</td>
                  <td>{t.default_for_new ? "Subscribed by default" : "—"}</td>
                  <td className="actions">
                    {canManage && !t.archived_at && (
                      <>
                        <button className="btn btn-sm btn-ghost" onClick={() => void toggleDefault(t)}>
                          {t.default_for_new ? "Stop default" : "Make default"}
                        </button>
                        <button className="btn btn-sm btn-ghost" onClick={() => void act(t.id, "archive")}>
                          Archive
                        </button>
                      </>
                    )}
                    {canManage && t.archived_at && (
                      <button className="btn btn-sm btn-ghost" onClick={() => void act(t.id, "restore")}>
                        Restore
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </>
  );
}
