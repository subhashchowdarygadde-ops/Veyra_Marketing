"use client";

import { useParams } from "next/navigation";
import { PublicCard } from "@/components/public-card";
import { PublicFormView } from "@/components/public-form";
import { ErrorAlert } from "@/components/ui";
import { get, type PublicForm } from "@/lib/api";
import { useLoad } from "@/lib/use-async";

/** Hosted form page: works without an account; the form is found by its public key. */
export default function HostedFormPage() {
  const { key } = useParams<{ key: string }>();
  const form = useLoad(() => get<PublicForm>(`/public/forms/${encodeURIComponent(key)}`), [key]);
  if (form.error)
    return (
      <PublicCard title="Form not available">
        <ErrorAlert error={form.error} />
      </PublicCard>
    );
  if (!form.data)
    return (
      <PublicCard>
        <p className="muted">Loading…</p>
      </PublicCard>
    );
  return (
    <PublicCard brand={form.data.brand} title={form.data.title}>
      <PublicFormView form={form.data} />
    </PublicCard>
  );
}
