"use client";

import { useRouter } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { ApiError, get, post, type Me, type Membership, type Organization } from "./api";

interface Session {
  me: Me;
  memberships: Membership[];
  organization: Organization;
  /** Permissions of the signed-in member in the active organization (from their role). */
  permissions: Set<string>;
  allBrands: boolean;
  /** The member's system role (owner, admin, …), or null for a custom role. */
  roleKey: string | null;
  reload: () => Promise<void>;
}

const SessionContext = createContext<Session | null>(null);

export function useSession(): Session {
  const s = useContext(SessionContext);
  if (!s) throw new Error("useSession outside SessionProvider");
  return s;
}

/**
 * Loads the signed-in user and active organization for the app shell. Sends people who are not
 * signed in to /login, and people without an organization to /onboarding.
 */
export function SessionProvider({ children }: { children: ReactNode }) {
  const router = useRouter();
  const [session, setSession] = useState<Omit<Session, "reload"> | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const me = await get<Me>("/me");
      let memberships = await get<Membership[]>("/me/organizations");
      if (!memberships.some((m) => m.active)) {
        const usable = memberships.filter((m) => m.status === "active");
        if (usable.length !== 1) {
          router.replace(usable.length ? "/choose-organization" : "/onboarding");
          return;
        }
        // A new session with a single organization opens it directly.
        await post("/session/organization", { organization_id: usable[0]!.organization_id });
        memberships = memberships.map((m) => ({
          ...m,
          active: m.organization_id === usable[0]!.organization_id,
        }));
      }
      const organization = await get<Organization>("/organization");
      const active = memberships.find((m) => m.active)!;
      // A closed organization grants no permissions: the shell shows only the closure notice.
      if (organization.status === "closed") {
        setSession({
          me,
          memberships,
          organization,
          permissions: new Set(),
          allBrands: false,
          roleKey: null,
        });
        return;
      }
      const [roles, members] = await Promise.all([
        get<{ id: string; permissions: string[]; system_key: string | null }[]>("/roles"),
        get<{ id: string; brand_access: string }[]>("/members"),
      ]);
      const role = roles.find((r) => r.id === active.role_id);
      const member = members.find((m) => m.id === active.member_id);
      setSession({
        me,
        memberships,
        organization,
        permissions: new Set(role?.permissions ?? []),
        allBrands: member?.brand_access !== "selected",
        roleKey: role?.system_key ?? null,
      });
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) {
        router.replace(e.code === "mfa_required" ? "/login/verify" : "/login");
        return;
      }
      setError(
        e instanceof ApiError
          ? `${e.message}${e.requestId ? ` (request ${e.requestId})` : ""}`
          : "Something went wrong.",
      );
    }
  }, [router]);

  useEffect(() => {
    void load();
  }, [load]);

  if (error)
    return (
      <div className="auth-page">
        <div className="alert alert-error" role="alert">
          {error}{" "}
          <button
            className="btn btn-sm"
            onClick={() => {
              setError(null);
              void load();
            }}
          >
            Retry
          </button>
        </div>
      </div>
    );
  if (!session)
    return (
      <div className="auth-page muted" aria-busy="true">
        Loading…
      </div>
    );
  return <SessionContext.Provider value={{ ...session, reload: load }}>{children}</SessionContext.Provider>;
}
