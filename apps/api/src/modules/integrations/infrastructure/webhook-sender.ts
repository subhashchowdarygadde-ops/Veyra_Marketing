import { safeRequest } from "../../../shared/safe-http.js";

export interface WebhookResponse {
  /** HTTP status, or null when no response came (refused address, network error, timeout). */
  status: number | null;
  /** The first 1 KB of the response body, or the error. */
  body: string;
  error: string | null;
  durationMs: number;
}

/** Sends one webhook request. Tests replace it. */
export type WebhookSender = (
  url: string,
  body: string,
  headers: Record<string, string>,
) => Promise<WebhookResponse>;

/**
 * POSTs a webhook through `safeRequest` (public addresses only unless `allowPrivate`, connection
 * pinned to the checked address): no redirects are followed, the request times out after 10 seconds,
 * and only the first 1 KB of the answer is read.
 */
export function createWebhookSender(opts: { allowPrivate: boolean }): WebhookSender {
  return async (url, body, headers) => {
    const r = await safeRequest({
      url,
      method: "POST",
      headers,
      body,
      allowPrivate: opts.allowPrivate,
      timeoutMs: 10_000,
      maxBytes: 1024,
    });
    return { status: r.status, body: r.body, error: r.error, durationMs: r.durationMs };
  };
}
