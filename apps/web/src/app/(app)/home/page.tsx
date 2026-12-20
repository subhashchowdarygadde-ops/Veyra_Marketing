"use client";

import Link from "next/link";
import { useState } from "react";
import { Badge, DateTime, ErrorAlert, PageHeader } from "@/components/ui";
import {
  get,
  type ApiKey,
  type AttentionItem,
  type Brand,
  type HomeKpi,
  type HomeKpis,
  type HomeUpcoming,
  type Member,
} from "@/lib/api";
import { useSession } from "@/lib/session";
import { useLoad } from "@/lib/use-async";

const SEVERITY: Record<AttentionItem["severity"], { label: string; kind?: "danger" | "warning" }> = {
  critical: { label: "Urgent", kind: "danger" },
  warning: { label: "Check", kind: "warning" },
  info: { label: "To do" },
};

function formatKpi(k: HomeKpi, v: number | null) {
  if (v === null) return "—";
  return k.format === "rate" ? `${(v * 100).toFixed(v > 0 && v < 0.01 ? 2 : 1)}%` : v.toLocaleString();
}

/** The change against the period before, in words a person can read at a glance. */
function change(k: HomeKpi) {
  if (k.value === null || k.previous === null) return null;
  if (k.format === "rate") {
    const pts = (k.value - k.previous) * 100;
    if (Math.abs(pts) < 0.05) return "Same as the period before";
    return `${pts > 0 ? "+" : ""}${pts.toFixed(1)} points on the period before`;
  }
  const d = k.value - k.previous;
  if (d === 0) return "Same as the period before";
  return `${d > 0 ? "+" : ""}${d.toLocaleString()} on the period before`;
}

/** Home (HOME-01 to HOME-03): what needs attention, the numbers for a period, and what is coming up. */
export default function HomePage() {
  const { me, organization, permissions } = useSession();
  const tz = organization.time_zone;
  const [days, setDays] = useState<7 | 30 | 90>(30);
  const canKeys = permissions.has("developers.manage");
  const canCampaigns = permissions.has("campaigns.read");

  const setup = useLoad(async () => {
    const [brands, members, keys] = await Promise.all([
      get<Brand[]>("/brands"),
      get<Member[]>("/members"),
      canKeys ? get<ApiKey[]>("/api-keys") : Promise.resolve(null),
    ]);
    return { brands, members, keys };
  }, [canKeys]);
  const attention = useLoad(() => get<AttentionItem[]>("/home/attention"), []);
  const kpis = useLoad(() => get<HomeKpis>(`/home/kpis?days=${days}`), [days]);
  const upcoming = useLoad(() => get<HomeUpcoming>("/home/upcoming"), []);

  const steps = [
    { done: true, label: `Create ${organization.display_name}`, href: "/settings/organization" },
    {
      done: (setup.data?.brands.length ?? 0) > 0,
      label: "Review your brands (your first brand was created for you)",
      href: "/settings/brands",
    },
    { done: (setup.data?.members.length ?? 0) > 1, label: "Invite your team", href: "/settings/members" },
    { done: me.mfa_enabled, label: "Turn on two-step verification", href: "/settings/security" },
    ...(canKeys
      ? [
          {
            done: (setup.data?.keys?.length ?? 0) > 0,
            label: "Create an API key for your integrations",
            href: "/settings/api-keys",
          },
        ]
      : []),
  ];
  const setupDone = setup.data !== null && steps.every((s) => s.done);

  return (
    <>
      <PageHeader
        title={`Welcome, ${me.name}`}
        description={`What needs you in ${organization.display_name} today.`}
      />

      <section className="section" aria-labelledby="attention-heading">
        <h2 id="attention-heading">Needs attention</h2>
        {attention.error ? (
          <ErrorAlert error={attention.error} />
        ) : !attention.data ? (
          <p className="small">Loading…</p>
        ) : attention.data.length === 0 ? (
          <p className="muted">Nothing needs your attention right now.</p>
        ) : (
          <ul className="attention" aria-label="Needs attention">
            {attention.data.map((a) => (
              <li key={a.key} data-rule={a.rule}>
                <Badge kind={SEVERITY[a.severity].kind}>{SEVERITY[a.severity].label}</Badge>
                <div>
                  <strong>{a.title}</strong>
                  <p className="small">{a.detail}</p>
                </div>
                <Link className="btn btn-sm" href={a.action.href}>
                  {a.action.label}
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="section" aria-labelledby="numbers-heading">
        <div className="home-bar">
          <h2 id="numbers-heading">Your numbers</h2>
          <label>
            Period{" "}
            <select value={days} onChange={(e) => setDays(Number(e.target.value) as 7 | 30 | 90)}>
              <option value={7}>Last 7 days</option>
              <option value={30}>Last 30 days</option>
              <option value={90}>Last 90 days</option>
            </select>
          </label>
        </div>
        {kpis.error ? (
          <ErrorAlert error={kpis.error} />
        ) : !kpis.data ? (
          <p className="small">Loading…</p>
        ) : kpis.data.kpis.length === 0 ? (
          <p className="muted">Your role does not include contacts or reports.</p>
        ) : (
          <dl className="kpis">
            {kpis.data.kpis.map((k) => (
              <div key={k.key} title={k.definition}>
                <dt>{k.label}</dt>
                {k.available ? (
                  <>
                    <dd>
                      <strong data-testid={`kpi-${k.key}`}>{formatKpi(k, k.value)}</strong>
                    </dd>
                    {change(k) && <dd className="small">{change(k)}</dd>}
                  </>
                ) : (
                  <dd className="small muted">{k.definition}</dd>
                )}
              </div>
            ))}
          </dl>
        )}
      </section>

      {canCampaigns && (
        <section className="section" aria-labelledby="upcoming-heading">
          <h2 id="upcoming-heading">Coming up</h2>
          {upcoming.error ? (
            <ErrorAlert error={upcoming.error} />
          ) : !upcoming.data ? (
            <p className="small">Loading…</p>
          ) : (
            <>
              <h3>Scheduled campaigns</h3>
              {upcoming.data.scheduled.length === 0 ? (
                <p className="muted">
                  No campaigns are scheduled. <Link href="/campaigns">Go to campaigns</Link>
                </p>
              ) : (
                <table aria-label="Scheduled campaigns">
                  <thead>
                    <tr>
                      <th>Campaign</th>
                      <th>Brand</th>
                      <th>Sends</th>
                    </tr>
                  </thead>
                  <tbody>
                    {upcoming.data.scheduled.map((c) => (
                      <tr key={c.id}>
                        <td>
                          <Link href={`/campaigns/${c.id}`}>{c.name}</Link>
                        </td>
                        <td>{c.brand_name}</td>
                        <td>
                          <DateTime value={c.scheduled_at} timeZone={tz} />
                          {c.send_time === "contact_local" && (
                            <span className="small"> in each contact&apos;s time zone</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
              <h3>Waiting for review</h3>
              {upcoming.data.in_review.length === 0 ? (
                <p className="muted">No campaigns are waiting for review.</p>
              ) : (
                <table aria-label="Waiting for review">
                  <thead>
                    <tr>
                      <th>Campaign</th>
                      <th>Brand</th>
                      <th>Submitted</th>
                    </tr>
                  </thead>
                  <tbody>
                    {upcoming.data.in_review.map((c) => (
                      <tr key={c.id}>
                        <td>
                          <Link href={`/campaigns/${c.id}`}>{c.name}</Link>
                        </td>
                        <td>{c.brand_name}</td>
                        <td>
                          <DateTime value={c.updated_at} timeZone={tz} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
              <p className="small muted">
                Journeys and social posts will be listed here once they are available.
              </p>
            </>
          )}
        </section>
      )}

      {!setupDone && (
        <section className="section" aria-labelledby="setup-heading">
          <h2 id="setup-heading">Get set up</h2>
          <ul className="checklist">
            {steps.map((s) => (
              <li key={s.label}>
                {s.done ? <Badge kind="success">Done</Badge> : <Badge>To do</Badge>}
                <Link href={s.href}>{s.label}</Link>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
