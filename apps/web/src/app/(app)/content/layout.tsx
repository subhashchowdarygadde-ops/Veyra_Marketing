"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import { CONTENT } from "@/lib/modules";

export default function ContentLayout({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  return (
    <div className="settings">
      <nav className="subnav" aria-label="Content">
        {CONTENT.map((s) => (
          <Link
            key={s.slug}
            className="nav-link"
            href={`/content/${s.slug}`}
            aria-current={pathname.startsWith(`/content/${s.slug}`) ? "page" : undefined}
          >
            {s.label}
          </Link>
        ))}
      </nav>
      <div>{children}</div>
    </div>
  );
}
