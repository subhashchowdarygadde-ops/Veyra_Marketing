import type { Network } from "./rules.js";

/**
 * Social publishing through provider adapters (launch readiness, Channel integrations). Each network
 * is published by an adapter for that network's official API. VEYRA ships no adapter yet: each
 * network reviews the app first, and connecting one needs the product owner's approval. Until an
 * adapter exists and the organization connects an account, the network is "not configured" and
 * nothing can be scheduled for it.
 */
export type ConnectionStatus = "connected" | "disconnected" | "not_configured";

export interface PublishInput {
  organizationId: string;
  postId: string;
  network: Network;
  body: string;
  linkUrl: string | null;
  /** Public addresses of the post's images. */
  mediaUrls: string[];
}

/**
 * What the provider answered. A post is published only on `ok: true` with the provider's id for it;
 * anything else is a failure with the provider's code and message kept for the author.
 */
export type PublishResult =
  | { ok: true; providerPostId: string; url?: string | null; response?: unknown }
  | { ok: false; code: string; message: string; response?: unknown };

export interface SocialPublisher {
  readonly network: Network;
  /** The provider's name, stored with each publication (for example linkedin-api). */
  readonly provider: string;
  connection(organizationId: string): Promise<ConnectionStatus>;
  publish(input: PublishInput): Promise<PublishResult>;
}

/** The post's overall publishing status from its networks' publications. */
export function overallStatus(
  statuses: ("scheduled" | "publishing" | "published" | "failed")[],
): "scheduled" | "publishing" | "published" | "partially_published" | "failed" {
  if (statuses.some((s) => s === "publishing")) return "publishing";
  if (statuses.every((s) => s === "published")) return "published";
  if (statuses.every((s) => s === "failed")) return "failed";
  if (statuses.every((s) => s === "scheduled")) return "scheduled";
  if (statuses.some((s) => s === "published")) return "partially_published";
  return "failed";
}

/** Provider responses are kept for the author, but never more than this much of them. */
export function boundedResponse(response: unknown): string | null {
  if (response === undefined) return null;
  const json = JSON.stringify(response);
  if (json === undefined) return null;
  return json.length <= 8_000 ? json : JSON.stringify({ truncated: true, start: json.slice(0, 7_900) });
}
