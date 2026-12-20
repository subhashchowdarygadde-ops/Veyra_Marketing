"use client";

import { useEffect, useState } from "react";
import { DateTime, ErrorAlert } from "@/components/ui";
import { api, type TimelineEntry } from "@/lib/api";
import { useSession } from "@/lib/session";

/** Readable text for the activity VEYRA Marketing records itself; customer events show their name. */
const LABELS: Record<string, string> = {
  "contact.created": "Contact created",
  "web.page_viewed": "Visited a page",
  "contact.updated": "Profile updated",
  "contact.lifecycle_stage_changed": "Lifecycle stage changed",
  "contact.merged": "Duplicates merged into this contact",
  "contact.merge_undone": "Merge undone",
  "list.member_added": "Added to a list",
  "list.member_removed": "Removed from a list",
  "contact.consent_changed": "Consent changed",
  "contact.unsubscribed": "Unsubscribed",
  "contact.suppressed": "Address suppressed",
  "segment.entered": "Entered a segment",
  "segment.exited": "Left a segment",
  "form.submitted": "Submitted a form",
};

const FILTERS = [
  { value: "", label: "All activity" },
  { value: "tracked", label: "Tracked events" },
  { value: "contact.consent_changed,contact.unsubscribed,contact.suppressed", label: "Consent" },
  {
    value: "list.member_added,list.member_removed,segment.entered,segment.exited",
    label: "Lists and segments",
  },
  { value: "form.submitted", label: "Forms" },
];

function detail(e: TimelineEntry): string {
  const p = e.properties;
  if (e.type === "web.page_viewed")
    return [p.title, p.path, p.referrer ? `from ${String(p.referrer)}` : null].filter(Boolean).join(" · ");
  if (e.type === "contact.lifecycle_stage_changed") return `${String(p.from)} → ${String(p.to)}`;
  if (e.type === "contact.updated" && Array.isArray(p.changed_fields)) return p.changed_fields.join(", ");
  if (e.type === "contact.consent_changed")
    return [p.channel, p.topic_id ? "topic" : null, String(p.status ?? "").replace("_", " ")]
      .filter(Boolean)
      .join(" · ");
  const shown = Object.entries(p).filter(([k]) => k !== "actor_type" && !k.endsWith("_id"));
  return shown
    .slice(0, 4)
    .map(([k, v]) => `${k}: ${typeof v === "object" ? JSON.stringify(v) : String(v)}`)
    .join(" · ");
}

/** The contact's activity from every module and the tracking API, newest first. */
export function ContactTimeline({ contactId }: { contactId: string }) {
  const { organization } = useSession();
  const [filter, setFilter] = useState("");
  const [items, setItems] = useState<TimelineEntry[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);

  async function load(after: string | null) {
    try {
      const types =
        filter === "tracked" ? "&source=api" : filter ? `&types=${encodeURIComponent(filter)}` : "";
      const res = await api<TimelineEntry[]>(
        "GET",
        `/contacts/${contactId}/timeline?limit=25${types}${after ? `&cursor=${encodeURIComponent(after)}` : ""}`,
      );
      setItems((prev) => (after ? [...prev, ...res.data] : res.data));
      setCursor((res.meta.next_cursor as string | null) ?? null);
      setError(null);
    } catch (e) {
      setError(e);
    }
  }

  useEffect(() => {
    void load(null);
  }, [contactId, filter]);

  return (
    <section className="section" aria-label="Activity">
      <div className="row" style={{ justifyContent: "space-between" }}>
        <h2>Activity</h2>
        <select aria-label="Show activity" value={filter} onChange={(e) => setFilter(e.target.value)}>
          {FILTERS.map((f) => (
            <option key={f.value} value={f.value}>
              {f.label}
            </option>
          ))}
        </select>
      </div>
      <ErrorAlert error={error} />
      {items.length === 0 ? (
        <p className="small muted">
          No activity yet. Changes appear here within a minute; events sent with the tracking API appear at
          once.
        </p>
      ) : (
        <ol className="timeline">
          {items.map((e) => (
            <li key={e.id}>
              <div>
                <strong>{LABELS[e.type] ?? e.type}</strong>
                {e.source === "api" && <span className="small muted"> · tracked</span>}
                {e.source === "browser" && <span className="small muted"> · website</span>}
              </div>
              {detail(e) && <div className="small muted">{detail(e)}</div>}
              <div className="small muted">
                <DateTime value={e.occurred_at} timeZone={organization.time_zone} />
              </div>
            </li>
          ))}
        </ol>
      )}
      {cursor && (
        <button className="btn btn-sm" onClick={() => void load(cursor)}>
          Show older activity
        </button>
      )}
    </section>
  );
}
