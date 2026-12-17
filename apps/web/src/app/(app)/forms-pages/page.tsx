"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { FormStatusBadge } from "@/components/form-builder";
import { Badge, DateTime, EmptyState, ErrorAlert, Field, PageHeader } from "@/components/ui";
import { ApiError, get, post, type Brand, type Form } from "@/lib/api";
import { useSession } from "@/lib/session";
import { useAction, useLoad } from "@/lib/use-async";

export default function FormsPage() {
  const router = useRouter();
  const { permissions, organization } = useSession();
  const canWrite = permissions.has("forms.write");
  const [showArchived, setShowArchived] = useState(false);
  const forms = useLoad(
    () => get<Form[]>(`/forms${showArchived ? "?include_archived=true" : ""}`),
    [showArchived],
  );
  const brands = useLoad(() => get<Brand[]>("/brands"));
  const active = brands.data?.filter((b) => !b.archived_at) ?? [];
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [brandId, setBrandId] = useState("");
  const create = useAction();
  const chosenBrand = brandId || active.find((b) => b.is_default)?.id || active[0]?.id || "";
  const brandName = (id: string) => brands.data?.find((b) => b.id === id)?.name ?? "—";
  const errors = create.error instanceof ApiError ? create.error.fieldErrors() : {};

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const form = await create.run(() => post<Form>("/forms", { name, brand_id: chosenBrand }));
    if (form) router.push(`/forms-pages/${form.id}`);
  }

  return (
    <>
      <PageHeader
        title="Forms"
        description="Sign-up forms for your website. Each form adds people to your audience with their consent, on a hosted page or embedded in your site."
        actions={
          canWrite &&
          !creating && (
            <button className="btn btn-primary" onClick={() => setCreating(true)}>
              New form
            </button>
          )
        }
      />
      <ErrorAlert error={forms.error ?? brands.error} />
      {creating && (
        <form className="section" onSubmit={(e) => void submit(e)} noValidate>
          <h2>New form</h2>
          <ErrorAlert error={create.error} />
          <div className="grid-2">
            <Field label="Name" name="form-name" error={errors.name} hint="Only your team sees this.">
              <input
                id="form-name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                required
                maxLength={120}
              />
            </Field>
            <Field label="Brand" name="form-brand" error={errors.brand_id}>
              <select id="form-brand" value={chosenBrand} onChange={(e) => setBrandId(e.target.value)}>
                {active.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </select>
            </Field>
          </div>
          <div className="row">
            <button className="btn btn-primary" disabled={create.pending || !name.trim()}>
              Create form
            </button>
            <button type="button" className="btn btn-ghost" onClick={() => setCreating(false)}>
              Cancel
            </button>
          </div>
        </form>
      )}
      <div className="section">
        <label className="row small" style={{ marginBottom: 12 }}>
          <input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} />{" "}
          Show archived forms
        </label>
        {forms.data?.length === 0 ? (
          <EmptyState title="No forms yet">
            A form collects sign-ups: their details go to the contact, ticked consent boxes go to the consent
            ledger, and the form can add people to lists and tags.
          </EmptyState>
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>Name</th>
                <th>Brand</th>
                <th>Status</th>
                <th>Views</th>
                <th>Submissions</th>
                <th>Updated</th>
              </tr>
            </thead>
            <tbody>
              {forms.data?.map((f) => (
                <tr key={f.id}>
                  <td>
                    <Link href={`/forms-pages/${f.id}`}>{f.name}</Link>{" "}
                    {f.status === "published" && f.has_changes && (
                      <Badge kind="warning">Unpublished changes</Badge>
                    )}
                  </td>
                  <td>{brandName(f.brand_id)}</td>
                  <td>
                    <FormStatusBadge status={f.status} />
                  </td>
                  <td>{f.view_count.toLocaleString()}</td>
                  <td>{f.submission_count.toLocaleString()}</td>
                  <td>
                    <DateTime value={f.updated_at} timeZone={organization.time_zone} />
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
