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
  type Form,
  type Journey,
  type JourneyPlaybook,
  type JourneyStatus,
  type JourneySummary,
  type Segment,
  type SenderIdentity,
  type Tag,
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
  const [start, setStart] = useState("");
  const [refs, setRefs] = useState<{ sender?: string; form?: string; tag?: string; segment?: string }>({});
  const options = useLoad(async () => {
    if (!creating) return null;
    const [playbooks, senders, forms, tags, segments] = await Promise.all([
      get<JourneyPlaybook[]>("/journey-playbooks"),
      get<SenderIdentity[]>("/sender-identities"),
      get<Form[]>("/forms"),
      get<Tag[]>("/tags"),
      get<Segment[]>("/segments"),
    ]);
    return { playbooks, senders, forms, tags, segments };
  }, [creating]);
  const book = options.data?.playbooks.find((p) => p.key === start) ?? null;
  const ours = (b: string | null) => b === null || b === chosenBrand;
  const pick = {
    sender: (options.data?.senders ?? [])
      .filter((x) => !x.archived_at && ours(x.brand_id) && x.domain_status === "verified")
      .map((x) => ({ id: x.id, name: `${x.from_name} <${x.from_email}>` })),
    form: (options.data?.forms ?? [])
      .filter((f) => f.status !== "archived" && f.brand_id === chosenBrand)
      .map((f) => ({ id: f.id, name: f.name })),
    tag: (options.data?.tags ?? []).map((t) => ({ id: t.id, name: t.name })),
    segment: (options.data?.segments ?? [])
      .filter((x) => !x.archived_at && ours(x.brand_id))
      .map((x) => ({ id: x.id, name: x.name })),
  };
  const chosen = (k: keyof typeof pick) => refs[k] || pick[k][0]?.id || "";
  const needs: (keyof typeof pick)[] = book ? ["sender", ...book.needs] : [];
  const lacking = needs.filter((k) => !chosen(k));
  const create = useAction();
  const errors = create.error instanceof ApiError ? create.error.fieldErrors() : {};
  const brandName = (id: string) => brands.data?.find((b) => b.id === id)?.name ?? "—";
  const triggerLabel = (t: string | null) =>
    TRIGGER_TYPES.find((x) => x.type === t)?.label ?? "Not published";

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const playbook = book
      ? {
          key: book.key,
          sender_identity_id: chosen("sender"),
          ...(book.needs.includes("form") && { form_id: chosen("form") }),
          ...(book.needs.includes("tag") && { tag_id: chosen("tag") }),
          ...(book.needs.includes("segment") && { segment_id: chosen("segment") }),
        }
      : undefined;
    const j = await create.run(() => post<Journey>("/journeys", { name, brand_id: chosenBrand, playbook }));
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
          <ErrorAlert error={options.error} />
          <Field label="Start from" name="journey-start">
            <select id="journey-start" value={start} onChange={(e) => setStart(e.target.value)}>
              <option value="">A blank journey</option>
              {options.data?.playbooks.map((p) => (
                <option key={p.key} value={p.key}>
                  Playbook: {p.name}
                </option>
              ))}
            </select>
          </Field>
          {book && (
            <div className="stack" data-testid="playbook-details">
              <p className="small">{book.description}</p>
              <p className="small muted">
                Creates {book.emails.length} email templates in this brand with starter text to rewrite (
                {book.emails.join(", ")}) and a draft you can change, test and publish. Nothing is sent until
                you publish.
              </p>
              <div className="grid-2">
                {needs.map((k) => (
                  <Field
                    key={k}
                    label={{ sender: "Send from", form: "Form", tag: "Tag to add", segment: "Segment" }[k]}
                    name={`journey-${k}`}
                  >
                    <select
                      id={`journey-${k}`}
                      value={chosen(k)}
                      onChange={(e) => setRefs({ ...refs, [k]: e.target.value })}
                    >
                      {pick[k].length === 0 && <option value="">None yet</option>}
                      {pick[k].map((x) => (
                        <option key={x.id} value={x.id}>
                          {x.name}
                        </option>
                      ))}
                    </select>
                  </Field>
                ))}
              </div>
              {lacking.length > 0 && (
                <p className="small" role="status">
                  This playbook needs{" "}
                  {lacking
                    .map(
                      (k) =>
                        ({
                          sender: "a sender address on a verified domain",
                          form: "a published form of this brand",
                          tag: "a tag",
                          segment: "a segment",
                        })[k],
                    )
                    .join(", ")}{" "}
                  first.
                </p>
              )}
            </div>
          )}
          <div className="row">
            <button
              className="btn btn-primary"
              disabled={create.pending || !name.trim() || !chosenBrand || lacking.length > 0}
            >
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
