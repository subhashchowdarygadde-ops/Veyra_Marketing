"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";
import { Badge, EmptyState, ErrorAlert, Field, PageHeader } from "@/components/ui";
import { ApiError, get, post, type Brand, type SenderIdentity } from "@/lib/api";
import { useSession } from "@/lib/session";
import { useAction, useLoad } from "@/lib/use-async";

const EMPTY = { from_name: "", from_email: "", reply_to: "", brand_id: "" };

export default function SendersPage() {
  const { permissions, allBrands } = useSession();
  const canManage = permissions.has("channels.manage");
  const [showArchived, setShowArchived] = useState(false);
  const senders = useLoad(
    () => get<SenderIdentity[]>(`/sender-identities${showArchived ? "?include_archived=true" : ""}`),
    [showArchived],
  );
  const brands = useLoad(() => get<Brand[]>("/brands"));
  const action = useAction();
  const [form, setForm] = useState(EMPTY);
  const fields = action.error instanceof ApiError ? action.error.fieldErrors() : {};
  const brandName = (id: string | null) =>
    id ? (brands.data?.find((b) => b.id === id)?.name ?? "—") : "All brands";

  async function create(e: FormEvent) {
    e.preventDefault();
    const created = await action.run(() =>
      post("/sender-identities", {
        from_name: form.from_name,
        from_email: form.from_email,
        reply_to: form.reply_to || null,
        brand_id: form.brand_id || null,
      }),
    );
    if (created) {
      setForm(EMPTY);
      await senders.reload();
    }
  }

  async function setArchived(id: string, archived: boolean) {
    if (await action.run(() => post(`/sender-identities/${id}/${archived ? "archive" : "restore"}`)))
      await senders.reload();
  }

  return (
    <>
      <PageHeader
        title="Sender addresses"
        description="The From name and address of your emails. The address must be at one of your sending domains, and sending needs that domain verified."
      />
      <ErrorAlert error={senders.error ?? action.error} />
      {canManage && (
        <form className="section" onSubmit={create}>
          <div className="row" style={{ alignItems: "flex-start", flexWrap: "wrap" }}>
            <Field label="From name" name="from_name" error={fields.from_name}>
              <input
                id="from_name"
                required
                maxLength={100}
                value={form.from_name}
                onChange={(e) => setForm({ ...form, from_name: e.target.value })}
                placeholder="Kochi Spices"
              />
            </Field>
            <Field label="From address" name="from_email" error={fields.from_email}>
              <input
                id="from_email"
                type="email"
                required
                maxLength={254}
                value={form.from_email}
                onChange={(e) => setForm({ ...form, from_email: e.target.value })}
                placeholder="news@mail.example.com"
              />
            </Field>
            <Field label="Reply-to (optional)" name="reply_to" error={fields.reply_to}>
              <input
                id="reply_to"
                type="email"
                maxLength={254}
                value={form.reply_to}
                onChange={(e) => setForm({ ...form, reply_to: e.target.value })}
              />
            </Field>
            <Field label="Brand" name="sender-brand">
              <select
                id="sender-brand"
                value={form.brand_id}
                onChange={(e) => setForm({ ...form, brand_id: e.target.value })}
              >
                {allBrands && <option value="">All brands</option>}
                {brands.data
                  ?.filter((b) => !b.archived_at)
                  .map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name}
                    </option>
                  ))}
              </select>
            </Field>
          </div>
          <button
            className="btn btn-primary"
            type="submit"
            disabled={action.pending || !form.from_name.trim() || !form.from_email.trim()}
          >
            Add sender address
          </button>
        </form>
      )}
      <div className="section">
        <label className="row small" style={{ marginBottom: 12 }}>
          <input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} />{" "}
          Show archived
        </label>
        {senders.data?.length === 0 ? (
          <EmptyState title="No sender addresses yet">
            Add a <Link href="/settings/sending-domains">sending domain</Link> first, then an address at it.
          </EmptyState>
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>From</th>
                <th>Reply-to</th>
                <th>Brand</th>
                <th>Domain</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {senders.data?.map((s) => (
                <tr key={s.id}>
                  <td>
                    {s.from_name} &lt;{s.from_email}&gt; {s.archived_at && <Badge>Archived</Badge>}
                  </td>
                  <td className="muted">{s.reply_to ?? "—"}</td>
                  <td>{brandName(s.brand_id)}</td>
                  <td>
                    {s.domain}{" "}
                    {s.domain_status === "verified" ? (
                      <Badge kind="success">Verified</Badge>
                    ) : (
                      <Badge kind="warning">Not verified</Badge>
                    )}
                  </td>
                  <td className="actions">
                    {canManage && (
                      <button
                        className="btn btn-sm btn-ghost"
                        onClick={() => void setArchived(s.id, !s.archived_at)}
                        disabled={action.pending}
                      >
                        {s.archived_at ? "Restore" : "Archive"}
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
