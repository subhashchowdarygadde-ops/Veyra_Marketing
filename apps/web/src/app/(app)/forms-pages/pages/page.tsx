"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { PageStatusBadge } from "@/components/page-status";
import { Badge, DateTime, EmptyState, ErrorAlert, Field, PageHeader } from "@/components/ui";
import { ApiError, get, post, type Brand, type LandingPage, type LandingPageSummary } from "@/lib/api";
import { useSession } from "@/lib/session";
import { useAction, useLoad } from "@/lib/use-async";

export default function LandingPagesPage() {
  const router = useRouter();
  const { permissions, organization } = useSession();
  const canWrite = permissions.has("forms.write");
  const [showArchived, setShowArchived] = useState(false);
  const pages = useLoad(
    () => get<LandingPageSummary[]>(`/landing-pages${showArchived ? "?include_archived=true" : ""}`),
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
    const page = await create.run(() => post<LandingPage>("/landing-pages", { name, brand_id: chosenBrand }));
    if (page) router.push(`/forms-pages/pages/${page.id}`);
  }

  return (
    <>
      <PageHeader
        title="Landing pages"
        description="Pages for a campaign or an offer, built from the same blocks as your emails, with a sign-up form on them. Visitors only ever see what you publish."
        actions={
          canWrite &&
          !creating && (
            <button className="btn btn-primary" onClick={() => setCreating(true)}>
              New landing page
            </button>
          )
        }
      />
      <ErrorAlert error={pages.error ?? brands.error} />
      {creating && (
        <form className="section" onSubmit={(e) => void submit(e)} noValidate>
          <h2>New landing page</h2>
          <ErrorAlert error={create.error} />
          <div className="grid-2">
            <Field
              label="Name"
              name="page-name"
              error={errors.name ?? errors.slug}
              hint="Also the page's address and its first title. You can change both later."
            >
              <input
                id="page-name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                required
                maxLength={120}
              />
            </Field>
            <Field label="Brand" name="page-brand" error={errors.brand_id}>
              <select id="page-brand" value={chosenBrand} onChange={(e) => setBrandId(e.target.value)}>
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
              Create page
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
          Show archived pages
        </label>
        {pages.data?.length === 0 ? (
          <EmptyState title="No landing pages yet">
            A landing page gives a campaign or an offer a page of its own, with one of your forms on it.
            Create one, add your content and a form, then publish it.
          </EmptyState>
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>Name</th>
                <th>Address</th>
                <th>Brand</th>
                <th>Status</th>
                <th>Updated</th>
              </tr>
            </thead>
            <tbody>
              {pages.data?.map((p) => (
                <tr key={p.id}>
                  <td>
                    <Link href={`/forms-pages/pages/${p.id}`}>{p.name}</Link>{" "}
                    {p.issue_count > 0 && p.status !== "archived" && (
                      <Badge kind="warning">
                        {p.issue_count === 1 ? "1 to fix" : `${p.issue_count} to fix`}
                      </Badge>
                    )}
                  </td>
                  <td className="small mono">
                    {p.status === "published" ? (
                      <a href={p.public_url} target="_blank" rel="noreferrer">
                        /{p.slug}
                      </a>
                    ) : (
                      `/${p.slug}`
                    )}
                  </td>
                  <td>{brandName(p.brand_id)}</td>
                  <td>
                    <PageStatusBadge page={p} />
                  </td>
                  <td>
                    <DateTime value={p.updated_at} timeZone={organization.time_zone} />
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
