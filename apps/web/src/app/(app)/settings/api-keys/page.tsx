"use client";

import { useState, type FormEvent } from "react";
import { BrandAccessPicker } from "@/components/brand-access";
import { Badge, DateTime, ErrorAlert, Field, Notice, PageHeader } from "@/components/ui";
import { ApiError, del, get, post, type ApiKey, type Brand, type Permission } from "@/lib/api";
import { useSession } from "@/lib/session";
import { useAction, useLoad } from "@/lib/use-async";

export default function ApiKeysPage() {
  const { permissions: mine, organization, allBrands } = useSession();
  const allowed = mine.has("developers.manage");
  const canCreate = allowed && allBrands;
  const data = useLoad(async () => {
    if (!allowed) return null;
    const [keys, catalogue, brands] = await Promise.all([
      get<ApiKey[]>("/api-keys"),
      get<Permission[]>("/permissions"),
      get<Brand[]>("/brands"),
    ]);
    return { keys, catalogue: catalogue.filter((p) => p.available && mine.has(p.code)), brands };
  }, [allowed]);
  const action = useAction();
  const [form, setForm] = useState({
    name: "",
    permissions: [] as string[],
    brand_access: "all" as "all" | "selected",
    brand_ids: [] as string[],
    expires_at: "",
  });
  const [secret, setSecret] = useState<string | null>(null);
  const fields = action.error instanceof ApiError ? action.error.fieldErrors() : {};

  async function create(e: FormEvent) {
    e.preventDefault();
    const body = {
      name: form.name,
      permissions: form.permissions,
      brand_access: form.brand_access,
      brand_ids: form.brand_access === "selected" ? form.brand_ids : undefined,
      expires_at: form.expires_at ? new Date(`${form.expires_at}T23:59:59`).toISOString() : null,
    };
    const created = await action.run(() => post<ApiKey>("/api-keys", body));
    if (created?.secret) {
      setSecret(created.secret);
      setForm({ name: "", permissions: [], brand_access: "all", brand_ids: [], expires_at: "" });
      await data.reload();
    }
  }

  async function revoke(id: string) {
    await action.run(() => del(`/api-keys/${id}`));
    await data.reload();
  }

  if (!allowed)
    return (
      <>
        <PageHeader title="API keys" />
        <Notice kind="info">
          Only members with the “Manage API keys and webhooks” permission can see API keys.
        </Notice>
      </>
    );

  return (
    <>
      <PageHeader
        title="API keys"
        description="Keys let your systems call the VEYRA Marketing API. Send them as Authorization: Bearer <key>."
      />
      <ErrorAlert error={data.error ?? action.error} />
      {secret && (
        <div className="section">
          <Notice kind="warning">Copy this key now. You won't be able to see it again.</Notice>
          <div className="code-block mono" data-testid="api-key-secret">
            {secret}
          </div>
          <div className="row" style={{ marginTop: 12 }}>
            <button className="btn btn-sm" onClick={() => void navigator.clipboard.writeText(secret)}>
              Copy
            </button>
            <button className="btn btn-sm btn-ghost" onClick={() => setSecret(null)}>
              Done
            </button>
          </div>
        </div>
      )}
      {canCreate && data.data && (
        <form className="section" onSubmit={create} noValidate>
          <h2>Create a key</h2>
          <div className="grid-2">
            <Field
              label="Name"
              name="key-name"
              error={fields.name}
              hint="Where the key is used, for example “Shop sync”."
            >
              <input
                id="key-name"
                required
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
              />
            </Field>
            <Field label="Expires (optional)" name="key-expiry" error={fields.expires_at}>
              <input
                id="key-expiry"
                type="date"
                value={form.expires_at}
                onChange={(e) => setForm({ ...form, expires_at: e.target.value })}
              />
            </Field>
          </div>
          <fieldset style={{ border: 0, padding: 0, margin: "0 0 16px" }}>
            <legend style={{ fontWeight: 500, marginBottom: 4 }}>Permissions</legend>
            <div className="checks">
              {data.data.catalogue.map((p) => (
                <label key={p.code} title={p.code}>
                  <input
                    type="checkbox"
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
                  {p.label}
                </label>
              ))}
            </div>
            {fields.permissions && <span className="error small">{fields.permissions}</span>}
          </fieldset>
          <BrandAccessPicker
            brands={data.data.brands}
            value={form}
            onChange={(v) => setForm({ ...form, ...v })}
          />
          <button
            className="btn btn-primary"
            type="submit"
            disabled={action.pending || !form.name || form.permissions.length === 0}
          >
            Create key
          </button>
        </form>
      )}
      <div className="section">
        <table className="table">
          <thead>
            <tr>
              <th>Name</th>
              <th>Key</th>
              <th>Permissions</th>
              <th>Last used</th>
              <th>Status</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {data.data?.keys.length === 0 && (
              <tr>
                <td colSpan={6} className="muted">
                  No API keys yet.
                </td>
              </tr>
            )}
            {data.data?.keys.map((k) => {
              const expired = k.expires_at && new Date(k.expires_at) < new Date();
              return (
                <tr key={k.id}>
                  <td>{k.name}</td>
                  <td className="mono">vmk_{k.prefix}_…</td>
                  <td className="small">{k.permissions.join(", ")}</td>
                  <td>
                    <DateTime value={k.last_used_at} timeZone={organization.time_zone} />
                  </td>
                  <td>
                    {k.revoked_at ? (
                      <Badge kind="danger">Revoked</Badge>
                    ) : expired ? (
                      <Badge kind="warning">Expired</Badge>
                    ) : (
                      <Badge kind="success">Active</Badge>
                    )}
                  </td>
                  <td className="actions">
                    {!k.revoked_at && (
                      <button className="btn btn-sm btn-ghost" onClick={() => void revoke(k.id)}>
                        Revoke
                      </button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </>
  );
}
