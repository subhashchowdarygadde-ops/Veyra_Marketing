"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import { SETTINGS } from "@/lib/modules";

export default function SettingsLayout({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  return (
    <div className="settings">
      <nav className="subnav" aria-label="Settings">
        {SETTINGS.map((s) => (
          <Link
            key={s.slug}
            className="nav-link"
            href={`/settings/${s.slug}`}
            aria-current={pathname === `/settings/${s.slug}` ? "page" : undefined}
          >
            {s.label}
          </Link>
        ))}
      </nav>
      <div>{children}</div>
    </div>
  );
}
