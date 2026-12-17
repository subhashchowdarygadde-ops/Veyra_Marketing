"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";
import { AuthCard } from "@/components/auth-card";
import { ErrorAlert, Field, Notice } from "@/components/ui";
import { post } from "@/lib/api";
import { useAction } from "@/lib/use-async";

export default function ForgotPasswordPage() {
  const [email, setEmail] = useState("");
  const [sent, setSent] = useState(false);
  const { pending, error, run } = useAction();

  async function submit(e: FormEvent) {
    e.preventDefault();
    if ((await run(() => post("/auth/password/forgot", { email }))) !== undefined) setSent(true);
  }

  return (
    <AuthCard title="Reset your password">
      <ErrorAlert error={error} />
      {sent ? (
        <Notice>If an account exists for {email}, we sent it a link to choose a new password.</Notice>
      ) : (
        <form onSubmit={submit}>
          <Field label="Email" name="email">
            <input
              id="email"
              type="email"
              autoComplete="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </Field>
          <button className="btn btn-primary" type="submit" disabled={pending}>
            Send reset link
          </button>
        </form>
      )}
      <p className="small" style={{ marginTop: 24 }}>
        <Link href="/login">Back to sign in</Link>
      </p>
    </AuthCard>
  );
}
