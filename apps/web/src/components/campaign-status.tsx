"use client";

import { Badge } from "@/components/ui";
import type { CampaignSummary } from "@/lib/api";

const LABEL: Record<CampaignSummary["status"], string> = {
  draft: "Draft",
  in_review: "In review",
  scheduled: "Scheduled",
  sending: "Sending",
  paused: "Paused",
  completed: "Sent",
  cancelled: "Cancelled",
  failed: "Failed",
};
const KIND: Partial<Record<CampaignSummary["status"], "accent" | "success" | "danger" | "warning">> = {
  in_review: "warning",
  scheduled: "accent",
  sending: "accent",
  paused: "warning",
  completed: "success",
  failed: "danger",
};

export function CampaignStatusBadge({
  campaign,
}: {
  campaign: Pick<CampaignSummary, "status" | "archived_at" | "approval_status">;
}) {
  if (campaign.archived_at) return <Badge>Archived</Badge>;
  const approved = campaign.status === "in_review" && campaign.approval_status === "approved";
  return (
    <Badge kind={approved ? "success" : KIND[campaign.status]}>
      {approved ? "Approved" : LABEL[campaign.status]}
    </Badge>
  );
}
