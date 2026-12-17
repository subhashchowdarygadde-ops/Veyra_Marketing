"use client";

import { useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";
import { PublicCard } from "@/components/public-card";
import { ErrorAlert, Notice } from "@/components/ui";
import { post } from "@/lib/api";
import { useAction } from "@/lib/use-async";

/**
 * Double opt-in: the link in the confirmation email lands here. Confirming takes a click, so mail
 * scanners that open links cannot confirm on the person's behalf.
 */
function Confirm() {
  const token = useSearchParams().get("token");
  const [result, setResult] = useState<{ already: boolean; preferences_url: string } | null>(null);
  const action = useAction();
  if (!token)
    return (
      <PublicCard title="Confirm your subscription">
        <p>This link is incomplete. Open the link from the email again.</p>
      </PublicCard>
    );
  return (
    <PublicCard title="Confirm your subscription">
      <ErrorAlert error={action.error} />
      {result ? (
        <>
          <Notice>
            {result.already
              ? "You had already confirmed. Thank you!"
              : "Thank you, your subscription is confirmed."}
          </Notice>
          <p className="small">
            You can change what you receive at any time in your{" "}
            <a href={result.preferences_url}>preferences</a>.
          </p>
        </>
      ) : (
        <>
          <p>Click the button to confirm that you want to receive these messages.</p>
          <button
            className="btn btn-primary"
            disabled={action.pending}
            onClick={() =>
              void action
                .run(() =>
                  post<{ already: boolean; preferences_url: string }>("/public/double-opt-in", { token }),
                )
                .then((r) => r && setResult(r))
            }
          >
            Confirm subscription
          </button>
        </>
      )}
    </PublicCard>
  );
}

export default function Page() {
  return (
    <Suspense>
      <Confirm />
    </Suspense>
  );
}
