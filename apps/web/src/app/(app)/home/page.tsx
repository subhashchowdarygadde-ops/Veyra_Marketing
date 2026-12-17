"use client";

import Link from "next/link";
import { Badge, PageHeader } from "@/components/ui";
import { get, type ApiKey, type Brand, type Member } from "@/lib/api";
import { useSession } from "@/lib/session";
import { useLoad } from "@/lib/use-async";

/** Home for Phase 1: a setup checklist computed from real data. KPIs arrive with campaigns (Phase 3). */
export default function HomePage() {
  const { me, organization, permissions } = useSession();
  const canKeys = permissions.has("developers.manage");
  const { data } = useLoad(async () => {
    const [brands, members, keys] = await Promise.all([
      get<Brand[]>("/brands"),
      get<Member[]>("/members"),
      canKeys ? get<ApiKey[]>("/api-keys") : Promise.resolve(null),
    ]);
    return { brands, members, keys };
  }, [canKeys]);

  const steps = [
    { done: true, label: `Create ${organization.display_name}`, href: "/settings/organization" },
    {
      done: (data?.brands.length ?? 0) > 0,
      label: "Review your brands (your first brand was created for you)",
      href: "/settings/brands",
    },
    { done: (data?.members.length ?? 0) > 1, label: "Invite your team", href: "/settings/members" },
    { done: me.mfa_enabled, label: "Turn on two-step verification", href: "/settings/security" },
    ...(canKeys
      ? [
          {
            done: (data?.keys?.length ?? 0) > 0,
            label: "Create an API key for your integrations",
            href: "/settings/api-keys",
          },
        ]
      : []),
  ];

  return (
    <>
      <PageHeader
        title={`Welcome, ${me.name}`}
        description="Set up the basics. Contacts and campaigns arrive in the next releases."
      />
      <div className="section">
        <h2>Get set up</h2>
        <ul className="checklist">
          {steps.map((s) => (
            <li key={s.label}>
              {s.done ? <Badge kind="success">Done</Badge> : <Badge>To do</Badge>}
              <Link href={s.href}>{s.label}</Link>
            </li>
          ))}
        </ul>
      </div>
    </>
  );
}
