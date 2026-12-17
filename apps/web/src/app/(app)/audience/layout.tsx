"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import { AUDIENCE } from "@/lib/modules";

export default function AudienceLayout({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  return (
    <div className="settings">
      <nav className="subnav" aria-label="Audience">
        {AUDIENCE.map((s) => (
          <Link
            key={s.slug}
            className="nav-link"
            href={`/audience/${s.slug}`}
            aria-current={pathname.startsWith(`/audience/${s.slug}`) ? "page" : undefined}
          >
            {s.label}
          </Link>
        ))}
        <p className="small muted" style={{ padding: "12px 8px" }}>
          Segments, CSV import and exports arrive in the next Phase 2 releases.
        </p>
      </nav>
      <div>{children}</div>
    </div>
  );
}
