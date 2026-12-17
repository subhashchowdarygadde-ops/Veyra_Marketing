"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense } from "react";
import { AuthCard } from "@/components/auth-card";
import { ErrorAlert } from "@/components/ui";
import { ApiError, get, post, type Me } from "@/lib/api";
import { useAction, useLoad } from "@/lib/use-async";

function Accept() {
  const router = useRouter();
  const token = useSearchParams().get("token") ?? "";
  const preview = useLoad(
    () =>
      get<{ organization_name: string; email: string; expires_at: string }>(`/invitations/preview/${token}`),
    [token],
  );
  const me = useLoad(() =>
    get<Me>("/me").catch((e) => (e instanceof ApiError && e.status === 401 ? null : Promise.reject(e))),
  );
  const action = useAction();

  async function accept() {
    if (await action.run(() => post("/invitations/accept", { token }))) router.push("/home");
  }

  const next = `/invitations/accept?token=${encodeURIComponent(token)}`;
  return (
    <AuthCard title="Join an organization">
      <ErrorAlert error={preview.error ?? action.error} />
      {preview.data && (
        <>
          <p>
            You were invited to join <strong>{preview.data.organization_name}</strong> as {preview.data.email}
            .
          </p>
          {me.data ? (
            me.data.email.toLowerCase() === preview.data.email.toLowerCase() ? (
              <button className="btn btn-primary" onClick={() => void accept()} disabled={action.pending}>
                Accept invitation
              </button>
            ) : (
              <div className="alert alert-warning">
                You are signed in as {me.data.email}. Sign in as {preview.data.email} to accept.
              </div>
            )
          ) : (
            !me.loading && (
              <p>
                <Link className="btn btn-primary" href={`/signup?next=${encodeURIComponent(next)}`}>
                  Create an account
                </Link>{" "}
                or <Link href={`/login?next=${encodeURIComponent(next)}`}>sign in</Link>, then open the
                invitation link again.
              </p>
            )
          )}
        </>
      )}
    </AuthCard>
  );
}

export default function Page() {
  return (
    <Suspense>
      <Accept />
    </Suspense>
  );
}
