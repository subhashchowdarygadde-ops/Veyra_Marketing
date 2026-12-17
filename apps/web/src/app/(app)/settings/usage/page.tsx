"use client";

import { ErrorAlert, Notice, PageHeader } from "@/components/ui";
import { get, type Usage } from "@/lib/api";
import { useSession } from "@/lib/session";
import { useLoad } from "@/lib/use-async";

const LABELS: Record<string, string> = {
  brands: "Brands",
  members: "Members",
  api_keys: "API keys",
  storage_bytes: "File storage",
  marketable_contacts: "Marketable contacts",
  emails_per_month: "Emails this month",
};
const PLANNED = new Set(["marketable_contacts", "emails_per_month"]);

function fmt(key: string, n: number | null | undefined) {
  if (n === null) return "Unlimited";
  if (n === undefined) return "0";
  if (key === "storage_bytes")
    return new Intl.NumberFormat(undefined, {
      style: "unit",
      unit: "megabyte",
      maximumFractionDigits: 1,
    }).format(n / 1024 / 1024);
  return new Intl.NumberFormat().format(n);
}

export default function UsagePage() {
  const { permissions } = useSession();
  const allowed = permissions.has("org.usage.read");
  const usage = useLoad(() => (allowed ? get<Usage>("/usage") : Promise.resolve(null)), [allowed]);
  if (!allowed) return <Notice kind="info">You don't have access to plan and usage.</Notice>;
  return (
    <>
      <PageHeader
        title="Plan & usage"
        description={usage.data ? `${usage.data.plan_name} plan` : undefined}
      />
      <ErrorAlert error={usage.error} />
      <Notice kind="info">
        Billing is not connected yet. New organizations get a trial with Pro limits.
      </Notice>
      <div className="section">
        <table className="table">
          <thead>
            <tr>
              <th>Resource</th>
              <th>Used</th>
              <th>Limit</th>
            </tr>
          </thead>
          <tbody>
            {usage.data &&
              Object.keys(LABELS).map((k) => (
                <tr key={k}>
                  <td>
                    {LABELS[k]}{" "}
                    {PLANNED.has(k) && <span className="small muted">(counted from a later release)</span>}
                  </td>
                  <td>{PLANNED.has(k) ? "—" : fmt(k, usage.data!.usage[k])}</td>
                  <td>{fmt(k, usage.data!.limits[k])}</td>
                </tr>
              ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
