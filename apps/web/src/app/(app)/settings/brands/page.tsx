"use client";

import { useState, type FormEvent } from "react";
import { Badge, ErrorAlert, Field, PageHeader } from "@/components/ui";
import { ApiError, get, patch, post, type Brand } from "@/lib/api";
import { useSession } from "@/lib/session";
import { useAction, useLoad } from "@/lib/use-async";

export default function BrandsPage() {
  const { permissions, allBrands } = useSession();
  const canManage = permissions.has("brands.manage") && allBrands;
  const [showArchived, setShowArchived] = useState(false);
  const brands = useLoad(
    () => get<Brand[]>(`/brands${showArchived ? "?include_archived=true" : ""}`),
    [showArchived],
  );
  const action = useAction();
  const [name, setName] = useState("");
  const [editing, setEditing] = useState<{ id: string; name: string; legal_footer_text: string } | null>(
    null,
  );
  const fields = action.error instanceof ApiError ? action.error.fieldErrors() : {};

  async function create(e: FormEvent) {
    e.preventDefault();
    if (await action.run(() => post("/brands", { name }))) {
      setName("");
      await brands.reload();
    }
  }

  async function act(id: string, what: "archive" | "restore" | "make-default") {
    if (await action.run(() => post(`/brands/${id}/${what}`))) await brands.reload();
  }

  async function saveEdit(e: FormEvent) {
    e.preventDefault();
    if (!editing) return;
    if (
      await action.run(() =>
        patch(`/brands/${editing.id}`, {
          name: editing.name,
          legal_footer_text: editing.legal_footer_text || null,
        }),
      )
    ) {
      setEditing(null);
      await brands.reload();
    }
  }

  return (
    <>
      <PageHeader
        title="Brands"
        description="Each brand keeps its own campaigns, content, senders and settings. Members can be limited to some brands."
      />
      <ErrorAlert error={brands.error ?? action.error} />
      {canManage && (
        <form className="section row" onSubmit={create} style={{ alignItems: "flex-end" }}>
          <div style={{ flex: 1 }}>
            <Field label="New brand" name="brand-name" error={fields.name}>
              <input
                id="brand-name"
                required
                maxLength={120}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Brand name"
              />
            </Field>
          </div>
          <button
            className="btn btn-primary"
            type="submit"
            disabled={action.pending || !name.trim()}
            style={{ marginBottom: 16 }}
          >
            Add brand
          </button>
        </form>
      )}
      <div className="section">
        <label className="row small" style={{ marginBottom: 12 }}>
          <input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} />{" "}
          Show archived brands
        </label>
        <table className="table">
          <thead>
            <tr>
              <th>Name</th>
              <th>Footer text</th>
              <th>Status</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {brands.data?.map((b) =>
              editing?.id === b.id ? (
                <tr key={b.id}>
                  <td colSpan={4}>
                    <form className="row" onSubmit={saveEdit}>
                      <input
                        aria-label="Brand name"
                        value={editing.name}
                        onChange={(e) => setEditing({ ...editing, name: e.target.value })}
                      />
                      <input
                        aria-label="Legal footer text"
                        placeholder="Legal footer text"
                        style={{ flex: 1 }}
                        value={editing.legal_footer_text}
                        onChange={(e) => setEditing({ ...editing, legal_footer_text: e.target.value })}
                      />
                      <button className="btn btn-primary btn-sm" type="submit" disabled={action.pending}>
                        Save
                      </button>
                      <button className="btn btn-sm" type="button" onClick={() => setEditing(null)}>
                        Cancel
                      </button>
                    </form>
                  </td>
                </tr>
              ) : (
                <tr key={b.id}>
                  <td>
                    {b.name} {b.is_default && <Badge kind="accent">Default</Badge>}
                  </td>
                  <td className="muted">{b.legal_footer_text ?? "—"}</td>
                  <td>{b.archived_at ? <Badge>Archived</Badge> : <Badge kind="success">Active</Badge>}</td>
                  <td className="actions">
                    {permissions.has("brands.manage") && !b.archived_at && (
                      <button
                        className="btn btn-sm btn-ghost"
                        onClick={() =>
                          setEditing({ id: b.id, name: b.name, legal_footer_text: b.legal_footer_text ?? "" })
                        }
                      >
                        Edit
                      </button>
                    )}
                    {canManage && !b.archived_at && !b.is_default && (
                      <>
                        <button
                          className="btn btn-sm btn-ghost"
                          onClick={() => void act(b.id, "make-default")}
                        >
                          Make default
                        </button>
                        <button className="btn btn-sm btn-ghost" onClick={() => void act(b.id, "archive")}>
                          Archive
                        </button>
                      </>
                    )}
                    {canManage && b.archived_at && (
                      <button className="btn btn-sm btn-ghost" onClick={() => void act(b.id, "restore")}>
                        Restore
                      </button>
                    )}
                  </td>
                </tr>
              ),
            )}
          </tbody>
        </table>
      </div>
    </>
  );
}
