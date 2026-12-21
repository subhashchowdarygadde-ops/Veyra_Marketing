"use client";

import { useEffect } from "react";
import { scrubBrowserEvent } from "@/lib/error-reporting";

const DSN = process.env.NEXT_PUBLIC_SENTRY_DSN ?? "";

/** Starts browser error monitoring once, when a DSN was configured at build time. Renders nothing. */
export function ErrorMonitoring() {
  useEffect(() => {
    if (!DSN) return;
    void import("@sentry/browser").then((Sentry) => {
      Sentry.init({
        dsn: DSN,
        environment: process.env.NEXT_PUBLIC_SENTRY_ENVIRONMENT ?? process.env.NODE_ENV,
        release: process.env.NEXT_PUBLIC_SENTRY_RELEASE || undefined,
        dataCollection: {
          userInfo: false,
          cookies: false,
          httpHeaders: false,
          httpBodies: [],
          urlQueryParams: false,
        },
        tracesSampleRate: 0,
        initialScope: { tags: { service: "web" } },
        beforeSend: (event) =>
          scrubBrowserEvent(event as unknown as Record<string, unknown>) as unknown as typeof event,
      });
    });
  }, []);
  return null;
}
