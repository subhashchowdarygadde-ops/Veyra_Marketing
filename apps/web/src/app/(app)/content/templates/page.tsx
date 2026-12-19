"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Badge, DateTime, EmptyState, ErrorAlert, Field, PageHeader } from "@/components/ui";
import { ApiError, get, post, type Brand, type EmailTemplate, type EmailTemplateSummary } from "@/lib/api";
import { useSession } from "@/lib/session";
import { useAction, useLoad } from "@/lib/use-async";

export default function TemplatesPage() {
  const router = useRouter();
  const { permissions, organization } = useSession();
  const canWrite = permissions.has("content.write");
  const [showArchived, setShowArchived] = useState(false);
  const templates = useLoad(
    () => get<EmailTemplateSummary[]>(`/email-templates${showArchived ? "?include_archived=true" : ""}`),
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
    const t = await create.run(() =>
      post<EmailTemplate>("/email-templates", { name, brand_id: chosenBrand }),
    );
    if (t) router.push(`/content/templates/${t.id}`);
  }

  return (
    <>
      <PageHeader
        title="Email templates"
        description="Design emails with blocks in your brand's colours and logo. New campaigns can start from a copy of a template."
        actions={
          canWrite &&
          !creating && (
            <button className="btn btn-primary" onClick={() => setCreating(true)}>
              New template
            </button>
          )
        }
      />
      <ErrorAlert error={templates.error ?? brands.error} />
      {creating && (
        <form className="section" onSubmit={(e) => void submit(e)} noValidate>
          <h2>New template</h2>
          <ErrorAlert error={create.error} />
          <div className="grid-2">
            <Field label="Name" name="template-name" error={errors.name} hint="Only your team sees this.">
              <input
                id="template-name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                required
                maxLength={120}
              />
            </Field>
            <Field
              label="Brand"
              name="template-brand"
              error={errors.brand_id}
              hint="Sets the logo, colours and footer."
            >
              <select id="template-brand" value={chosenBrand} onChange={(e) => setBrandId(e.target.value)}>
                {active.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </select>
            </Field>
          </div>
          <div className="row">
            <button className="btn btn-primary" disabled={create.pending || !name.trim() || !chosenBrand}>
              Create template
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
          Show archived templates
        </label>
        {templates.data?.length === 0 ? (
          <EmptyState title="No templates yet">
            A template starts with your brand&apos;s logo, a heading, text, a button and the footer with the
            unsubscribe link. Change anything with drag and drop.
          </EmptyState>
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>Name</th>
                <th>Brand</th>
                <th>Subject</th>
                <th>Status</th>
                <th>Updated</th>
              </tr>
            </thead>
            <tbody>
              {templates.data?.map((t) => (
                <tr key={t.id}>
                  <td>
                    <Link href={`/content/templates/${t.id}`}>{t.name}</Link>
                  </td>
                  <td>{brandName(t.brand_id)}</td>
                  <td>{t.subject || <span className="muted">No subject</span>}</td>
                  <td>
                    {t.archived_at ? (
                      <Badge>Archived</Badge>
                    ) : t.issue_count > 0 ? (
                      <Badge kind="warning">
                        {t.issue_count === 1 ? "1 to fix" : `${t.issue_count} to fix`}
                      </Badge>
                    ) : (
                      <Badge kind="success">Ready</Badge>
                    )}
                  </td>
                  <td>
                    <DateTime value={t.updated_at} timeZone={organization?.time_zone} />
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
