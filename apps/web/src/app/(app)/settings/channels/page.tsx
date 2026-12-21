"use client";

import { Badge, ErrorAlert, Notice, PageHeader } from "@/components/ui";
import { get, type ChannelsOverview } from "@/lib/api";
import { useLoad } from "@/lib/use-async";

const LABEL: Record<string, { text: string; kind?: "success" | "warning" | "accent" }> = {
  available: { text: "Available (test inbox)", kind: "accent" },
  connected: { text: "Connected", kind: "success" },
  disconnected: { text: "Disconnected", kind: "warning" },
  not_configured: { text: "Not configured" },
};

/**
 * Every channel's status in one place (launch readiness): email, the social networks, SMS and
 * WhatsApp. Statuses come from the server; nothing here is shown as connected unless it is.
 */
export default function ChannelsPage() {
  const ch = useLoad(() => get<ChannelsOverview>("/channels"));
  const row = (name: string, status: string, message: string) => (
    <tr key={name}>
      <td>{name}</td>
      <td>
        <Badge kind={LABEL[status]?.kind}>{LABEL[status]?.text ?? status}</Badge>
      </td>
      <td className="small">{message}</td>
    </tr>
  );
  return (
    <>
      <PageHeader
        title="Channels"
        description="Which channels can send or publish for your organization. Email and journeys work without any other channel."
      />
      <ErrorAlert error={ch.error} />
      {ch.data && (
        <>
          <table className="table" aria-label="Channels">
            <thead>
              <tr>
                <th>Channel</th>
                <th>Status</th>
                <th>What it means</th>
              </tr>
            </thead>
            <tbody>
              {row("Email", ch.data.email.status, ch.data.email.message)}
              {ch.data.social.map((s) => row(s.label, s.status, s.message))}
              {row("SMS", ch.data.sms.status, ch.data.sms.message)}
              {row("WhatsApp", ch.data.whatsapp.status, ch.data.whatsapp.message)}
            </tbody>
          </table>
          <Notice kind="info">
            Social networks, SMS and WhatsApp need a provider connection, which VEYRA switches on once each
            provider is approved. SMS and WhatsApp will be paid add-ons. Until then you can write, review and
            plan posts and messages, and test messages go to your test inbox.
          </Notice>
        </>
      )}
    </>
  );
}
