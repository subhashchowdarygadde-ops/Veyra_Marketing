"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { JourneyStatusBadge } from "@/components/journey-status";
import { DateTime, EmptyState, ErrorAlert, Field, PageHeader } from "@/components/ui";
import {
  ApiError,
  get,
  post,
  type Brand,
  type Journey,
  type JourneyStatus,
  type JourneySummary,
} from "@/lib/api";
import { TRIGGER_TYPES } from "@/lib/journey-model";
import { useSession } from "@/lib/session";
import { useAction, useLoad } from "@/lib/use-async";

export default function JourneysPage() {
  const router = useRouter();
  const { permissions, organization } = useSession();
  const canWrite = permissions.has("journeys.write");
  const [status, setStatus] = useState<JourneyStatus | "">("");
  const journeys = useLoad(
    () => get<JourneySummary[]>(`/journeys${status ? `?status=${status}` : ""}`),
    [status],
  );
  const brands = useLoad(() => get<Brand[]>("/brands"));
  const active = brands.data?.filter((b) => !b.archived_at) ?? [];
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [brandId, setBrandId] = useState("");
  const chosenBrand = brandId || active.find((b) => b.is_default)?.id || active[0]?.id || "";
  const create = useAction();
  const errors = create.error instanceof ApiError ? create.error.fieldErrors() : {};
  const brandName = (id: string) => brands.data?.find((b) => b.id === id)?.name ?? "—";
  const triggerLabel = (t: string | null) =>
    TRIGGER_TYPES.find((x) => x.type === t)?.label ?? "Not published";

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const j = await create.run(() => post<Journey>("/journeys", { name, brand_id: chosenBrand }));
    if (j) router.push(`/journeys/${j.id}`);
  }

  return (
    <>
      <PageHeader
        title="Journeys"
        description="Automated steps for each contact: start on a form, tag, list or segment, then send emails, wait and branch."
        actions={
          canWrite &&
          !creating && (
            <button className="btn btn-primary" onClick={() => setCreating(true)}>
              New journey
            </button>
          )
        }
      />
      <ErrorAlert error={journeys.error ?? brands.error} />
      {creating && (
        <form className="section" onSubmit={(e) => void submit(e)} noValidate aria-label="New journey">
          <h2>New journey</h2>
          <ErrorAlert error={create.error} />
          <div className="grid-2">
            <Field label="Name" name="journey-name" error={errors.name} hint="Only your team sees this.">
              <input
                id="journey-name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                required
                maxLength={120}
              />
            </Field>
            <Field label="Brand" name="journey-brand" error={errors.brand_id}>
              <select id="journey-brand" value={chosenBrand} onChange={(e) => setBrandId(e.target.value)}>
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
              Create journey
            </button>
            <button type="button" className="btn btn-ghost" onClick={() => setCreating(false)}>
              Cancel
            </button>
          </div>
        </form>
      )}
      <div className="section">
        <label className="row small" style={{ marginBottom: 12 }}>
          Show{" "}
          <select
            aria-label="Status"
            value={status}
            onChange={(e) => setStatus(e.target.value as JourneyStatus | "")}
          >
            <option value="">All but archived</option>
            <option value="draft">Drafts</option>
            <option value="active">Active</option>
            <option value="paused">Paused</option>
            <option value="archived">Archived</option>
          </select>
        </label>
        {journeys.data?.length === 0 ? (
          <EmptyState title="No journeys yet">
            A journey takes each contact through steps you choose, for example a welcome series after a form
            sign-up. Emails follow the same consent, suppression and sending limits as campaigns.
          </EmptyState>
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>Name</th>
                <th>Brand</th>
                <th>Status</th>
                <th>Starts when</th>
                <th>In the journey now</th>
                <th>Updated</th>
              </tr>
            </thead>
            <tbody>
              {journeys.data?.map((j) => (
                <tr key={j.id}>
                  <td>
                    <Link href={`/journeys/${j.id}`}>{j.name}</Link>
                  </td>
                  <td>{brandName(j.brand_id)}</td>
                  <td>
                    <JourneyStatusBadge status={j.status} version={j.published_version} />
                  </td>
                  <td>{triggerLabel(j.trigger_type)}</td>
                  <td>{j.active_runs}</td>
                  <td>
                    <DateTime value={j.updated_at} timeZone={organization?.time_zone} />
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
