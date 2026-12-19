import type { CampaignAudience, CampaignStatus, CampaignUtm } from "../../../shared/db-schema.js";

/**
 * Campaign rules (CMP-01): which actions each status allows. Every status change goes through
 * `assertTransition`, so the state machine lives in one place.
 *
 *   draft ──submit──▶ in_review ──reject/withdraw──▶ draft
 *   draft / in_review (approved) ──launch──▶ scheduled ──(time)──▶ sending ──▶ completed
 *                                     └── or sending at once      ▲   │
 *   scheduled ──unschedule──▶ draft                     resume ──┘   ▼ pause
 *   scheduled / sending / paused ──cancel──▶ cancelled           paused
 *   sending ──(error)──▶ failed
 */
export type CampaignAction =
  | "edit"
  | "submit"
  | "approve"
  | "reject"
  | "withdraw"
  | "launch"
  | "unschedule"
  | "cancel"
  | "pause"
  | "resume"
  | "archive";

const ALLOWED: Record<CampaignAction, readonly CampaignStatus[]> = {
  edit: ["draft", "in_review"],
  submit: ["draft"],
  approve: ["in_review"],
  reject: ["in_review"],
  withdraw: ["in_review"],
  launch: ["draft", "in_review"],
  unschedule: ["scheduled"],
  cancel: ["scheduled", "sending", "paused"],
  pause: ["sending"],
  resume: ["paused"],
  archive: ["draft", "completed", "cancelled", "failed"],
};

const LABELS: Record<CampaignStatus, string> = {
  draft: "a draft",
  in_review: "in review",
  scheduled: "scheduled",
  sending: "sending",
  paused: "paused",
  completed: "completed",
  cancelled: "cancelled",
  failed: "failed",
};

const VERBS: Record<CampaignAction, string> = {
  edit: "edited",
  submit: "submitted for review",
  approve: "approved",
  reject: "rejected",
  withdraw: "withdrawn from review",
  launch: "launched",
  unschedule: "unscheduled",
  cancel: "cancelled",
  pause: "paused",
  resume: "resumed",
  archive: "archived",
};

export function canTransition(status: CampaignStatus, action: CampaignAction): boolean {
  return ALLOWED[action].includes(status);
}

/** The message for an action the status does not allow, e.g. "A campaign that is completed cannot be paused". */
export function transitionError(status: CampaignStatus, action: CampaignAction): string {
  return `A campaign that is ${LABELS[status]} cannot be ${VERBS[action]}`;
}

export const EMPTY_AUDIENCE: CampaignAudience = {
  include_lists: [],
  include_segments: [],
  exclude_lists: [],
  exclude_segments: [],
};

/** Why a contact of the audience gets no email (CMP-03), shown in the launch dialog and report. */
export const EXCLUSION_REASONS: Record<string, string> = {
  excluded_audience: "In an excluded list or segment",
  no_email: "No email address",
  unsubscribed: "Unsubscribed from email",
  no_consent: "No email consent",
  suppressed_hard_bounce: "Suppressed: hard bounce",
  suppressed_complaint: "Suppressed: spam complaint",
  suppressed_unsubscribe_all: "Suppressed: unsubscribed from everything",
  suppressed_manual: "Suppressed by your team",
  suppressed_legal: "Suppressed: legal request",
  suppressed_imported: "Suppressed: imported suppression list",
  frequency_cap: "Reached the frequency cap",
  duplicate_address: "Same address as another contact",
};

/** Hosts whose links are never tagged or rewritten (unsubscribe, preferences, images). */
export function ownHosts(urls: string[]): Set<string> {
  return new Set(
    urls.map((u) => {
      try {
        return new URL(u).host.toLowerCase();
      } catch {
        return "";
      }
    }),
  );
}

/**
 * Adds UTM parameters to the web links of an email (CMP-02 tracking): http(s) links only, not to
 * our own hosts, and never replacing parameters a link already has.
 */
export function addUtm(html: string, utm: CampaignUtm | null, skipHosts: Set<string>): string {
  if (!utm) return html;
  return html.replace(
    /(<a\b[^>]*?\bhref=")(https?:\/\/[^"]+)(")/gi,
    (all, pre: string, href: string, post: string) => {
      const decoded = href.replace(/&amp;/g, "&");
      let url: URL;
      try {
        url = new URL(decoded);
      } catch {
        return all;
      }
      if (skipHosts.has(url.host.toLowerCase())) return all;
      const params: [string, string][] = [
        ["utm_source", utm.source],
        ["utm_medium", utm.medium],
        ["utm_campaign", utm.campaign],
      ];
      for (const [k, v] of params) if (v && !url.searchParams.has(k)) url.searchParams.set(k, v);
      return `${pre}${url.toString().replace(/&/g, "&amp;")}${post}`;
    },
  );
}

export interface ReadinessItem {
  code: string;
  message: string;
  /** The checklist step to fix it in. */
  step: "audience" | "sender" | "subject" | "content" | "tracking" | "schedule" | "review" | "sending";
}
