"use client";

import { useMemo, useState, type FormEvent } from "react";
import { Badge, ErrorAlert, Field, PageHeader } from "@/components/ui";
import { ApiError, del, get, patch, post, type Permission, type Role } from "@/lib/api";
import { useSession } from "@/lib/session";
import { useAction, useLoad } from "@/lib/use-async";

export default function RolesPage() {
  const { permissions: mine } = useSession();
  const canManage = mine.has("org.roles.manage");
  const data = useLoad(async () => {
    const [roles, catalogue] = await Promise.all([get<Role[]>("/roles"), get<Permission[]>("/permissions")]);
    return { roles, catalogue };
  });
  const action = useAction();
  const [form, setForm] = useState<{
    id: string | null;
    name: string;
    description: string;
    permissions: string[];
  } | null>(null);
  const fields = action.error instanceof ApiError ? action.error.fieldErrors() : {};
  const groups = useMemo(() => {
    const g = new Map<string, Permission[]>();
    for (const p of data.data?.catalogue ?? []) g.set(p.group, [...(g.get(p.group) ?? []), p]);
    return [...g];
  }, [data.data]);
  const label = (code: string) => data.data?.catalogue.find((p) => p.code === code)?.label ?? code;

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!form) return;
    const body = { name: form.name, description: form.description || null, permissions: form.permissions };
    const ok = await action.run(() => (form.id ? patch(`/roles/${form.id}`, body) : post("/roles", body)));
    if (ok) {
      setForm(null);
      await data.reload();
    }
  }

  async function remove(id: string) {
    await action.run(() => del(`/roles/${id}`));
    await data.reload();
  }

  return (
    <>
      <PageHeader
        title="Roles"
        description="Default roles cover most teams. Custom roles can hold only permissions you have yourself."
        actions={
          canManage &&
          !form && (
            <button
              className="btn btn-primary"
              onClick={() => setForm({ id: null, name: "", description: "", permissions: [] })}
            >
              New role
            </button>
          )
        }
      />
      <ErrorAlert error={data.error ?? action.error} />
      {form && (
        <form className="section" onSubmit={save} noValidate>
          <h2>{form.id ? "Edit role" : "New role"}</h2>
          <div className="grid-2">
            <Field label="Name" name="role-name" error={fields.name}>
              <input
                id="role-name"
                required
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
              />
            </Field>
            <Field label="Description" name="role-description">
              <input
                id="role-description"
                value={form.description}
                onChange={(e) => setForm({ ...form, description: e.target.value })}
              />
            </Field>
          </div>
          {groups.map(([group, perms]) => (
            <fieldset key={group} style={{ border: 0, padding: 0, margin: "0 0 12px" }}>
              <legend style={{ fontWeight: 500 }}>{group}</legend>
              <div className="checks">
                {perms.map((p) => (
                  <label key={p.code} title={p.code}>
                    <input
                      type="checkbox"
                      disabled={!mine.has(p.code)}
                      checked={form.permissions.includes(p.code)}
                      onChange={(e) =>
                        setForm({
                          ...form,
                          permissions: e.target.checked
                            ? [...form.permissions, p.code]
                            : form.permissions.filter((x) => x !== p.code),
                        })
                      }
                    />
                    {p.label} {!p.available && <Badge>Planned</Badge>}
                  </label>
                ))}
              </div>
            </fieldset>
          ))}
          <div className="row">
            <button className="btn btn-primary" type="submit" disabled={action.pending}>
              Save role
            </button>
            <button className="btn" type="button" onClick={() => setForm(null)}>
              Cancel
            </button>
          </div>
        </form>
      )}
      <div className="section">
        <table className="table">
          <thead>
            <tr>
              <th>Role</th>
              <th>Members</th>
              <th>Permissions</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {data.data?.roles.map((r) => (
              <tr key={r.id}>
                <td>
                  {r.name} {r.is_system ? <Badge>Default</Badge> : <Badge kind="accent">Custom</Badge>}
                  {r.description && <div className="small muted">{r.description}</div>}
                </td>
                <td>{r.member_count ?? 0}</td>
                <td className="small muted">
                  {r.permissions.length === data.data!.catalogue.length
                    ? "All permissions"
                    : r.permissions.map(label).join(", ")}
                </td>
                <td className="actions">
                  {canManage && !r.is_system && (
                    <>
                      <button
                        className="btn btn-sm btn-ghost"
                        onClick={() =>
                          setForm({
                            id: r.id,
                            name: r.name,
                            description: r.description ?? "",
                            permissions: r.permissions,
                          })
                        }
                      >
                        Edit
                      </button>
                      <button className="btn btn-sm btn-ghost" onClick={() => void remove(r.id)}>
                        Delete
                      </button>
                    </>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
