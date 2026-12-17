"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useEffect, useState } from "react";
import { SegmentStatusBadge } from "@/components/audience";
import { SegmentEditor } from "@/components/segment-editor";
import { Badge, DateTime, EmptyState, ErrorAlert, PageHeader } from "@/components/ui";
import { api, get, post, type SegmentDetail, type SegmentPerson } from "@/lib/api";
import { useSession } from "@/lib/session";
import { useAction, useLoad } from "@/lib/use-async";

const TRIGGERS = { saved: "Saved", manual: "Requested", scheduled: "Hourly" } as const;
type Member = SegmentPerson & { entered_at: string };

export default function SegmentPage() {
  const { id } = useParams<{ id: string }>();
  const { permissions, organization } = useSession();
  const canWrite = permissions.has("segments.write");
  const canSeeContacts = permissions.has("contacts.read");
  const segment = useLoad(() => get<SegmentDetail>(`/segments/${id}`), [id]);
  const [members, setMembers] = useState<Member[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const action = useAction();
  const s = segment.data;

  async function loadMembers(next?: string) {
    const res = await action.run(() =>
      api<Member[]>(
        "GET",
        `/segments/${id}/members?limit=50${next ? `&cursor=${encodeURIComponent(next)}` : ""}`,
      ),
    );
    if (!res) return;
    setMembers((m) => (next ? [...m, ...res.data] : res.data));
    setCursor((res.meta.next_cursor as string | null) ?? null);
  }

  // Load members when the membership changes; poll while a refresh is waiting for the worker.
  useEffect(() => {
    if (!s) return;
    if (canSeeContacts) void loadMembers();
    if (s.refresh_status !== "pending" && s.refresh_status !== "refreshing") return;
    const t = setTimeout(() => void segment.reload(), 2000);
    return () => clearTimeout(t);
  }, [s?.refresh_status, s?.last_refreshed_at, s?.version]);

  async function act(what: "archive" | "restore" | "refresh") {
    if (await action.run(() => post(`/segments/${id}/${what}`))) await segment.reload();
  }

  if (!s) return <ErrorAlert error={segment.error} />;
  const last = s.refreshes[0];
  return (
    <>
      <PageHeader
        title={s.name}
        description={s.description ?? undefined}
        actions={
          canWrite && (
            <>
              {!s.archived_at && !editing && (
                <>
                  <button className="btn" onClick={() => setEditing(true)}>
                    Edit rules
                  </button>
                  <button className="btn" onClick={() => void act("refresh")} disabled={action.pending}>
                    Refresh now
                  </button>
                  <button
                    className="btn btn-ghost"
                    onClick={() => void act("archive")}
                    disabled={action.pending}
                  >
                    Archive
                  </button>
                </>
              )}
              {s.archived_at && (
                <button className="btn" onClick={() => void act("restore")} disabled={action.pending}>
                  Restore
                </button>
              )}
            </>
          )
        }
      />
      <ErrorAlert error={segment.error ?? action.error} />
      {s.archived_at && <Badge>Archived</Badge>}
      {s.refresh_status === "failed" && s.refresh_error && (
        <div className="alert alert-error" role="alert">
          The last refresh failed: {s.refresh_error}
        </div>
      )}
      <dl className="stats">
        <div>
          <dt>Contacts</dt>
          <dd>{s.member_count.toLocaleString()}</dd>
        </div>
        <div>
          <dt>Status</dt>
          <dd>
            <SegmentStatusBadge status={s.refresh_status} />
          </dd>
        </div>
        <div>
          <dt>Last refreshed</dt>
          <dd className="small">
            <DateTime value={s.last_refreshed_at} timeZone={organization.time_zone} />
          </dd>
        </div>
        <div>
          <dt>Version</dt>
          <dd>{s.version}</dd>
        </div>
        {last && (
          <div>
            <dt>Last change</dt>
            <dd className="small">
              +{last.entered.toLocaleString()} / −{last.exited.toLocaleString()}
            </dd>
          </div>
        )}
      </dl>
      {s.time_based && (
        <p className="small muted">
          These rules depend on dates, so the segment is refreshed every hour (dates in{" "}
          {organization.time_zone}).
        </p>
      )}

      {editing && (
        <SegmentEditor
          segment={s}
          onSaved={() => {
            setEditing(false);
            void segment.reload();
          }}
          onCancel={() => setEditing(false)}
        />
      )}

      <div className="section">
        <div className="row" style={{ justifyContent: "space-between" }}>
          <h2>Members</h2>
          {canSeeContacts && (
            <Link className="btn btn-sm" href={`/audience/contacts?segment_id=${s.id}`}>
              Open in contacts
            </Link>
          )}
        </div>
        {!canSeeContacts ? (
          <p className="muted">You need permission to view contacts to see who is in this segment.</p>
        ) : members.length === 0 ? (
          <EmptyState
            title={s.refresh_status === "ready" ? "No contacts match" : "Waiting for the first refresh"}
          />
        ) : (
          <>
            <table className="table" aria-label="Segment members">
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Email</th>
                  <th>Phone</th>
                  <th>Joined</th>
                </tr>
              </thead>
              <tbody>
                {members.map((m) => (
                  <tr key={m.id}>
                    <td>
                      <Link href={`/audience/contacts/${m.id}`}>
                        {m.name ?? m.email ?? m.phone ?? m.external_id}
                      </Link>
                    </td>
                    <td>{m.email ?? <span className="muted">—</span>}</td>
                    <td>{m.phone ?? <span className="muted">—</span>}</td>
                    <td>
                      <DateTime value={m.entered_at} timeZone={organization.time_zone} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {cursor && (
              <button
                className="btn btn-sm"
                onClick={() => void loadMembers(cursor)}
                disabled={action.pending}
              >
                Show more
              </button>
            )}
          </>
        )}
      </div>

      <div className="section">
        <h2>Refresh history</h2>
        {s.refreshes.length === 0 ? (
          <p className="muted">Not refreshed yet.</p>
        ) : (
          <table className="table" aria-label="Refresh history">
            <thead>
              <tr>
                <th>When</th>
                <th>Why</th>
                <th>Version</th>
                <th>Entered</th>
                <th>Exited</th>
                <th>Contacts</th>
                <th>Result</th>
              </tr>
            </thead>
            <tbody>
              {s.refreshes.map((r, i) => (
                <tr key={i}>
                  <td>
                    <DateTime value={r.created_at} timeZone={organization.time_zone} />
                  </td>
                  <td>{TRIGGERS[r.trigger]}</td>
                  <td>{r.version}</td>
                  <td>{r.entered.toLocaleString()}</td>
                  <td>{r.exited.toLocaleString()}</td>
                  <td>{r.member_count.toLocaleString()}</td>
                  <td>
                    {r.status === "completed" ? (
                      <Badge kind="success">Completed</Badge>
                    ) : (
                      <span title={r.error ?? undefined}>
                        <Badge kind="danger">Failed</Badge>
                      </span>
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
