import { lookup as dnsLookup } from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import type { LookupFunction } from "node:net";

/**
 * Outbound HTTP requests to addresses that customers give us (webhook endpoints, links in emails),
 * with SSRF protection: the host is resolved first and every address must be public (unless
 * `allowPrivate`, for development and tests only); the connection then goes to the address that was
 * checked, so DNS cannot change in between (rebinding). Redirects are never followed here: the
 * caller gets `location` and decides. Requests time out, and only the first bytes of the answer are
 * read.
 */
export interface SafeRequest {
  url: string;
  method: "GET" | "POST" | "HEAD";
  headers?: Record<string, string>;
  body?: string;
  allowPrivate: boolean;
  timeoutMs: number;
  /** Bytes of the answer to keep (0: stop after the headers). */
  maxBytes: number;
}

export interface SafeResponse {
  /** HTTP status, or null when no response came (refused address, network error, timeout). */
  status: number | null;
  body: string;
  /** The Location header of a redirect. */
  location: string | null;
  error: string | null;
  /** The host name could not be resolved (not a network failure on our side). */
  notFound: boolean;
  durationMs: number;
}

export async function safeRequest(r: SafeRequest): Promise<SafeResponse> {
  const started = Date.now();
  const done = (
    status: number | null,
    text: string,
    error: string | null,
    extra: { location?: string | null; notFound?: boolean } = {},
  ): SafeResponse => ({
    status,
    body: text.slice(0, r.maxBytes),
    location: extra.location ?? null,
    error,
    notFound: extra.notFound ?? false,
    durationMs: Date.now() - started,
  });
  let url: URL;
  try {
    url = new URL(r.url);
  } catch {
    return done(null, "", "Not a valid address");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:")
    return done(null, "", "Only http and https addresses");
  const host = url.hostname.replace(/^\[|\]$/g, "");
  let addresses: { address: string; family: number }[];
  try {
    addresses = await dnsLookup(host, { all: true, verbatim: true });
  } catch {
    return done(null, "", `Could not resolve ${host}`, { notFound: true });
  }
  if (addresses.length === 0) return done(null, "", `Could not resolve ${host}`, { notFound: true });
  if (!r.allowPrivate && addresses.some((a) => isPrivateAddress(a.address)))
    return done(null, "", `${host} resolves to a private address; only public addresses are allowed`);
  const pinned = addresses[0]!;
  const lookup: LookupFunction = (_hostname, options, cb) => {
    if (typeof options === "object" && options?.all) cb(null, [pinned]);
    else cb(null, pinned.address, pinned.family);
  };

  return new Promise<SafeResponse>((resolve) => {
    let settled = false;
    const finish = (res: SafeResponse) => {
      if (!settled) {
        settled = true;
        resolve(res);
      }
    };
    const client = url.protocol === "https:" ? https : http;
    const req = client.request(
      url,
      {
        method: r.method,
        headers: {
          ...r.headers,
          ...(r.body !== undefined ? { "content-length": Buffer.byteLength(r.body).toString() } : {}),
        },
        lookup,
        timeout: r.timeoutMs,
      },
      (res) => {
        let text = "";
        const location = typeof res.headers.location === "string" ? res.headers.location : null;
        const end = () => finish(done(res.statusCode ?? null, text, null, { location }));
        if (r.maxBytes === 0) {
          end();
          res.destroy();
          return;
        }
        res.setEncoding("utf8");
        res.on("data", (chunk: string) => {
          if (text.length < r.maxBytes) text += chunk;
          if (text.length >= r.maxBytes) res.destroy();
        });
        res.on("end", end);
        res.on("close", end);
      },
    );
    req.on("timeout", () =>
      req.destroy(new Error(`Timed out after ${Math.round(r.timeoutMs / 1000)} seconds`)),
    );
    req.on("error", (err) => finish(done(null, "", err.message.slice(0, 300))));
    req.end(r.body);
  });
}

function ipv4Parts(ip: string): number[] | null {
  const m = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(ip);
  return m ? m.slice(1).map(Number) : null;
}

/**
 * Whether an address is private, loopback, link-local (cloud metadata), shared, multicast or
 * reserved: outbound requests never go there (SSRF protection).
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
