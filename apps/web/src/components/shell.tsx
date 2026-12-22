"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import type { ReactNode } from "react";
import { post } from "@/lib/api";
import { MODULES } from "@/lib/modules";
import { useSession } from "@/lib/session";
import { LegalUpdates } from "./legal-updates";
import { ClosedOrganization } from "./organization-closure";
import { Badge } from "./ui";

export function Shell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const { me, memberships, organization } = useSession();

  async function switchOrg(id: string) {
    await post("/session/organization", { organization_id: id });
    window.location.assign("/home");
  }

  async function logout() {
    await post("/auth/logout").catch(() => undefined);
    router.replace("/login");
  }

  return (
    <div className="shell">
      <nav className="sidebar" aria-label="Main">
        <div className="product">VEYRA Marketing</div>
        {MODULES.map((m) => (
          <Link
            key={m.slug}
            className="nav-link"
            href={`/${m.slug}`}
            aria-current={pathname.startsWith(`/${m.slug}`) ? "page" : undefined}
          >
            <span>{m.label}</span>
            {m.phase && <Badge>Planned</Badge>}
          </Link>
        ))}
        <div className="nav-sep" />
        <Link
          className="nav-link"
          href="/settings/organization"
          aria-current={pathname.startsWith("/settings") ? "page" : undefined}
        >
          Settings
        </Link>
      </nav>
      <div className="main">
        <header className="topbar">
          <div className="row">
            {memberships.length > 1 ? (
              <label className="row small">
                <span className="muted">Organization</span>
                <select
                  value={organization.id}
                  onChange={(e) => void switchOrg(e.target.value)}
                  aria-label="Switch organization"
                >
                  {memberships.map((m) => (
                    <option
                      key={m.organization_id}
                      value={m.organization_id}
                      disabled={m.status !== "active"}
                    >
                      {m.display_name}
                      {m.organization_status === "closed" ? " (closed)" : ""}
                    </option>
                  ))}
                </select>
              </label>
            ) : (
              <strong>{organization.display_name}</strong>
            )}
          </div>
          <div className="row">
            <span className="small muted">{me.name}</span>
            <button className="btn btn-sm btn-ghost" onClick={() => void logout()}>
              Sign out
            </button>
          </div>
        </header>
        <main className="content">
          <LegalUpdates />
          {organization.status === "closed" ? <ClosedOrganization /> : children}
        </main>
        <footer className="app-footer small muted">
          <Link href="/legal/terms">Terms of Service</Link> ·{" "}
          <Link href="/legal/privacy">Privacy Policy</Link> ·{" "}
          <Link href="/legal/dpa">Data Processing Agreement</Link>
        </footer>
      </div>
    </div>
  );
}
