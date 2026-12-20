"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";

/** Forms & Pages: sign-up forms and landing pages, side by side. */
export default function FormsPagesLayout({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const onPages = pathname.startsWith("/forms-pages/pages");
  return (
    <>
      <nav className="tabs" aria-label="Forms and pages">
        <Link className="tab" href="/forms-pages" aria-current={!onPages ? "page" : undefined}>
          Forms
        </Link>
        <Link className="tab" href="/forms-pages/pages" aria-current={onPages ? "page" : undefined}>
          Landing pages
        </Link>
      </nav>
      {children}
    </>
  );
}
