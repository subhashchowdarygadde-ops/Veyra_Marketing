import { lookup as dnsLookup } from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import type { LookupFunction } from "node:net";
import { isPrivateAddress } from "../domain/webhooks.js";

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

const TIMEOUT_MS = 10_000;
const MAX_RESPONSE = 1024;

/**
 * POSTs a webhook with SSRF protection: the host is resolved first and every address must be public
 * (unless `allowPrivate`, for development and tests only); the connection then goes to the address
 * that was checked, so DNS cannot change in between (rebinding). No redirects are followed, the
 * request times out after 10 seconds, and only the first 1 KB of the answer is read.
 */
export function createWebhookSender(opts: { allowPrivate: boolean }): WebhookSender {
  return async (rawUrl, body, headers) => {
    const started = Date.now();
    const done = (status: number | null, text: string, error: string | null): WebhookResponse => ({
      status,
      body: text.slice(0, MAX_RESPONSE),
      error,
      durationMs: Date.now() - started,
    });
    let url: URL;
    try {
      url = new URL(rawUrl);
    } catch {
      return done(null, "", "Not a valid address");
    }
    const host = url.hostname.replace(/^\[|\]$/g, "");
    let addresses: { address: string; family: number }[];
    try {
      addresses = await dnsLookup(host, { all: true, verbatim: true });
    } catch {
      return done(null, "", `Could not resolve ${host}`);
    }
    if (addresses.length === 0) return done(null, "", `Could not resolve ${host}`);
    if (!opts.allowPrivate && addresses.some((a) => isPrivateAddress(a.address)))
      return done(null, "", `${host} resolves to a private address; webhooks only go to public addresses`);
    const pinned = addresses[0]!;
    const lookup: LookupFunction = (_hostname, options, cb) => {
      if (typeof options === "object" && options?.all) cb(null, [pinned]);
      else cb(null, pinned.address, pinned.family);
    };

    return new Promise<WebhookResponse>((resolve) => {
      const client = url.protocol === "https:" ? https : http;
      const req = client.request(
        url,
        {
          method: "POST",
          headers: { ...headers, "content-length": Buffer.byteLength(body).toString() },
          lookup,
          timeout: TIMEOUT_MS,
        },
        (res) => {
          let text = "";
          res.setEncoding("utf8");
          res.on("data", (chunk: string) => {
            if (text.length < MAX_RESPONSE) text += chunk;
            if (text.length >= MAX_RESPONSE) res.destroy();
          });
          const finish = () => resolve(done(res.statusCode ?? null, text, null));
          res.on("end", finish);
          res.on("close", finish);
        },
      );
      req.on("timeout", () => req.destroy(new Error("Timed out after 10 seconds")));
      req.on("error", (err) => resolve(done(null, "", err.message.slice(0, 300))));
      req.end(body);
    });
  };
}
