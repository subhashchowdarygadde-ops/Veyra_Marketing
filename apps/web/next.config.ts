import type { NextConfig } from "next";

const production = process.env.NODE_ENV === "production";

/**
 * Content Security Policy. Scripts only from this origin; Next.js still needs inline scripts for
 * hydration ('unsafe-inline' without a nonce; a nonce-based policy is a Phase 8 item), and the
 * development server needs eval and its websocket. Email previews are sandboxed srcdoc frames that
 * inherit this policy, so images may come from anywhere (the email's own images).
 */
// Browser error reports go straight to Sentry's ingest host, so it is allowed only when a DSN is set.
const sentryOrigin = (() => {
  try {
    return process.env.NEXT_PUBLIC_SENTRY_DSN ? new URL(process.env.NEXT_PUBLIC_SENTRY_DSN).origin : "";
  } catch {
    return "";
  }
})();

const csp = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${production ? "" : " 'unsafe-eval'"}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src * data: blob:",
  "font-src 'self' data:",
  `connect-src 'self'${sentryOrigin ? ` ${sentryOrigin}` : ""}${production ? "" : " ws: wss:"}`,
  "frame-src 'self'",
  "frame-ancestors 'none'",
  "form-action 'self'",
  "base-uri 'self'",
  "object-src 'none'",
].join("; ");

/** The browser reaches the API through this app's origin: see src/app/api/v1/[...path]/route.ts. */
const securityHeaders = [
  { key: "Content-Security-Policy", value: csp },
  // Browsers ignore HSTS over plain http, so local runs are unaffected.
  ...(production ? [{ key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" }] : []),
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
];

const config: NextConfig = {
  output: "standalone",
  poweredByHeader: false,
  reactStrictMode: true,
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  },
};

export default config;
