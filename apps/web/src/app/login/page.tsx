"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { AuthCard } from "@/components/auth-card";
import { ErrorAlert, Field } from "@/components/ui";
import { post } from "@/lib/api";
import { useAction } from "@/lib/use-async";

export default function LoginPage() {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const { pending, error, run } = useAction();

  async function submit(e: FormEvent) {
    e.preventDefault();
    const res = await run(() => post<{ mfa_required: boolean }>("/auth/login", { email, password }));
    if (!res) return;
    // Only same-site paths are followed after sign-in (no open redirects).
    const next = new URLSearchParams(window.location.search).get("next") ?? "";
    const safeNext = next.startsWith("/") && !next.startsWith("//") ? next : "/home";
    router.push(res.mfa_required ? `/login/verify?next=${encodeURIComponent(safeNext)}` : safeNext);
  }

  return (
    <AuthCard title="Sign in">
      <ErrorAlert error={error} />
      <form onSubmit={submit} noValidate>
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
        <Field label="Password" name="password">
          <input
            id="password"
            type="password"
            autoComplete="current-password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </Field>
        <button className="btn btn-primary" type="submit" disabled={pending}>
          {pending ? "Signing in…" : "Sign in"}
        </button>
      </form>
      <p className="small" style={{ marginTop: 24 }}>
        <Link href="/forgot-password">Forgot your password?</Link> · New here?{" "}
        <Link href="/signup">Create an account</Link>
      </p>
    </AuthCard>
  );
}
