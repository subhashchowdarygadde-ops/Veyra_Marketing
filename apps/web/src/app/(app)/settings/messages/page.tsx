"use client";

import { useState } from "react";
import { Badge, DateTime, EmptyState, ErrorAlert, PageHeader } from "@/components/ui";
import { get, type MessageDetail, type MessageSummary } from "@/lib/api";
import { useLoad } from "@/lib/use-async";

const STATUS: Record<string, { label: string; kind?: "success" | "danger" | "warning" | "accent" }> = {
  queued: { label: "Queued" },
  accepted: { label: "Accepted", kind: "accent" },
  delivered: { label: "Delivered", kind: "success" },
  deferred: { label: "Delayed", kind: "warning" },
  bounced_soft: { label: "Soft bounce", kind: "warning" },
  bounced_hard: { label: "Hard bounce", kind: "danger" },
  complained: { label: "Complaint", kind: "danger" },
  rejected: { label: "Not sent", kind: "danger" },
  failed: { label: "Failed", kind: "danger" },
};

const REASONS: Record<string, string> = {
  suppressed: "address is suppressed",
  not_on_allowlist: "not an approved test address",
  sending_paused: "sending is paused",
  frequency_cap: "frequency cap reached",
};

function StatusBadge({ status }: { status: string }) {
  const s = STATUS[status] ?? { label: status };
  return <Badge kind={s.kind}>{s.label}</Badge>;
}

/** Every message and what happened to it ("Delivered" only when the provider reported delivery). */
export default function MessagesPage() {
  const messages = useLoad(() => get<MessageSummary[]>("/messages?limit=100"));
  const [openId, setOpenId] = useState<string | null>(null);
  const detail = useLoad(async () => (openId ? get<MessageDetail>(`/messages/${openId}`) : null), [openId]);

  return (
    <>
      <PageHeader
        title="Message log"
        description="Each email and its status, from queued to delivered, bounced or complained about."
      />
      <ErrorAlert error={messages.error ?? detail.error} />
      <div className="section">
        {messages.data?.length === 0 ? (
          <EmptyState title="No messages yet">Test sends and campaign emails appear here.</EmptyState>
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>To</th>
                <th>Subject</th>
                <th>Kind</th>
                <th>Status</th>
                <th>Updated</th>
              </tr>
            </thead>
            <tbody>
              {messages.data?.map((m) => (
                <tr key={m.id}>
                  <td>
                    <button className="link-button" onClick={() => setOpenId(openId === m.id ? null : m.id)}>
                      {m.to_address}
                    </button>
                  </td>
                  <td>{m.subject}</td>
                  <td className="small">{m.category === "test" ? "Test" : m.category}</td>
                  <td>
                    <StatusBadge status={m.status} />
                    {m.status_reason && (
                      <span className="small muted"> {REASONS[m.status_reason] ?? m.status_reason}</span>
                    )}
                  </td>
                  <td className="small">
                    <DateTime value={m.status_at} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      {detail.data && (
        <section className="section" aria-label="Message events">
          <h2>{detail.data.to_address}</h2>
          <ol className="events">
            {detail.data.events.map((e, i) => (
              <li key={i}>
                <StatusBadge status={e.type} /> <DateTime value={e.occurred_at} />
                {Object.keys(e.data).length > 0 && (
                  <span className="small muted">
                    {" "}
                    {Object.entries(e.data)
                      .filter(([, v]) => v)
                      .map(([k, v]) => `${k.replace(/_/g, " ")}: ${v}`)
                      .join(" · ")}
                  </span>
                )}
              </li>
            ))}
          </ol>
        </section>
      )}
    </>
  );
}
