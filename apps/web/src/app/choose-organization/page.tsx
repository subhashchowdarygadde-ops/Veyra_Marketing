"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { AuthCard } from "@/components/auth-card";
import { ErrorAlert } from "@/components/ui";
import { get, post, type Membership } from "@/lib/api";
import { useAction, useLoad } from "@/lib/use-async";

export default function ChooseOrganizationPage() {
  const router = useRouter();
  const { data, error } = useLoad(() => get<Membership[]>("/me/organizations"));
  const action = useAction();

  async function choose(id: string) {
    if (await action.run(() => post("/session/organization", { organization_id: id }))) router.push("/home");
  }

  return (
    <AuthCard title="Choose an organization">
      <ErrorAlert error={error ?? action.error} />
      <ul className="checklist">
        {data?.map((m) => (
          <li key={m.organization_id}>
            <span style={{ flex: 1 }}>{m.display_name}</span>
            <button
              className="btn btn-sm"
              disabled={action.pending || m.status !== "active"}
              onClick={() => void choose(m.organization_id)}
            >
              {m.status === "active" ? "Open" : "Access disabled"}
            </button>
          </li>
        ))}
      </ul>
      <p className="small" style={{ marginTop: 24 }}>
        <Link href="/onboarding">Create a new organization</Link>
      </p>
    </AuthCard>
  );
}
