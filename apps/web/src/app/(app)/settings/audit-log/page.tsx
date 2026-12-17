"use client";

import { useState } from "react";
import { DateTime, ErrorAlert, Notice, PageHeader } from "@/components/ui";
import { api, type AuditEntry } from "@/lib/api";
import { useSession } from "@/lib/session";
import { useLoad } from "@/lib/use-async";

export default function AuditLogPage() {
  const { permissions, organization } = useSession();
  const allowed = permissions.has("org.audit.read");
  const [action, setAction] = useState("");
  const [cursors, setCursors] = useState<string[]>([]);
  const cursor = cursors[cursors.length - 1];
  const page = useLoad(async () => {
    if (!allowed) return null;
    const q = new URLSearchParams({ limit: "50" });
    if (action) q.set("action", action);
    if (cursor) q.set("cursor", cursor);
    const res = await api<AuditEntry[]>("GET", `/audit-logs?${q}`);
    return { items: res.data, next: (res.meta.next_cursor as string | null) ?? null };
  }, [allowed, action, cursor]);

  if (!allowed)
    return <Notice kind="info">Only members with the “View the audit log” permission can see it.</Notice>;
  return (
    <>
      <PageHeader
        title="Audit log"
        description={`Every change in ${organization.display_name}, newest first. Times in ${organization.time_zone}.`}
      />
      <ErrorAlert error={page.error} />
      <div className="section">
        <div className="row" style={{ marginBottom: 12 }}>
          <label className="row small">
            Action
            <input
              placeholder="e.g. brand.created"
              value={action}
              onChange={(e) => {
                setCursors([]);
                setAction(e.target.value.trim());
              }}
            />
          </label>
        </div>
        <table className="table">
          <thead>
            <tr>
              <th>When</th>
              <th>Who</th>
              <th>Action</th>
              <th>Details</th>
            </tr>
          </thead>
          <tbody>
            {page.data?.items.length === 0 && (
              <tr>
                <td colSpan={4} className="muted">
                  Nothing found.
                </td>
              </tr>
            )}
            {page.data?.items.map((e) => (
              <tr key={e.id}>
                <td className="small">
                  <DateTime value={e.occurred_at} timeZone={organization.time_zone} />
                </td>
                <td className="small">
                  {e.actor_name ??
                    (e.actor_type === "api_key"
                      ? "API key"
                      : e.actor_type === "system"
                        ? "VEYRA Marketing"
                        : "—")}
                </td>
                <td className="mono">{e.action}</td>
                <td className="small muted mono" style={{ maxWidth: 420, overflowWrap: "anywhere" }}>
                  {Object.keys(e.changes).length ? JSON.stringify(e.changes) : ""}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="row" style={{ marginTop: 12 }}>
          <button
            className="btn btn-sm"
            disabled={cursors.length === 0}
            onClick={() => setCursors(cursors.slice(0, -1))}
          >
            Newer
          </button>
          <button
            className="btn btn-sm"
            disabled={!page.data?.next}
            onClick={() => page.data?.next && setCursors([...cursors, page.data.next])}
          >
            Older
          </button>
        </div>
      </div>
    </>
  );
}
