"use client";

import { useState } from "react";
import { SendingModeNotice } from "@/components/sending-mode";
import { DateTime, EmptyState, ErrorAlert, Notice, PageHeader } from "@/components/ui";
import { get, post, type CapturedEmail, type CapturedEmailSummary, type CapturedText } from "@/lib/api";
import { useSession } from "@/lib/session";
import { useAction, useLoad } from "@/lib/use-async";

/** What a mailbox provider could report, to try bounces and complaints without real email. */
const SIMULATE = [
  { type: "delivered", label: "Delivered" },
  { type: "bounced_soft", label: "Soft bounce" },
  { type: "bounced_hard", label: "Hard bounce" },
  { type: "complained", label: "Complaint" },
] as const;

/**
 * The capture provider's inbox: every email the organization "sent" while sending is in capture
 * mode, kept for 7 days, shown exactly as it would have been delivered.
 */
export default function TestInboxPage() {
  const list = useLoad(() => get<CapturedEmailSummary[]>("/captured-emails?limit=100"));
  const texts = useLoad(() => get<CapturedText[]>("/captured-texts?limit=100"));
  const [openId, setOpenId] = useState<string | null>(null);
  const email = useLoad(
    async () => (openId ? get<CapturedEmail>(`/captured-emails/${openId}`) : null),
    [openId],
  );
  const [view, setView] = useState<"html" | "text">("html");
  const { permissions } = useSession();
  const simulate = useAction();
  const [simulated, setSimulated] = useState<string | null>(null);

  async function report(type: string, label: string) {
    if (!openId) return;
    setSimulated(null);
    const r = await simulate.run(() =>
      post<{ result: string }>(`/captured-emails/${openId}/simulate`, { type }),
    );
    if (r)
      setSimulated(
        r.result.includes("sending paused")
          ? `${label} recorded. The address is suppressed, and marketing sending is now paused.`
          : r.result.includes("suppressed")
            ? `${label} recorded. The address is now suppressed.`
            : `${label} recorded.`,
      );
  }

  return (
    <>
      <PageHeader
        title="Test inbox"
        description="Emails kept instead of delivered while sending is in capture mode, for 7 days."
      />
      <SendingModeNotice />
      <ErrorAlert error={list.error ?? email.error ?? simulate.error} />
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
                    onClick={() => {
                      setOpenId(m.id);
                      setSimulated(null);
                    }}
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
              {permissions.has("channels.manage") && (
                <div className="row small" style={{ marginBottom: 8, flexWrap: "wrap" }}>
                  <span className="muted">Simulate what the provider reports:</span>
                  {SIMULATE.map((s) => (
                    <button
                      key={s.type}
                      className="btn btn-sm"
                      disabled={simulate.pending}
                      onClick={() => void report(s.type, s.label)}
                    >
                      {s.label}
                    </button>
                  ))}
                </div>
              )}
              {simulated && <Notice>{simulated}</Notice>}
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
      <section className="section" aria-label="Test texts">
        <h2>SMS and WhatsApp tests</h2>
        <p className="small muted">
          No SMS or WhatsApp provider is connected, so test texts are kept here and never reach a phone.
        </p>
        <ErrorAlert error={texts.error} />
        {texts.data?.length === 0 ? (
          <p className="small">Send a test from an SMS or WhatsApp template to see it here.</p>
        ) : (
          <ul className="inbox-list" aria-label="Captured texts">
            {texts.data?.map((t) => (
              <li key={t.id} className="inbox-item">
                <span className="small">
                  {t.channel === "sms" ? "SMS" : "WhatsApp"} to {t.to_phone}
                  {t.parts ? ` · ${t.parts} ${t.parts === 1 ? "part" : "parts"}` : ""} ·{" "}
                  <DateTime value={t.captured_at} />
                </span>
                <span className="text-bubble">{t.body}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}
