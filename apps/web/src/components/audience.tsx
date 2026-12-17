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

const JOB_STATUS: Record<string, { label: string; kind?: "accent" | "success" | "danger" | "warning" }> = {
  uploaded: { label: "Not started" },
  queued: { label: "Queued", kind: "accent" },
  running: { label: "Running", kind: "accent" },
  completed: { label: "Completed", kind: "success" },
  failed: { label: "Failed", kind: "danger" },
  cancelled: { label: "Cancelled", kind: "warning" },
  expired: { label: "Expired" },
};

/** Status of an import or export. */
export function ImportStatusBadge({ status }: { status: string }) {
  const s = JOB_STATUS[status] ?? { label: status };
  return <Badge kind={s.kind}>{s.label}</Badge>;
}

/** Contact fields a CSV column can be mapped to (custom fields are added per organization). */
export const IMPORT_TARGETS: { value: string; label: string }[] = [
  { value: "email", label: "Email" },
  { value: "phone", label: "Phone (international format)" },
  { value: "external_id", label: "External id" },
  { value: "first_name", label: "First name" },
  { value: "last_name", label: "Last name" },
  { value: "company_name", label: "Company" },
  { value: "job_title", label: "Job title" },
  { value: "country", label: "Country (ISO code)" },
  { value: "region", label: "Region" },
  { value: "city", label: "City" },
  { value: "locale", label: "Language" },
  { value: "time_zone", label: "Time zone" },
  { value: "audience_type", label: "Audience type (b2b/b2c)" },
  { value: "lifecycle_stage", label: "Lifecycle stage" },
  { value: "tags", label: "Tags (comma separated)" },
];

const SEGMENT_STATUS: Record<string, { label: string; kind?: "accent" | "success" | "danger" | "warning" }> =
  {
    pending: { label: "Refresh queued", kind: "accent" },
    refreshing: { label: "Refreshing", kind: "accent" },
    ready: { label: "Up to date", kind: "success" },
    failed: { label: "Refresh failed", kind: "danger" },
  };

/** Refresh state of a segment's membership. */
export function SegmentStatusBadge({ status }: { status: string }) {
  const s = SEGMENT_STATUS[status] ?? { label: status };
  return <Badge kind={s.kind}>{s.label}</Badge>;
}
