"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { AuthCard } from "@/components/auth-card";
import { ErrorAlert, Field } from "@/components/ui";
import { ApiError, post } from "@/lib/api";
import { useAction } from "@/lib/use-async";

export default function SignupPage() {
  const router = useRouter();
  const [form, setForm] = useState({ name: "", email: "", password: "" });
  const { pending, error, run } = useAction();
  const fields = error instanceof ApiError ? error.fieldErrors() : {};

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (await run(() => post("/auth/signup", form))) router.push("/verify-email");
  }

  const set = (k: keyof typeof form) => (e: { target: { value: string } }) =>
    setForm({ ...form, [k]: e.target.value });
  return (
    <AuthCard title="Create your account">
      <ErrorAlert error={error} />
      <form onSubmit={submit} noValidate>
        <Field label="Your name" name="name" error={fields.name}>
          <input id="name" autoComplete="name" required value={form.name} onChange={set("name")} />
        </Field>
        <Field label="Work email" name="email" error={fields.email}>
          <input
            id="email"
            type="email"
            autoComplete="email"
            required
            value={form.email}
            onChange={set("email")}
          />
        </Field>
        <Field
          label="Password"
          name="password"
          error={fields.password}
          hint="At least 12 characters. A short sentence works well."
        >
          <input
            id="password"
            type="password"
            autoComplete="new-password"
            required
            value={form.password}
            onChange={set("password")}
          />
        </Field>
        <button className="btn btn-primary" type="submit" disabled={pending}>
          {pending ? "Creating…" : "Create account"}
        </button>
      </form>
      <p className="small" style={{ marginTop: 24 }}>
        Already have an account? <Link href="/login">Sign in</Link>
      </p>
    </AuthCard>
  );
}
