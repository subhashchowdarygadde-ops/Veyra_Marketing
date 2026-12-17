"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useState, type FormEvent } from "react";
import { AuthCard } from "@/components/auth-card";
import { ErrorAlert, Field, Notice } from "@/components/ui";
import { ApiError, post } from "@/lib/api";
import { useAction } from "@/lib/use-async";

function ResetPassword() {
  const token = useSearchParams().get("token") ?? "";
  const [password, setPassword] = useState("");
  const [done, setDone] = useState(false);
  const { pending, error, run } = useAction();
  const fields = error instanceof ApiError ? error.fieldErrors() : {};

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (await run(() => post("/auth/password/reset", { token, password }))) setDone(true);
  }

  return (
    <AuthCard title="Choose a new password">
      <ErrorAlert error={error} />
      {done ? (
        <>
          <Notice>Your password was changed and you were signed out everywhere.</Notice>
          <Link className="btn btn-primary" href="/login">
            Sign in
          </Link>
        </>
      ) : (
        <form onSubmit={submit}>
          <Field label="New password" name="password" error={fields.password} hint="At least 12 characters.">
            <input
              id="password"
              type="password"
              autoComplete="new-password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </Field>
          <button className="btn btn-primary" type="submit" disabled={pending || !token}>
            Change password
          </button>
        </form>
      )}
    </AuthCard>
  );
}

export default function Page() {
  return (
    <Suspense>
      <ResetPassword />
    </Suspense>
  );
}
