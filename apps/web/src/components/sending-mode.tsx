"use client";

import Link from "next/link";
import { get, type SendingStatus } from "@/lib/api";
import { useLoad } from "@/lib/use-async";

/** Says where emails go in the current sending mode (ADR-0010), wherever emails can be sent. */
export function SendingModeNotice() {
  const status = useLoad(() => get<SendingStatus>("/sending/status"));
  if (!status.data) return null;
  if (status.data.mode === "capture")
    return (
      <div className="alert alert-info" role="status" data-testid="sending-mode">
        Emails are not delivered yet: they are kept in the <Link href="/content/test-inbox">Test inbox</Link>{" "}
        for 7 days. Live sending is switched on only after approval.
      </div>
    );
  if (status.data.mode === "allowlist")
    return (
      <div className="alert alert-warning" role="status" data-testid="sending-mode">
        Emails are delivered through Amazon SES only to the {status.data.allowlist_size} approved test{" "}
        {status.data.allowlist_size === 1 ? "address" : "addresses or domains"}. Others are refused.
      </div>
    );
  return null;
}
