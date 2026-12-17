"use client";

import Link from "next/link";
import { useEffect, useState, type FormEvent } from "react";
import { ImportStatusBadge } from "@/components/audience";
import { DateTime, EmptyState, ErrorAlert, Field, Notice, PageHeader } from "@/components/ui";
import {
  LIFECYCLE_STAGES,
  get,
  post,
  type ContactExport,
  type ContactList,
  type Segment,
  type Tag,
} from "@/lib/api";
import { useSession } from "@/lib/session";
import { useAction, useLoad } from "@/lib/use-async";

export default function ExportsPage() {
  const { permissions } = useSession();
  const canExport = permissions.has("contacts.export");
  const exports = useLoad(() => get<ContactExport[]>("/exports"));
  const lists = useLoad(() => get<ContactList[]>("/lists"));
  const tags = useLoad(() => get<Tag[]>("/tags"));
  const segments = useLoad(() =>
    permissions.has("segments.read") ? get<Segment[]>("/segments") : Promise.resolve([] as Segment[]),
  );
  const action = useAction();
  const [filters, setFilters] = useState({ list_id: "", tag_id: "", lifecycle_stage: "", segment_id: "" });
  const [requested, setRequested] = useState(false);

  const busy = exports.data?.some((e) => e.status === "queued" || e.status === "running");
  const reload = exports.reload;
  useEffect(() => {
    if (!busy) return;
    const t = setInterval(() => void reload(), 2000);
    return () => clearInterval(t);
  }, [busy, reload]);

  async function create(e: FormEvent) {
    e.preventDefault();
    const body = { filters: Object.fromEntries(Object.entries(filters).filter(([, v]) => v)) };
    if (await action.run(() => post("/exports", body))) {
      setRequested(true);
      await exports.reload();
    }
  }

  return (
    <>
      <PageHeader
        title="Exports"
        description="Download contacts as CSV. Files are prepared in the background, only you can download them, and they are deleted after 7 days."
      />
      <ErrorAlert error={exports.error ?? action.error} />
      {requested && <Notice>Your export is being prepared. It appears below when it is ready.</Notice>}
      {canExport && (
        <form className="section" onSubmit={create} aria-label="New export">
          <h2>Export contacts</h2>
          <div className="grid-2">
            <Field label="List" name="exp-list">
              <select
                id="exp-list"
                value={filters.list_id}
                onChange={(e) => setFilters({ ...filters, list_id: e.target.value })}
              >
                <option value="">All contacts</option>
                {lists.data?.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.name}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Segment" name="exp-segment">
              <select
                id="exp-segment"
                value={filters.segment_id}
                onChange={(e) => setFilters({ ...filters, segment_id: e.target.value })}
              >
                <option value="">Any segment</option>
                {segments.data?.map((sg) => (
                  <option key={sg.id} value={sg.id}>
                    {sg.name}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Tag" name="exp-tag">
              <select
                id="exp-tag"
                value={filters.tag_id}
                onChange={(e) => setFilters({ ...filters, tag_id: e.target.value })}
              >
                <option value="">Any tag</option>
                {tags.data?.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Lifecycle stage" name="exp-stage">
              <select
                id="exp-stage"
                value={filters.lifecycle_stage}
                onChange={(e) => setFilters({ ...filters, lifecycle_stage: e.target.value })}
              >
                <option value="">Any stage</option>
                {LIFECYCLE_STAGES.map((s) => (
                  <option key={s.value} value={s.value}>
                    {s.label}
                  </option>
                ))}
              </select>
            </Field>
          </div>
          <p className="small muted">
            The file has every standard field, your custom fields, tags, lists and marketing status per
            channel.
          </p>
          <button className="btn btn-primary" type="submit" disabled={action.pending}>
            Prepare export
          </button>
        </form>
      )}
      <div className="section">
        {exports.data?.length === 0 ? (
          <EmptyState title="No exports yet">Exports you prepare appear here.</EmptyState>
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>Requested</th>
                <th>What</th>
                <th>Status</th>
                <th>Rows</th>
                <th>Available until</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {exports.data?.map((x) => (
                <tr key={x.id}>
                  <td>
                    <DateTime value={x.created_at} />
                  </td>
                  <td>
                    {x.kind === "contacts" ? (
                      "Contacts"
                    ) : (
                      <>
                        Data access request
                        {x.contact_id && (
                          <>
                            {" "}
                            · <Link href={`/audience/contacts/${x.contact_id}`}>contact</Link>
                          </>
                        )}
                      </>
                    )}
                  </td>
                  <td>
                    <ImportStatusBadge status={x.status} />
                    {x.error && <div className="small error">{x.error}</div>}
                  </td>
                  <td>{x.row_count?.toLocaleString() ?? "—"}</td>
                  <td>
                    <DateTime value={x.expires_at} />
                  </td>
                  <td className="actions">
                    {x.download_available && (
                      <a className="btn btn-sm" href={`/api/v1/exports/${x.id}/download`}>
                        Download
                      </a>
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
