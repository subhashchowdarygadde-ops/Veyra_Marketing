"use client";

import Link from "next/link";
import { useState } from "react";
import { Badge, EmptyState, ErrorAlert, PageHeader } from "@/components/ui";
import {
  get,
  type AnalyticsOverview,
  type Brand,
  type EmailTotals,
  type HealthStatus,
  type MarketingHealth,
  type RevenueReport,
  type SourcePerformance,
} from "@/lib/api";
import { useLoad } from "@/lib/use-async";

const pct = (n: number, d: number) => (d > 0 ? `${((n / d) * 100).toFixed(1)}%` : "—");
const STATUS: Record<HealthStatus, { label: string; kind?: "success" | "warning" | "danger" }> = {
  good: { label: "Good", kind: "success" },
  watch: { label: "Watch", kind: "warning" },
  poor: { label: "Poor", kind: "danger" },
  not_enough_data: { label: "Not enough data" },
};

const METRICS: { key: keyof EmailTotals; label: string; rateOf?: keyof EmailTotals }[] = [
  { key: "sent", label: "Sent" },
  { key: "delivered", label: "Delivered", rateOf: "sent" },
  { key: "opened", label: "Opened", rateOf: "delivered" },
  { key: "clicked", label: "Clicked", rateOf: "delivered" },
  { key: "unsubscribed", label: "Unsubscribed", rateOf: "delivered" },
  { key: "bounced", label: "Bounced", rateOf: "sent" },
  { key: "complained", label: "Spam complaints", rateOf: "delivered" },
];

/** Analytics (Phase 7): email performance by period, campaign and journey, and marketing health. */
export default function AnalyticsPage() {
  const [days, setDays] = useState<7 | 30 | 90>(30);
  const [brandId, setBrandId] = useState("");
  const brands = useLoad(() => get<Brand[]>("/brands"));
  const overview = useLoad(
    () => get<AnalyticsOverview>(`/analytics/overview?days=${days}${brandId ? `&brand_id=${brandId}` : ""}`),
    [days, brandId],
  );
  const health = useLoad(() => get<MarketingHealth>("/analytics/health"));
  const revenue = useLoad(() => get<RevenueReport>(`/analytics/revenue?days=${days}`), [days]);
  const o = overview.data;

  return (
    <>
      <PageHeader
        title="Analytics"
        description="Marketing email across campaigns and journeys, and how healthy your program is."
      />
      <section className="section" aria-labelledby="health-heading">
        <h2 id="health-heading">
          Marketing health{" "}
          {health.data && (
            <span className="small muted" data-testid="health-score">
              {health.data.score === null ? "· not enough data yet" : `· score ${health.data.score} / 100`}
            </span>
          )}
        </h2>
        <p className="small muted">The last 30 days. Signs need at least 100 emails sent to be rated.</p>
        <ErrorAlert error={health.error} />
        {health.data && (
          <table className="table" aria-label="Health signs">
            <thead>
              <tr>
                <th>Sign</th>
                <th>Now</th>
                <th>Target</th>
                <th>Status</th>
                <th>What helps</th>
              </tr>
            </thead>
            <tbody>
              {health.data.signs.map((s) => (
                <tr key={s.key}>
                  <td>{s.label}</td>
                  <td>
                    {s.value === null
                      ? "—"
                      : s.key === "authentication"
                        ? `${s.value} verified`
                        : `${(s.value * 100).toFixed(s.value < 0.01 ? 2 : 1)}%`}
                  </td>
                  <td className="small">{s.target}</td>
                  <td>
                    <Badge kind={STATUS[s.status].kind}>{STATUS[s.status].label}</Badge>
                  </td>
                  <td className="small">
                    {s.status === "good" || s.status === "not_enough_data" ? "" : s.advice}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <section className="section" aria-labelledby="email-heading">
        <div className="row" style={{ justifyContent: "space-between" }}>
          <h2 id="email-heading" style={{ margin: 0 }}>
            Email performance
          </h2>
          <div className="row">
            <select
              aria-label="Period"
              value={days}
              onChange={(e) => setDays(Number(e.target.value) as 7 | 30 | 90)}
            >
              <option value={7}>Last 7 days</option>
              <option value={30}>Last 30 days</option>
              <option value={90}>Last 90 days</option>
            </select>
            {(brands.data?.length ?? 0) > 1 && (
              <select aria-label="Brand" value={brandId} onChange={(e) => setBrandId(e.target.value)}>
                <option value="">All brands</option>
                {brands.data?.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </select>
            )}
          </div>
        </div>
        <ErrorAlert error={overview.error} />
        {!o ? (
          !overview.error && <p className="small">Loading…</p>
        ) : (
          <>
            <dl className="kpis">
              {METRICS.map((m) => {
                const now = o.email.current[m.key];
                const before = o.email.previous[m.key];
                return (
                  <div key={m.key} title={o.definitions[m.key]}>
                    <dt>{m.label}</dt>
                    <dd>
                      <strong data-testid={`metric-${m.key}`}>{now.toLocaleString()}</strong>
                      {m.rateOf && (
                        <span className="small muted"> · {pct(now, o.email.current[m.rateOf])}</span>
                      )}
                    </dd>
                    <dd className="small">
                      {before === now
                        ? "Same as"
                        : now > before
                          ? `Up ${now - before} from`
                          : `Down ${before - now} from`}{" "}
                      the {days} days before
                    </dd>
                  </div>
                );
              })}
            </dl>
            <p className="small muted">
              Days are counted in {o.period.time_zone}. Hover a number to see what it counts.
            </p>
            <SourceTable title="Campaigns" rows={o.campaigns} link={(id) => `/campaigns/${id}`} />
            <SourceTable title="Journeys" rows={o.journeys} link={(id) => `/journeys/${id}`} />
          </>
        )}
      </section>

      <section className="section" aria-labelledby="revenue-heading">
        <h2 id="revenue-heading">Conversions and revenue</h2>
        <p className="small muted">
          Outcomes such as won deals or orders that another system sends to VEYRA (
          <code>POST /api/v1/conversions</code> with an API key that may record conversions). Each is credited
          to the campaign or journey email the contact clicked first and last in the{" "}
          {revenue.data?.window_days ?? 30} days before.
        </p>
        <ErrorAlert error={revenue.error} />
        {revenue.data &&
          (revenue.data.conversions === 0 ? (
            <EmptyState title="No conversions in this period">
              Connect VEYRA Sales or your shop under{" "}
              <Link href="/settings/api-keys">Settings › API keys</Link>.
            </EmptyState>
          ) : (
            <>
              <dl className="kpis">
                <div>
                  <dt>Conversions</dt>
                  <dd>
                    <strong data-testid="revenue-conversions">{revenue.data.conversions}</strong>
                  </dd>
                </div>
                <div>
                  <dt>Credited to email</dt>
                  <dd>
                    <strong>{pct(revenue.data.attributed, revenue.data.conversions)}</strong>
                  </dd>
                </div>
                {revenue.data.values.map((v) => (
                  <div key={v.currency}>
                    <dt>Value ({v.currency})</dt>
                    <dd>
                      <strong>{money(v.value, v.currency)}</strong>
                    </dd>
                  </div>
                ))}
              </dl>
              <CreditTable title="Last touch" rows={revenue.data.last_touch} />
              <CreditTable title="First touch" rows={revenue.data.first_touch} />
            </>
          ))}
      </section>
    </>
  );
}

const money = (value: string, currency: string) =>
  new Intl.NumberFormat(undefined, { style: "currency", currency }).format(Number(value));

function CreditTable({ title, rows }: { title: string; rows: RevenueReport["last_touch"] }) {
  return (
    <>
      <h3>{title}</h3>
      {rows.length === 0 ? (
        <p className="small muted">No conversion was credited to an email in this period.</p>
      ) : (
        <table className="table" aria-label={title}>
          <thead>
            <tr>
              <th>Campaign or journey</th>
              <th>Conversions</th>
              <th>Value</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={`${r.source_type}:${r.id}`}>
                <td>
                  {r.name === "Deleted" ? (
                    <span className="muted">Deleted</span>
                  ) : (
                    <Link href={`/${r.source_type === "campaign" ? "campaigns" : "journeys"}/${r.id}`}>
                      {r.name}
                    </Link>
                  )}
                </td>
                <td>{r.conversions}</td>
                <td>{r.values.map((v) => money(v.value, v.currency)).join(" · ") || "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  );
}

function SourceTable({
  title,
  rows,
  link,
}: {
  title: string;
  rows: SourcePerformance[];
  link: (id: string) => string;
}) {
  return (
    <>
      <h3>{title}</h3>
      {rows.length === 0 ? (
        <EmptyState title={`No ${title.toLowerCase()} sent in this period`} />
      ) : (
        <table className="table" aria-label={title}>
          <thead>
            <tr>
              <th>Name</th>
              <th>Sent</th>
              <th>Delivered</th>
              <th>Opened</th>
              <th>Clicked</th>
              <th>Unsubscribed</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <td>
                  {r.name === "Deleted" ? (
                    <span className="muted">Deleted</span>
                  ) : (
                    <Link href={link(r.id)}>{r.name}</Link>
                  )}
                </td>
                <td>{r.sent.toLocaleString()}</td>
                <td>{pct(r.delivered, r.sent)}</td>
                <td>{pct(r.opened, r.delivered)}</td>
                <td>{pct(r.clicked, r.delivered)}</td>
                <td>{pct(r.unsubscribed, r.delivered)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  );
}
