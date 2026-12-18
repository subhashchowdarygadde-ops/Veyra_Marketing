"use client";

import { useState } from "react";
import { SendingModeNotice } from "@/components/sending-mode";
import { DateTime, EmptyState, ErrorAlert, PageHeader } from "@/components/ui";
import { get, type CapturedEmail, type CapturedEmailSummary } from "@/lib/api";
import { useLoad } from "@/lib/use-async";

/**
 * The capture provider's inbox: every email the organization "sent" while sending is in capture
 * mode, kept for 7 days, shown exactly as it would have been delivered.
 */
export default function TestInboxPage() {
  const list = useLoad(() => get<CapturedEmailSummary[]>("/captured-emails?limit=100"));
  const [openId, setOpenId] = useState<string | null>(null);
  const email = useLoad(
    async () => (openId ? get<CapturedEmail>(`/captured-emails/${openId}`) : null),
    [openId],
  );
  const [view, setView] = useState<"html" | "text">("html");

  return (
    <>
      <PageHeader
        title="Test inbox"
        description="Emails kept instead of delivered while sending is in capture mode, for 7 days."
      />
      <SendingModeNotice />
      <ErrorAlert error={list.error ?? email.error} />
      <div className="inbox-grid">
        <div className="section">
          {list.data?.length === 0 ? (
            <EmptyState title="Nothing here yet">
              Send a test from an email template: it arrives here instead of a real mailbox.
            </EmptyState>
          ) : (
            <ul className="inbox-list" aria-label="Captured emails">
              {list.data?.map((m) => (
                <li key={m.id}>
                  <button
                    className={`inbox-item${openId === m.id ? " active" : ""}`}
                    onClick={() => setOpenId(m.id)}
                  >
                    <strong>{m.subject}</strong>
                    <span className="small">To {m.to_address}</span>
                    <span className="small muted">
                      <DateTime value={m.captured_at} />
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
        <div className="section">
          {email.data ? (
            <>
              <dl className="email-headers small">
                <dt>From</dt>
                <dd>{email.data.from_header}</dd>
                <dt>To</dt>
                <dd>{email.data.to_address}</dd>
                {email.data.reply_to && (
                  <>
                    <dt>Reply-to</dt>
                    <dd>{email.data.reply_to}</dd>
                  </>
                )}
                <dt>Subject</dt>
                <dd data-testid="captured-subject">{email.data.subject}</dd>
              </dl>
              <div className="row" role="tablist" style={{ marginBottom: 8 }}>
                <button
                  className={`btn btn-sm${view === "html" ? " btn-primary" : ""}`}
                  role="tab"
                  aria-selected={view === "html"}
                  onClick={() => setView("html")}
                >
                  Email
                </button>
                <button
                  className={`btn btn-sm${view === "text" ? " btn-primary" : ""}`}
                  role="tab"
                  aria-selected={view === "text"}
                  onClick={() => setView("text")}
                >
                  Plain text
                </button>
              </div>
              {view === "html" ? (
                // No scripts, no same-origin access: the email is shown as a mail client would.
                <iframe
                  title="Captured email"
                  className="preview-frame"
                  sandbox=""
                  srcDoc={email.data.html}
                  style={{ width: "100%", height: 640 }}
                />
              ) : (
                <pre className="preview-text">{email.data.text}</pre>
              )}
            </>
          ) : (
            <p className="muted">Choose an email to see it.</p>
          )}
        </div>
      </div>
    </>
  );
}
