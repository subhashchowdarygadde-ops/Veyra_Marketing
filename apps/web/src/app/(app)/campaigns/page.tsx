"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { CampaignStatusBadge } from "@/components/campaign-status";
import { DateTime, EmptyState, ErrorAlert, Field, PageHeader } from "@/components/ui";
import {
  ApiError,
  get,
  post,
  type Brand,
  type Campaign,
  type CampaignSummary,
  type EmailTemplateSummary,
} from "@/lib/api";
import { useSession } from "@/lib/session";
import { useAction, useLoad } from "@/lib/use-async";

export default function CampaignsPage() {
  const router = useRouter();
  const { permissions, organization } = useSession();
  const canWrite = permissions.has("campaigns.write");
  const [showArchived, setShowArchived] = useState(false);
  const campaigns = useLoad(
    () => get<CampaignSummary[]>(`/campaigns${showArchived ? "?include_archived=true" : ""}`),
    [showArchived],
  );
  const brands = useLoad(() => get<Brand[]>("/brands"));
  const active = brands.data?.filter((b) => !b.archived_at) ?? [];
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [brandId, setBrandId] = useState("");
  const [templateId, setTemplateId] = useState("");
  const chosenBrand = brandId || active.find((b) => b.is_default)?.id || active[0]?.id || "";
  const templates = useLoad(
    async () =>
      creating && chosenBrand ? get<EmailTemplateSummary[]>(`/email-templates?brand_id=${chosenBrand}`) : [],
    [creating, chosenBrand],
  );
  const create = useAction();
  const errors = create.error instanceof ApiError ? create.error.fieldErrors() : {};
  const brandName = (id: string) => brands.data?.find((b) => b.id === id)?.name ?? "—";

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const c = await create.run(() =>
      post<Campaign>("/campaigns", { name, brand_id: chosenBrand, template_id: templateId || null }),
    );
    if (c) router.push(`/campaigns/${c.id}`);
  }

  return (
    <>
      <PageHeader
        title="Campaigns"
        description="One email to an audience: choose who gets it, write it, check it, and send now or later."
        actions={
          canWrite &&
          !creating && (
            <button className="btn btn-primary" onClick={() => setCreating(true)}>
              New campaign
            </button>
          )
        }
      />
      <ErrorAlert error={campaigns.error ?? brands.error} />
      {creating && (
        <form className="section" onSubmit={(e) => void submit(e)} noValidate aria-label="New campaign">
          <h2>New campaign</h2>
          <ErrorAlert error={create.error} />
          <div className="grid-2">
            <Field label="Name" name="campaign-name" error={errors.name} hint="Only your team sees this.">
              <input
                id="campaign-name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                required
                maxLength={120}
              />
            </Field>
            <Field label="Brand" name="campaign-brand" error={errors.brand_id}>
              <select
                id="campaign-brand"
                value={chosenBrand}
                onChange={(e) => {
                  setBrandId(e.target.value);
                  setTemplateId("");
                }}
              >
                {active.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </select>
            </Field>
          </div>
          <Field
            label="Start from"
            name="campaign-template"
            error={errors.template_id}
            hint="The campaign gets its own copy: later changes to the template do not change it."
          >
            <select id="campaign-template" value={templateId} onChange={(e) => setTemplateId(e.target.value)}>
              <option value="">The brand&apos;s starter email</option>
              {templates.data
                ?.filter((t) => !t.archived_at)
                .map((t) => (
                  <option key={t.id} value={t.id}>
                    Template: {t.name}
                  </option>
                ))}
            </select>
          </Field>
          <div className="row">
            <button className="btn btn-primary" disabled={create.pending || !name.trim() || !chosenBrand}>
              Create campaign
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
          Show archived campaigns
        </label>
        {campaigns.data?.length === 0 ? (
          <EmptyState title="No campaigns yet">
            A campaign sends one email to the lists and segments you choose. Only contacts with email consent
            receive it; suppressed addresses and people at the frequency cap are left out.
          </EmptyState>
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>Name</th>
                <th>Brand</th>
                <th>Status</th>
                <th>Recipients</th>
                <th>Send time</th>
                <th>Updated</th>
              </tr>
            </thead>
            <tbody>
              {campaigns.data?.map((c) => (
                <tr key={c.id}>
                  <td>
                    <Link href={`/campaigns/${c.id}`}>{c.name}</Link>
                  </td>
                  <td>{brandName(c.brand_id)}</td>
                  <td>
                    <CampaignStatusBadge campaign={c} />
                  </td>
                  <td>{c.recipient_count ?? <span className="muted">—</span>}</td>
                  <td>
                    {c.scheduled_at || c.launched_at ? (
                      <DateTime value={c.scheduled_at ?? c.launched_at} timeZone={organization?.time_zone} />
                    ) : (
                      <span className="muted">Not scheduled</span>
                    )}
                  </td>
                  <td>
                    <DateTime value={c.updated_at} timeZone={organization?.time_zone} />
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
