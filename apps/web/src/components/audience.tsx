"use client";

import type { ChannelState } from "@/lib/api";
import { Badge } from "./ui";

/** Marketing state of one channel: what a sender needs to know at a glance. */
export function MarketingBadge({ state }: { state: ChannelState | undefined }) {
  if (!state || !state.reachable) return <span className="muted">—</span>;
  if (state.suppressed) return <Badge kind="danger">Suppressed</Badge>;
  if (state.status === "opted_in") return <Badge kind="success">Subscribed</Badge>;
  if (state.status === "opted_out") return <Badge kind="warning">Unsubscribed</Badge>;
  return <Badge>No consent</Badge>;
}

export const BASIS_LABELS: Record<string, string> = {
  consent: "Consent",
  legitimate_interest: "Legitimate interest",
  contract: "Contract",
  legal_obligation: "Legal obligation",
};

export const CHANNEL_LABELS = { email: "Email", sms: "SMS", whatsapp: "WhatsApp" } as const;
