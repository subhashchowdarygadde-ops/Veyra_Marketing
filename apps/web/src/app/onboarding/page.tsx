"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { OrgForm, type OrgValues } from "@/components/org-form";
import { ApiError, get, post, type Me } from "@/lib/api";
import { browserDefaults } from "@/lib/geo";
import { useAction } from "@/lib/use-async";

export default function OnboardingPage() {
  const router = useRouter();
  const [me, setMe] = useState<Me | null>(null);
  const [initial, setInitial] = useState<OrgValues | null>(null);
  const { pending, error, run } = useAction();
  const [acceptDpa, setAcceptDpa] = useState(false);

  useEffect(() => {
    get<Me>("/me")
      .then((m) => {
        setMe(m);
        const d = browserDefaults();
        setInitial({
          display_name: "",
          legal_name: "",
          country: d.country,
          default_locale: d.locale,
          time_zone: d.timeZone,
          currency: "",
        });
      })
      .catch((e) => {
        if (e instanceof ApiError && e.status === 401) router.replace("/login");
      });
  }, [router]);

  async function create(v: OrgValues) {
    if (await run(() => post("/organizations", { ...v, accept_dpa: acceptDpa }))) router.push("/home");
  }

  if (!me || !initial) return <div className="auth-page muted">Loading…</div>;
  return (
    <main className="auth-page">
      <div className="auth-card" style={{ maxWidth: 720 }}>
        <div className="brand">VEYRA Marketing</div>
        <h1>Set up your organization</h1>
        <p className="muted">
          We create your first brand with the same name. You can add more brands later, each with its own
          campaigns, content and settings.
        </p>
        {!me.email_verified ? (
          <div className="alert alert-warning" role="status">
            Confirm your email address first: open the link we sent to {me.email}.
          </div>
        ) : (
          <OrgForm
            initial={initial}
            submitLabel="Create organization"
            pending={pending}
            error={error}
            onSubmit={create}
            submitDisabled={!acceptDpa}
            beforeSubmit={
              <label className="row" style={{ alignItems: "flex-start", marginBottom: 16 }}>
                <input type="checkbox" checked={acceptDpa} onChange={(e) => setAcceptDpa(e.target.checked)} />{" "}
                <span>
                  On behalf of the organization, I accept the{" "}
                  <a href="/legal/dpa" target="_blank" rel="noreferrer">
                    Data Processing Agreement
                  </a>
                  , under which VEYRA processes your contacts&apos; personal data for you.
                </span>
              </label>
            }
          />
        )}
      </div>
    </main>
  );
}
