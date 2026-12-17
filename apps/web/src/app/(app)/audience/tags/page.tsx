"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";
import { EmptyState, ErrorAlert, Field, PageHeader } from "@/components/ui";
import { ApiError, del, get, patch, post, type Tag } from "@/lib/api";
import { useSession } from "@/lib/session";
import { useAction, useLoad } from "@/lib/use-async";

export default function TagsPage() {
  const { permissions } = useSession();
  const canWrite = permissions.has("tags.write");
  const tags = useLoad(() => get<Tag[]>("/tags"));
  const action = useAction();
  const fields = action.error instanceof ApiError ? action.error.fieldErrors() : {};
  const [name, setName] = useState("");
  const [color, setColor] = useState("#5f3dc4");
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);

  async function create(e: FormEvent) {
    e.preventDefault();
    if (await action.run(() => post("/tags", { name, color }))) {
      setName("");
      await tags.reload();
    }
  }

  async function rename(e: FormEvent) {
    e.preventDefault();
    if (renaming && (await action.run(() => patch(`/tags/${renaming.id}`, { name: renaming.name })))) {
      setRenaming(null);
      await tags.reload();
    }
  }

  async function remove(t: Tag) {
    if (!window.confirm(`Delete the tag "${t.name}"? It is removed from ${t.contact_count} contact(s).`))
      return;
    if (await action.run(() => del(`/tags/${t.id}`))) await tags.reload();
  }

  return (
    <>
      <PageHeader title="Tags" description="Labels for contacts, shared by every brand." />
      <ErrorAlert error={tags.error ?? action.error} />
      {canWrite && (
        <form
          className="section row"
          onSubmit={create}
          style={{ alignItems: "flex-end" }}
          aria-label="New tag"
        >
          <div style={{ flex: 1 }}>
            <Field label="New tag" name="tag-name" error={fields.name}>
              <input
                id="tag-name"
                required
                maxLength={80}
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </Field>
          </div>
          <Field label="Colour" name="tag-color">
            <input id="tag-color" type="color" value={color} onChange={(e) => setColor(e.target.value)} />
          </Field>
          <button
            className="btn btn-primary"
            type="submit"
            disabled={action.pending || !name.trim()}
            style={{ marginBottom: 16 }}
          >
            Add tag
          </button>
        </form>
      )}
      <div className="section">
        {tags.data?.length === 0 ? (
          <EmptyState title="No tags yet">
            Tag contacts to group them, for example by interest or event.
          </EmptyState>
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>Tag</th>
                <th>Contacts</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {tags.data?.map((t) => (
                <tr key={t.id}>
                  <td>
                    {renaming?.id === t.id ? (
                      <form className="row" onSubmit={rename}>
                        <input
                          aria-label="Tag name"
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
                      <span className="row" style={{ gap: 6 }}>
                        <span
                          aria-hidden
                          style={{
                            width: 10,
                            height: 10,
                            borderRadius: 5,
                            background: t.color ?? "#999",
                            display: "inline-block",
                          }}
                        />
                        <Link href={`/audience/contacts?tag_id=${t.id}`}>{t.name}</Link>
                      </span>
                    )}
                  </td>
                  <td>{t.contact_count.toLocaleString()}</td>
                  <td className="actions">
                    {canWrite && (
                      <>
                        <button
                          className="btn btn-sm btn-ghost"
                          onClick={() => setRenaming({ id: t.id, name: t.name })}
                        >
                          Rename
                        </button>
                        <button className="btn btn-sm btn-ghost" onClick={() => void remove(t)}>
                          Delete
                        </button>
                      </>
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
