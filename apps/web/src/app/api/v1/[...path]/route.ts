import type { NextRequest } from "next/server";

/**
 * Same-origin proxy to the API, so session cookies stay first-party. The target comes from
 * API_INTERNAL_URL at runtime (one image for every environment and cell). In AWS the load balancer
 * can route /api/v1 to the API directly; this handler is then never reached.
 */
const FORWARD_REQUEST = [
  "accept",
  "authorization",
  "content-type",
  "content-length",
  "cookie",
  "user-agent",
  "x-csrf-token",
  "idempotency-key",
  // Public forms embedded on other sites: the API checks the origin and answers CORS preflights.
  "origin",
  "access-control-request-method",
  "access-control-request-headers",
];
const DROP_RESPONSE = new Set([
  "connection",
  "keep-alive",
  "transfer-encoding",
  "content-encoding",
  "content-length",
]);

async function proxy(req: NextRequest, ctx: { params: Promise<{ path: string[] }> }) {
  const { path } = await ctx.params;
  const base = process.env.API_INTERNAL_URL ?? "http://127.0.0.1:4000";
  const target = new URL(`/api/v1/${path.map(encodeURIComponent).join("/")}${req.nextUrl.search}`, base);
  const headers = new Headers();
  for (const h of FORWARD_REQUEST) {
    const v = req.headers.get(h);
    if (v) headers.set(h, v);
  }
  const forwardedFor = req.headers.get("x-forwarded-for");
  if (forwardedFor) headers.set("x-forwarded-for", forwardedFor);
  const hasBody = !["GET", "HEAD", "OPTIONS"].includes(req.method);
  const res = await fetch(target, {
    method: req.method,
    headers,
    body: hasBody ? req.body : undefined,
    redirect: "manual",
    // Required by Node's fetch when streaming a request body.
    ...(hasBody ? { duplex: "half" } : {}),
  } as RequestInit);
  const out = new Headers();
  res.headers.forEach((v, k) => {
    if (!DROP_RESPONSE.has(k) && k !== "set-cookie") out.set(k, v);
  });
  for (const c of res.headers.getSetCookie()) out.append("set-cookie", c);
  return new Response(res.body, { status: res.status, headers: out });
}

export const GET = proxy;
export const POST = proxy;
export const PUT = proxy;
export const PATCH = proxy;
export const DELETE = proxy;
export const OPTIONS = proxy;
export const dynamic = "force-dynamic";
