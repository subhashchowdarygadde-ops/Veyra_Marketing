"use client";

import type { JourneyRunStatus, JourneyStatus } from "@/lib/api";
import { Badge } from "./ui";

const KIND = { draft: undefined, active: "success", paused: "warning", archived: undefined } as const;
const LABEL = { draft: "Draft", active: "Active", paused: "Paused", archived: "Archived" };

export function JourneyStatusBadge({ status, version }: { status: JourneyStatus; version: number | null }) {
  return (
    <Badge kind={KIND[status]}>
      {LABEL[status]}
      {version ? ` · v${version}` : ""}
    </Badge>
  );
}

const RUN = {
  active: ["In progress", "accent"],
  waiting: ["Waiting", "accent"],
  completed: ["Completed", "success"],
  goal_reached: ["Goal reached", "success"],
  exited: ["Exited", undefined],
  cancelled: ["Cancelled", undefined],
  failed: ["Failed", "danger"],
} as const;

export function RunStatusBadge({ status }: { status: JourneyRunStatus }) {
  const [label, kind] = RUN[status];
  return <Badge kind={kind}>{label}</Badge>;
}
