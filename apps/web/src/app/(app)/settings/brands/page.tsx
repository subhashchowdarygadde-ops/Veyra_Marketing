"use client";

import { useState, type FormEvent } from "react";
import { Badge, ErrorAlert, Field, PageHeader } from "@/components/ui";
import { ApiError, get, patch, post, type Brand, type PostalAddress } from "@/lib/api";
import { useSession } from "@/lib/session";
import { useAction, useLoad } from "@/lib/use-async";

export default function BrandsPage() {
  const { permissions, allBrands, organization } = useSession();
  const canManage = permissions.has("brands.manage") && allBrands;
  const [showArchived, setShowArchived] = useState(false);
  const brands = useLoad(
    () => get<Brand[]>(`/brands${showArchived ? "?include_archived=true" : ""}`),
    [showArchived],
  );
  const action = useAction();
  const [name, setName] = useState("");
  const [editing, setEditing] = useState<{
    id: string;
    name: string;
    legal_footer_text: string;
    street: string;
    city: string;
    postal_code: string;
    country: string;
  } | null>(null);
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
          footer_address: addressFrom(editing),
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
              <th>Postal address</th>
              <th>Status</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {brands.data?.map((b) =>
              editing?.id === b.id ? (
                <tr key={b.id}>
                  <td colSpan={5}>
                    <form onSubmit={saveEdit} aria-label="Edit brand">
                      <div className="grid-2">
                        <Field label="Brand name" name="edit-brand-name" error={fields.name}>
                          <input
                            id="edit-brand-name"
                            value={editing.name}
                            onChange={(e) => setEditing({ ...editing, name: e.target.value })}
                          />
                        </Field>
                        <Field label="Legal footer text" name="edit-footer" error={fields.legal_footer_text}>
                          <input
                            id="edit-footer"
                            value={editing.legal_footer_text}
                            onChange={(e) => setEditing({ ...editing, legal_footer_text: e.target.value })}
                          />
                        </Field>
                      </div>
                      <p className="small muted">
                        Marketing emails show the brand&apos;s postal address in the footer; campaigns cannot
                        be sent without it.
                      </p>
                      <Field
                        label="Street address"
                        name="edit-street"
                        hint="One line per row, up to 5."
                        error={fields["footer_address.lines"] ?? fields.footer_address}
                      >
                        <textarea
                          id="edit-street"
                          rows={2}
                          value={editing.street}
                          onChange={(e) => setEditing({ ...editing, street: e.target.value })}
                        />
                      </Field>
                      <div className="grid-2">
                        <Field label="City" name="edit-city">
                          <input
                            id="edit-city"
                            value={editing.city}
                            onChange={(e) => setEditing({ ...editing, city: e.target.value })}
                          />
                        </Field>
                        <Field label="Postal code" name="edit-postal">
                          <input
                            id="edit-postal"
                            value={editing.postal_code}
                            onChange={(e) => setEditing({ ...editing, postal_code: e.target.value })}
                          />
                        </Field>
                      </div>
                      <Field label="Country code" name="edit-country" hint="Two letters, such as IN or DE.">
                        <input
                          id="edit-country"
                          maxLength={2}
                          value={editing.country}
                          onChange={(e) => setEditing({ ...editing, country: e.target.value.toUpperCase() })}
                        />
                      </Field>
                      <div className="row">
                        <button className="btn btn-primary btn-sm" type="submit" disabled={action.pending}>
                          Save
                        </button>
                        <button className="btn btn-sm" type="button" onClick={() => setEditing(null)}>
                          Cancel
                        </button>
                      </div>
                    </form>
                  </td>
                </tr>
              ) : (
                <tr key={b.id}>
                  <td>
                    {b.name} {b.is_default && <Badge kind="accent">Default</Badge>}
                  </td>
                  <td className="muted">{b.legal_footer_text ?? "—"}</td>
                  <td className="muted">{formatAddress(b.footer_address) ?? "—"}</td>
                  <td>{b.archived_at ? <Badge>Archived</Badge> : <Badge kind="success">Active</Badge>}</td>
                  <td className="actions">
                    {permissions.has("brands.manage") && !b.archived_at && (
                      <button
                        className="btn btn-sm btn-ghost"
                        onClick={() =>
                          setEditing({
                            id: b.id,
                            name: b.name,
                            legal_footer_text: b.legal_footer_text ?? "",
                            street: b.footer_address?.lines.join("\n") ?? "",
                            city: b.footer_address?.city ?? "",
                            postal_code: b.footer_address?.postal_code ?? "",
                            country: b.footer_address?.country ?? organization.country,
                          })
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

function addressFrom(e: {
  street: string;
  city: string;
  postal_code: string;
  country: string;
}): PostalAddress | null {
  const lines = e.street
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  if (!lines.length) return null;
  return {
    lines,
    ...(e.city.trim() ? { city: e.city.trim() } : {}),
    ...(e.postal_code.trim() ? { postal_code: e.postal_code.trim() } : {}),
    country: e.country.trim(),
  };
}

function formatAddress(a: PostalAddress | null): string | null {
  if (!a) return null;
  return [...a.lines, [a.city, a.postal_code].filter(Boolean).join(" "), a.country]
    .filter(Boolean)
    .join(", ");
}
