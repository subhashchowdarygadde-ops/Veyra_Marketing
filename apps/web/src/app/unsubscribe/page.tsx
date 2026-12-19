"use client";

import { useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";
import { PublicCard } from "@/components/public-card";
import { ErrorAlert, Notice } from "@/components/ui";
import { post } from "@/lib/api";
import { useAction } from "@/lib/use-async";

interface UnsubscribeView {
  organization: string;
  brand: string | null;
  email: string;
  unsubscribed: boolean;
  preferences_url: string;
}

/**
 * The unsubscribe link in every marketing email (EML-03). Opening it changes nothing, so mail scanners
 * that follow links cannot unsubscribe people; the button does. Mail clients use the one-click address
 * in the List-Unsubscribe header instead.
 */
function Unsubscribe() {
  const token = useSearchParams().get("token");
  const [view, setView] = useState<UnsubscribeView | null>(null);
  const load = useAction();
  const confirm = useAction();
  const [done, setDone] = useState(false);

  useEffect(() => {
    if (token)
      void load
        .run(() => post<UnsubscribeView>("/public/unsubscribe/view", { token }))
        .then((v) => v && setView(v));
  }, [token]);

  if (!token || load.error)
    return (
      <PublicCard title="Unsubscribe">
        {load.error ? (
          <ErrorAlert error={load.error} />
        ) : (
          <p>This link is incomplete. Open the link from the email again.</p>
        )}
      </PublicCard>
    );
  if (!view)
    return (
      <PublicCard title="Unsubscribe">
        <p className="muted">Loading…</p>
      </PublicCard>
    );
  const sender = view.brand ?? view.organization;

  async function unsubscribe() {
    if (await confirm.run(() => post("/public/unsubscribe", { token }))) setDone(true);
  }

  return (
    <PublicCard brand={sender} title="Unsubscribe">
      {done || view.unsubscribed ? (
        <Notice>
          {view.email} will no longer receive marketing emails from {sender}.
        </Notice>
      ) : (
        <>
          <p>
            Stop marketing emails from {sender} to {view.email}?
          </p>
          <ErrorAlert error={confirm.error} />
          <button className="btn btn-primary" disabled={confirm.pending} onClick={() => void unsubscribe()}>
            Unsubscribe
          </button>
        </>
      )}
      <p className="small">
        You can also <a href={view.preferences_url}>choose what you receive</a> instead.
      </p>
    </PublicCard>
  );
}

export default function Page() {
  return (
    <Suspense>
      <Unsubscribe />
    </Suspense>
  );
}
