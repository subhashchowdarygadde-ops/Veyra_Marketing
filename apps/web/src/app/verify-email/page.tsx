"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";
import { AuthCard } from "@/components/auth-card";
import { ErrorAlert, Notice } from "@/components/ui";
import { post } from "@/lib/api";
import { useAction } from "@/lib/use-async";

function VerifyEmail() {
  const token = useSearchParams().get("token");
  const [verified, setVerified] = useState(false);
  const [resent, setResent] = useState(false);
  const { pending, error, run } = useAction();

  useEffect(() => {
    if (token) void run(() => post("/auth/email/verify", { token })).then((r) => r && setVerified(true));
  }, [token, run]);

  if (token)
    return (
      <AuthCard title="Confirm your email">
        <ErrorAlert error={error} />
        {pending && <p className="muted">Confirming…</p>}
        {verified && (
          <>
            <Notice>Your email address is confirmed.</Notice>
            <Link className="btn btn-primary" href="/home">
              Continue
            </Link>
          </>
        )}
      </AuthCard>
    );

  return (
    <AuthCard title="Check your inbox">
      <p>We sent you a link to confirm your email address. Open it to continue setting up VEYRA Marketing.</p>
      <ErrorAlert error={error} />
      {resent && <Notice>We sent a new link.</Notice>}
      <button
        className="btn"
        disabled={pending}
        onClick={() =>
          void run(() => post("/auth/email/resend")).then((r) => r !== undefined && setResent(true))
        }
      >
        Send the link again
      </button>
    </AuthCard>
  );
}

export default function Page() {
  return (
    <Suspense>
      <VerifyEmail />
    </Suspense>
  );
}
