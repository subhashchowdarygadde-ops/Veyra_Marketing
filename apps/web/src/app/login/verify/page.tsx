"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { AuthCard } from "@/components/auth-card";
import { ErrorAlert, Field } from "@/components/ui";
import { post } from "@/lib/api";
import { useAction } from "@/lib/use-async";

export default function MfaVerifyPage() {
  const router = useRouter();
  const [code, setCode] = useState("");
  const { pending, error, run } = useAction();

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!(await run(() => post("/auth/mfa/verify", { code: code.trim() })))) return;
    const next = new URLSearchParams(window.location.search).get("next") ?? "";
    router.push(next.startsWith("/") && !next.startsWith("//") ? next : "/home");
  }

  return (
    <AuthCard title="Two-step verification">
      <p className="muted">
        Enter the 6-digit code from your authenticator app, or one of your recovery codes.
      </p>
      <ErrorAlert error={error} />
      <form onSubmit={submit}>
        <Field label="Code" name="code">
          <input
            id="code"
            inputMode="numeric"
            autoComplete="one-time-code"
            required
            value={code}
            onChange={(e) => setCode(e.target.value)}
          />
        </Field>
        <button className="btn btn-primary" type="submit" disabled={pending}>
          Verify
        </button>
      </form>
    </AuthCard>
  );
}
