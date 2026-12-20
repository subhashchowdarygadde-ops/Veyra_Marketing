import { NextResponse, type NextRequest } from "next/server";

/**
 * Custom domains for landing pages (5c). APP_HOSTS lists the hosts this app answers on itself (the
 * app's and the pages service's, comma separated). A request for any other host with a dot in its
 * name is a customer's domain: /{page address} is served from /d/{host}/{page address}, the public
 * API and Next's assets pass through, and everything else is not found, so the app's screens never
 * open on a customer's domain. Without APP_HOSTS (local development) custom domains are off.
 */
const APP_HOSTS = (process.env.APP_HOSTS ?? "")
  .split(",")
  .map((h) => h.trim().toLowerCase().replace(/:\d+$/, ""))
  .filter(Boolean);

export function proxy(req: NextRequest) {
  const path = req.nextUrl.pathname;
  if (APP_HOSTS.length === 0) return NextResponse.next();
  const host = (req.headers.get("host") ?? "").toLowerCase().replace(/:\d+$/, "");
  // The app's own hosts, and internal names without a dot (health checks, service discovery).
  if (APP_HOSTS.includes(host) || !host.includes(".") || host === "127.0.0.1") {
    return path.startsWith("/d/") ? new NextResponse("Not found", { status: 404 }) : NextResponse.next();
  }
  if (path.startsWith("/_next/") || path.startsWith("/api/v1/public/") || path === "/favicon.ico")
    return NextResponse.next();
  const m = path.match(/^\/([a-z0-9-]{1,64})\/?$/);
  if (!m) return new NextResponse("Not found", { status: 404 });
  const url = req.nextUrl.clone();
  url.pathname = `/d/${host}/${m[1]}`;
  return NextResponse.rewrite(url);
}
