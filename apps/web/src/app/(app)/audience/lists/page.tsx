"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";
import { Badge, EmptyState, ErrorAlert, Field, PageHeader } from "@/components/ui";
import { ApiError, get, patch, post, type Brand, type ContactList } from "@/lib/api";
import { useSession } from "@/lib/session";
import { useAction, useLoad } from "@/lib/use-async";

export default function ListsPage() {
  const { permissions, allBrands } = useSession();
  const canWrite = permissions.has("lists.write");
  const [showArchived, setShowArchived] = useState(false);
  const lists = useLoad(
    () => get<ContactList[]>(`/lists${showArchived ? "?include_archived=true" : ""}`),
    [showArchived],
  );
  const brands = useLoad(() => get<Brand[]>("/brands"));
  const action = useAction();
  const fields = action.error instanceof ApiError ? action.error.fieldErrors() : {};
  const [form, setForm] = useState({ name: "", description: "", brand_id: "" });
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  const brandName = (id: string | null) =>
    id ? (brands.data?.find((b) => b.id === id)?.name ?? "—") : "All brands";

  async function create(e: FormEvent) {
    e.preventDefault();
    const brand_id = form.brand_id || (allBrands ? null : (brands.data?.[0]?.id ?? null));
    if (
      await action.run(() =>
        post("/lists", { name: form.name, description: form.description || null, brand_id }),
      )
    ) {
      setForm({ name: "", description: "", brand_id: "" });
      await lists.reload();
    }
  }

  async function act(id: string, what: "archive" | "restore") {
    if (await action.run(() => post(`/lists/${id}/${what}`))) await lists.reload();
  }

  async function rename(e: FormEvent) {
    e.preventDefault();
    if (renaming && (await action.run(() => patch(`/lists/${renaming.id}`, { name: renaming.name })))) {
      setRenaming(null);
      await lists.reload();
    }
  }

  return (
    <>
      <PageHeader
        title="Lists"
        description="Static lists of contacts. A list belongs to one brand or is shared by all brands."
      />
      <ErrorAlert error={lists.error ?? action.error} />
      {canWrite && (
        <form className="section" onSubmit={create} aria-label="New list">
          <div className="grid-2">
            <Field label="List name" name="list-name" error={fields.name}>
              <input
                id="list-name"
                required
                maxLength={120}
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
              />
            </Field>
            <Field label="Brand" name="list-brand" error={fields.brand_id}>
              <select
                id="list-brand"
                value={form.brand_id}
                onChange={(e) => setForm({ ...form, brand_id: e.target.value })}
              >
                {allBrands && <option value="">All brands (shared)</option>}
                {brands.data?.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </select>
            </Field>
          </div>
          <Field label="Description" name="list-description">
            <input
              id="list-description"
              maxLength={1000}
              value={form.description}
              onChange={(e) => setForm({ ...form, description: e.target.value })}
            />
          </Field>
          <button className="btn btn-primary" type="submit" disabled={action.pending || !form.name.trim()}>
            Create list
          </button>
        </form>
      )}
      <div className="section">
        <label className="row small" style={{ marginBottom: 12 }}>
          <input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} />{" "}
          Show archived lists
        </label>
        {lists.data?.length === 0 ? (
          <EmptyState title="No lists yet">
            Lists group contacts by hand, for example everyone who attended an event.
          </EmptyState>
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>Name</th>
                <th>Brand</th>
                <th>Contacts</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {lists.data?.map((l) => (
                <tr key={l.id}>
                  <td>
                    {renaming?.id === l.id ? (
                      <form className="row" onSubmit={rename}>
                        <input
                          aria-label="List name"
                          value={renaming.name}
                          onChange={(e) => setRenaming({ ...renaming, name: e.target.value })}
                        />
                        <button className="btn btn-sm btn-primary" type="submit">
                          Save
                        </button>
                        <button className="btn btn-sm" type="button" onClick={() => setRenaming(null)}>
                          Cancel
                        </button>
                      </form>
                    ) : (
                      <>
                        <Link href={`/audience/contacts?list_id=${l.id}`}>{l.name}</Link>{" "}
                        {l.archived_at && <Badge>Archived</Badge>}
                        {l.description && <div className="small muted">{l.description}</div>}
                      </>
                    )}
                  </td>
                  <td>{brandName(l.brand_id)}</td>
                  <td>{l.member_count.toLocaleString()}</td>
                  <td className="actions">
                    {canWrite && !l.archived_at && (
                      <>
                        <button
                          className="btn btn-sm btn-ghost"
                          onClick={() => setRenaming({ id: l.id, name: l.name })}
                        >
                          Rename
                        </button>
                        <button className="btn btn-sm btn-ghost" onClick={() => void act(l.id, "archive")}>
                          Archive
                        </button>
                      </>
                    )}
                    {canWrite && l.archived_at && (
                      <button className="btn btn-sm btn-ghost" onClick={() => void act(l.id, "restore")}>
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
