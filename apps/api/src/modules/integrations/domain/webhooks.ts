import { createHmac, randomBytes } from "node:crypto";
import { isIP } from "node:net";
import { EVENT_CATALOGUE } from "@veyra-marketing/contracts";

/**
 * Outbound webhooks (integrations module, INT-03). Pure: event type choice, signatures, the retry
 * schedule and which addresses may receive webhooks.
 */

export const LIMITS = { endpoints: 20, eventTypes: 100, urlLength: 2048 } as const;

/** Every delivery is retried for at most this long after the event. */
export const RETRY_WINDOW_MS = 72 * 3_600_000;
/** Minutes before each retry; the last value repeats until the window ends. */
const BACKOFF_MINUTES = [1, 5, 15, 60, 180, 360, 720];

export const EVENT_TYPES = Object.keys(EVENT_CATALOGUE).sort();

export function newSecret(): string {
  return `whsec_${randomBytes(32).toString("base64url")}`;
}

/**
 * The signature header: `t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<body>">`. Receivers recompute
 * it with the endpoint's secret and reject old timestamps (replay protection).
 */
export function signature(secret: string, timestamp: number, body: string): string {
  const v1 = createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex");
  return `t=${timestamp},v1=${v1}`;
}

/** When to try again after `attempts` failed attempts, or null once the 72 hours are over. */
export function nextAttempt(createdAt: Date, attempts: number, now: Date): Date | null {
  const minutes = BACKOFF_MINUTES[Math.min(attempts - 1, BACKOFF_MINUTES.length - 1)] ?? 1;
  const at = new Date(now.getTime() + minutes * 60_000);
  return at.getTime() > createdAt.getTime() + RETRY_WINDOW_MS ? null : at;
}

/** Whether an endpoint subscribed to an event type. */
export function wants(eventTypes: readonly string[], type: string): boolean {
  return eventTypes.includes("*") || eventTypes.includes(type);
}

/** Problems with the address of an endpoint (shape only; the address it resolves to is checked when sending). */
export function checkUrl(raw: string, opts: { allowHttp: boolean }): string | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return "Enter a full address, such as https://example.com/webhooks/veyra";
  }
  if (raw.length > LIMITS.urlLength) return "The address is too long";
  if (url.protocol !== "https:" && !(opts.allowHttp && url.protocol === "http:"))
    return "The address must start with https://";
  if (url.username || url.password)
    return "Put credentials in your endpoint's own checks, not in the address";
  if (url.hash) return "Remove the # part of the address";
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (!opts.allowHttp && (host === "localhost" || host.endsWith(".localhost") || isIP(host)))
    return "Use a public host name, not an IP address or localhost";
  return null;
}

function ipv4Parts(ip: string): number[] | null {
  const m = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(ip);
  return m ? m.slice(1).map(Number) : null;
}

/**
 * Whether an address is private, loopback, link-local (cloud metadata), shared, multicast or
 * reserved: webhooks never go there (SSRF protection).
 */
export function isPrivateAddress(ip: string): boolean {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (mapped) return isPrivateAddress(mapped[1]!);
  const v4 = ipv4Parts(ip);
  if (v4) {
    const [a, b] = v4 as [number, number, number, number];
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 0) ||
      (a === 192 && b === 168) ||
      (a === 198 && (b === 18 || b === 19)) ||
      a >= 224
    );
  }
  const v6 = ip.toLowerCase();
  return (
    v6 === "::" ||
    v6 === "::1" ||
    v6.startsWith("fc") ||
    v6.startsWith("fd") ||
    v6.startsWith("fe8") ||
    v6.startsWith("fe9") ||
    v6.startsWith("fea") ||
    v6.startsWith("feb") ||
    v6.startsWith("ff") ||
    v6.startsWith("64:ff9b:") ||
    v6.startsWith("2001:db8")
  );
}
