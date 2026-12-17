"use client";

import { useState, type FormEvent } from "react";
import { BrandAccessPicker } from "@/components/brand-access";
import { Badge, DateTime, ErrorAlert, Field, Notice, PageHeader } from "@/components/ui";
import {
  ApiError,
  del,
  get,
  patch,
  post,
  type Brand,
  type Invitation,
  type Member,
  type Role,
} from "@/lib/api";
import { useSession } from "@/lib/session";
import { useAction, useLoad } from "@/lib/use-async";

const ALL_BRANDS_ROLES = new Set(["owner", "admin"]);

export default function MembersPage() {
  const { me, organization, permissions, allBrands } = useSession();
  const canManage = permissions.has("org.members.manage") && allBrands;
  const data = useLoad(async () => {
    const [members, roles, brands, invitations] = await Promise.all([
      get<Member[]>("/members"),
      get<Role[]>("/roles"),
      get<Brand[]>("/brands"),
      canManage ? get<Invitation[]>("/invitations") : Promise.resolve([]),
    ]);
    return { members, roles, brands, invitations };
  }, [canManage]);
  const action = useAction();
  const [invite, setInvite] = useState({
    email: "",
    role_id: "",
    brand_access: "all" as "all" | "selected",
    brand_ids: [] as string[],
  });
  const [sent, setSent] = useState<string | null>(null);
  const [editing, setEditing] = useState<{
    id: string;
    role_id: string;
    brand_access: "all" | "selected";
    brand_ids: string[];
  } | null>(null);
  const fields = action.error instanceof ApiError ? action.error.fieldErrors() : {};
  const roleKey = (id: string) => data.data?.roles.find((r) => r.id === id)?.system_key ?? "";
  const brandName = (id: string) => data.data?.brands.find((b) => b.id === id)?.name ?? "Archived brand";

  async function sendInvite(e: FormEvent) {
    e.preventDefault();
    setSent(null);
    const body = { ...invite, brand_ids: invite.brand_access === "selected" ? invite.brand_ids : undefined };
    if (await action.run(() => post("/invitations", body))) {
      setSent(invite.email);
      setInvite({ email: "", role_id: invite.role_id, brand_access: "all", brand_ids: [] });
      await data.reload();
    }
  }

  async function saveMember(e: FormEvent) {
    e.preventDefault();
    if (!editing) return;
    const body = {
      role_id: editing.role_id,
      brand_access: editing.brand_access,
      brand_ids: editing.brand_access === "selected" ? editing.brand_ids : undefined,
    };
    if (await action.run(() => patch(`/members/${editing.id}`, body))) {
      setEditing(null);
      await data.reload();
    }
  }

  async function run(fn: () => Promise<unknown>) {
    await action.run(fn);
    await data.reload();
  }

  return (
    <>
      <PageHeader title="Members" description={`People who can sign in to ${organization.display_name}.`} />
      <ErrorAlert error={data.error ?? action.error} />
      {canManage && data.data && (
        <form className="section" onSubmit={sendInvite} noValidate>
          <h2>Invite someone</h2>
          {sent && <Notice>Invitation sent to {sent}.</Notice>}
          <div className="grid-2">
            <Field label="Email" name="invite-email" error={fields.email}>
              <input
                id="invite-email"
                type="email"
                required
                value={invite.email}
                onChange={(e) => setInvite({ ...invite, email: e.target.value })}
              />
            </Field>
            <Field label="Role" name="invite-role" error={fields.role_id}>
              <select
                id="invite-role"
                required
                value={invite.role_id}
                onChange={(e) => setInvite({ ...invite, role_id: e.target.value })}
              >
                <option value="">Choose a role</option>
                {data.data.roles.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                  </option>
                ))}
              </select>
            </Field>
          </div>
          <BrandAccessPicker
            brands={data.data.brands}
            value={invite}
            forceAll={ALL_BRANDS_ROLES.has(roleKey(invite.role_id))}
            onChange={(v) => setInvite({ ...invite, ...v })}
          />
          <button
            className="btn btn-primary"
            type="submit"
            disabled={action.pending || !invite.email || !invite.role_id}
          >
            Send invitation
          </button>
        </form>
      )}

      <div className="section">
        <table className="table">
          <thead>
            <tr>
              <th>Name</th>
              <th>Role</th>
              <th>Brands</th>
              <th>Status</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {data.data?.members.map((m) =>
              editing?.id === m.id ? (
                <tr key={m.id}>
                  <td colSpan={5}>
                    <form onSubmit={saveMember}>
                      <p>
                        <strong>{m.name}</strong> <span className="muted">{m.email}</span>
                      </p>
                      <Field label="Role" name="edit-role">
                        <select
                          id="edit-role"
                          value={editing.role_id}
                          onChange={(e) => setEditing({ ...editing, role_id: e.target.value })}
                        >
                          {data.data!.roles.map((r) => (
                            <option key={r.id} value={r.id}>
                              {r.name}
                            </option>
                          ))}
                        </select>
                      </Field>
                      <BrandAccessPicker
                        brands={data.data!.brands}
                        value={editing}
                        forceAll={ALL_BRANDS_ROLES.has(roleKey(editing.role_id))}
                        onChange={(v) => setEditing({ ...editing, ...v })}
                      />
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
                <tr key={m.id}>
                  <td>
                    {m.name}
                    <div className="small muted">{m.email}</div>
                  </td>
                  <td>{m.role_name}</td>
                  <td className="small">
                    {m.brand_access === "all" ? "All brands" : (m.brand_ids ?? []).map(brandName).join(", ")}
                  </td>
                  <td>
                    {m.status === "active" ? (
                      <Badge kind="success">Active</Badge>
                    ) : (
                      <Badge kind="danger">Disabled</Badge>
                    )}
                  </td>
                  <td className="actions">
                    {canManage && m.user_id !== me.id && (
                      <>
                        <button
                          className="btn btn-sm btn-ghost"
                          onClick={() =>
                            setEditing({
                              id: m.id,
                              role_id: m.role_id,
                              brand_access: m.brand_access,
                              brand_ids: m.brand_ids ?? [],
                            })
                          }
                        >
                          Edit
                        </button>
                        <button
                          className="btn btn-sm btn-ghost"
                          onClick={() =>
                            void run(() =>
                              post(`/members/${m.id}/${m.status === "active" ? "disable" : "enable"}`),
                            )
                          }
                        >
                          {m.status === "active" ? "Disable" : "Enable"}
                        </button>
                      </>
                    )}
                  </td>
                </tr>
              ),
            )}
          </tbody>
        </table>
      </div>

      {canManage && (data.data?.invitations.length ?? 0) > 0 && (
        <div className="section">
          <h2>Open invitations</h2>
          <table className="table">
            <thead>
              <tr>
                <th>Email</th>
                <th>Role</th>
                <th>Expires</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {data.data!.invitations.map((i) => (
                <tr key={i.id}>
                  <td>{i.email}</td>
                  <td>{i.role_name}</td>
                  <td>
                    <DateTime value={i.expires_at} timeZone={organization.time_zone} />
                  </td>
                  <td className="actions">
                    <button
                      className="btn btn-sm btn-ghost"
                      onClick={() => void run(() => del(`/invitations/${i.id}`))}
                    >
                      Revoke
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
