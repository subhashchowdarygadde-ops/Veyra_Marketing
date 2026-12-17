"use client";

import Link from "next/link";
import { useState } from "react";
import { SegmentStatusBadge } from "@/components/audience";
import { Badge, DateTime, EmptyState, ErrorAlert, PageHeader } from "@/components/ui";
import { get, type Brand, type Segment } from "@/lib/api";
import { useSession } from "@/lib/session";
import { useLoad } from "@/lib/use-async";

export default function SegmentsPage() {
  const { permissions, organization } = useSession();
  const canWrite = permissions.has("segments.write");
  const [showArchived, setShowArchived] = useState(false);
  const segments = useLoad(
    () => get<Segment[]>(`/segments${showArchived ? "?include_archived=true" : ""}`),
    [showArchived],
  );
  const brands = useLoad(() => get<Brand[]>("/brands"));
  const brandName = (id: string | null) =>
    id ? (brands.data?.find((b) => b.id === id)?.name ?? "—") : "All brands";

  return (
    <>
      <PageHeader
        title="Segments"
        description="Contacts that match rules, kept up to date. Segments refresh when saved, on request, and every hour when their rules depend on dates."
        actions={
          canWrite && (
            <Link className="btn btn-primary" href="/audience/segments/new">
              New segment
            </Link>
          )
        }
      />
      <ErrorAlert error={segments.error} />
      <div className="section">
        <label className="row small" style={{ marginBottom: 12 }}>
          <input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} />{" "}
          Show archived segments
        </label>
        {segments.data?.length === 0 ? (
          <EmptyState title="No segments yet">
            A segment finds contacts by their details, tags, lists and consent, for example subscribed
            customers in Germany.
          </EmptyState>
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>Name</th>
                <th>Brand</th>
                <th>Contacts</th>
                <th>Status</th>
                <th>Last refreshed</th>
              </tr>
            </thead>
            <tbody>
              {segments.data?.map((s) => (
                <tr key={s.id}>
                  <td>
                    <Link href={`/audience/segments/${s.id}`}>{s.name}</Link>{" "}
                    {s.archived_at && <Badge>Archived</Badge>}
                    {s.description && <div className="small muted">{s.description}</div>}
                  </td>
                  <td>{brandName(s.brand_id)}</td>
                  <td>{s.member_count.toLocaleString()}</td>
                  <td>
                    <SegmentStatusBadge status={s.refresh_status} />
                  </td>
                  <td>
                    <DateTime value={s.last_refreshed_at} timeZone={organization.time_zone} />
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
