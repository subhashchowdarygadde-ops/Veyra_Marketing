"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";
import { ErrorAlert, Field, Notice } from "@/components/ui";
import { ApiError, get, post, type SenderIdentity, type TestSendResult } from "@/lib/api";
import { useSession } from "@/lib/session";
import { useAction, useLoad } from "@/lib/use-async";

/**
 * Sends a saved template to members of the organization, with sample personalisation. Where it goes
 * depends on the sending mode: the test inbox (capture) or the approved test addresses (allowlist).
 */
export function TestSendPanel({
  templateId,
  brandId,
  onClose,
}: {
  templateId: string;
  brandId: string;
  onClose: () => void;
}) {
  const { me } = useSession();
  const senders = useLoad(() => get<SenderIdentity[]>(`/sender-identities?brand_id=${brandId}`), [brandId]);
  const usable = senders.data?.filter((s) => s.domain_status === "verified") ?? [];
  const [senderId, setSenderId] = useState("");
  const [to, setTo] = useState(me.email);
  const send = useAction();
  const [result, setResult] = useState<TestSendResult | null>(null);
  const fields = send.error instanceof ApiError ? send.error.fieldErrors() : {};
  const chosen = senderId || usable[0]?.id || "";

  async function submit(e: FormEvent) {
    e.preventDefault();
    const r = await send.run(() =>
      post<TestSendResult>(`/email-templates/${templateId}/test-send`, {
        sender_identity_id: chosen,
        to: to
          .split(/[,\s]+/)
          .map((a) => a.trim())
          .filter(Boolean),
      }),
    );
    if (r) setResult(r);
  }

  return (
    <form className="section test-send" onSubmit={submit} aria-label="Send a test email">
      <h2>Send a test</h2>
      <p className="small">
        Test emails go only to members of your organization, with sample values for personal fields, and
        “[Test]” before the subject.
      </p>
      <ErrorAlert error={senders.error ?? send.error} />
      {senders.data && usable.length === 0 ? (
        <p>
          No sender address with a verified domain for this brand yet. Add one in{" "}
          <Link href="/settings/senders">Sender addresses</Link>.
        </p>
      ) : (
        <div className="row" style={{ alignItems: "flex-start", flexWrap: "wrap" }}>
          <Field label="From" name="test-sender">
            <select id="test-sender" value={chosen} onChange={(e) => setSenderId(e.target.value)}>
              {usable.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.from_name} &lt;{s.from_email}&gt;
                </option>
              ))}
            </select>
          </Field>
          <Field
            label="To"
            name="test-to"
            error={fields.to}
            hint="Up to 5 member addresses, separated by commas."
          >
            <input id="test-to" value={to} onChange={(e) => setTo(e.target.value)} required />
          </Field>
        </div>
      )}
      {result && (
        <Notice>
          Test sent to {result.messages.map((m) => m.to_address).join(", ")}.{" "}
          {result.mode === "capture" && (
            <>
              It is in the <Link href="/content/test-inbox">Test inbox</Link>.
            </>
          )}
        </Notice>
      )}
      <div className="row">
        <button className="btn btn-primary" type="submit" disabled={send.pending || !chosen || !to.trim()}>
          {send.pending ? "Sending…" : "Send test"}
        </button>
        <button className="btn btn-ghost" type="button" onClick={onClose}>
          Close
        </button>
      </div>
    </form>
  );
}
