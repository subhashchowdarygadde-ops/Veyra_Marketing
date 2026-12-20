"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { CampaignStatusBadge } from "@/components/campaign-status";
import { DateTime, ErrorAlert, PageHeader } from "@/components/ui";
import { get, type CampaignReport, type MetricDefinition } from "@/lib/api";
import { useSession } from "@/lib/session";
import { useLoad } from "@/lib/use-async";

const pct = (n: number | null) => (n === null ? "—" : `${(n * 100).toFixed(n > 0 && n < 0.01 ? 2 : 1)}%`);
const num = (n: number | null | undefined) => (n === null || n === undefined ? "—" : n.toLocaleString());

/** What a metric means, shown under its number and as its tooltip (the metric catalogue). */
function explain(m: MetricDefinition | undefined) {
  if (!m) return undefined;
  return m.caveat ? `${m.formula}. ${m.caveat}.` : `${m.formula}.`;
}

function Stat({
  id,
  value,
  report,
  rate,
}: {
  id: string;
  value: string;
  report: CampaignReport;
  rate?: string;
}) {
  const m = report.metrics[id];
  return (
    <div title={explain(m)}>
      <dt>{m?.label ?? id}</dt>
      <dd data-testid={`metric-${id}`}>{value}</dd>
      {rate && (
        <dd className="small" title={explain(report.metrics[rate])}>
          {report.metrics[rate]?.label}: {pct(report.rates[rate] ?? null)}
        </dd>
      )}
    </div>
  );
}

/** Campaign report (ANL-01, ANL-02): delivery and engagement, by day, recipient domain and link. */
export default function CampaignReportPage() {
  const { id } = useParams<{ id: string }>();
  const { organization } = useSession();
  const tz = organization.time_zone;
  const loaded = useLoad(() => get<CampaignReport>(`/campaigns/${id}/report`), [id]);
  const r = loaded.data;
  if (loaded.error) return <ErrorAlert error={loaded.error} />;
  if (!r) return <p className="small">Loading…</p>;
  const c = r.counts;
  const notStarted = r.counts.recipients === null;

  return (
    <>
      <p>
        <Link href={`/campaigns/${r.campaign.id}`}>← Back to the campaign</Link>
      </p>
      <PageHeader
        title={`Report: ${r.campaign.name}`}
        description={`“${r.campaign.subject}”`}
        actions={
          <a className="btn" href={`/api/v1/campaigns/${r.campaign.id}/report.csv`}>
            Download CSV
          </a>
        }
      />
      <p className="row">
        <CampaignStatusBadge
          campaign={{ status: r.campaign.status, archived_at: null, approval_status: null }}
        />
        {r.campaign.sending_started_at && (
          <span className="small">
            Started <DateTime value={r.campaign.sending_started_at} timeZone={tz} />
            {r.campaign.finished_at && (
              <>
                {" "}
                · finished <DateTime value={r.campaign.finished_at} timeZone={tz} />
              </>
            )}
          </span>
        )}
        <span className="small">
          Numbers as of <DateTime value={r.computed_at} timeZone={tz} />. Hover over a number to see how it is
          counted.
        </span>
      </p>

      {notStarted ? (
        <section className="section">
          <p>This campaign has not started sending, so there is nothing to report yet.</p>
        </section>
      ) : (
        <>
          <section className="section" aria-label="Delivery">
            <h2>Delivery</h2>
            <dl className="stats">
              <Stat id="recipients" value={num(c.recipients)} report={r} />
              <Stat id="sent" value={num(c.sent)} report={r} />
              <Stat id="delivered" value={num(c.delivered)} report={r} rate="delivery_rate" />
              <Stat
                id="bounced_hard"
                value={`${num(c.bounced_hard)} hard · ${num(c.bounced_soft)} soft`}
                report={r}
                rate="bounce_rate"
              />
              <Stat id="complained" value={num(c.complained)} report={r} rate="complaint_rate" />
              <Stat id="unsubscribed" value={num(c.unsubscribed)} report={r} rate="unsubscribe_rate" />
            </dl>
            {(c.rejected ?? 0) + (c.failed ?? 0) > 0 && (
              <p className="small">
                {num(c.rejected)} not sent (suppressed, test-mode allow-list or policy) and {num(c.failed)}{" "}
                failed.
              </p>
            )}
            {c.excluded ? (
              <details>
                <summary>
                  {num(c.excluded)} left out of the audience before sending (
                  {r.metrics.excluded?.formula.toLowerCase()})
                </summary>
                <ul>
                  {Object.entries(r.exclusions).map(([k, n]) => (
                    <li key={k}>
                      {r.exclusion_labels[k] ?? k}: {num(n)}
                    </li>
                  ))}
                </ul>
              </details>
            ) : null}
          </section>

          <section className="section" aria-label="Engagement">
            <h2>Engagement</h2>
            <dl className="stats">
              {r.campaign.track_opens ? (
                <Stat id="opened" value={num(c.opened)} report={r} rate="open_rate" />
              ) : (
                <div>
                  <dt>Opened</dt>
                  <dd className="small">Open tracking was off</dd>
                </div>
              )}
              {r.campaign.track_clicks ? (
                <>
                  <Stat id="clicked" value={num(c.clicked)} report={r} rate="click_rate" />
                  <Stat id="clicks" value={num(c.clicks)} report={r} />
                  {r.campaign.track_opens && (
                    <Stat
                      id="click_to_open_rate"
                      value={pct(r.rates.click_to_open_rate ?? null)}
                      report={r}
                    />
                  )}
                </>
              ) : (
                <div>
                  <dt>Clicked</dt>
                  <dd className="small">Click tracking was off</dd>
                </div>
              )}
            </dl>
            <p className="small">
              Conversions appear here once goals can be tracked (journeys and website tracking).
            </p>
          </section>

          {r.by_day.length > 0 && (
            <section className="section" aria-label="By day">
              <h2>By day ({tz})</h2>
              <table className="table">
                <thead>
                  <tr>
                    <th>Day</th>
                    <th>Delivered</th>
                    <th>Bounced</th>
                    {r.campaign.track_opens && <th>First opens</th>}
                    {r.campaign.track_clicks && <th>First clicks</th>}
                  </tr>
                </thead>
                <tbody>
                  {r.by_day.map((d) => (
                    <tr key={d.day}>
                      <td>{d.day}</td>
                      <td>{num(d.delivered)}</td>
                      <td>{num(d.bounced)}</td>
                      {r.campaign.track_opens && <td>{num(d.opened)}</td>}
                      {r.campaign.track_clicks && <td>{num(d.clicked)}</td>}
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          )}

          {r.ab && <AbSection ab={r.ab} />}

          {r.campaign.track_clicks && (
            <section className="section" aria-label="Links">
              <h2>Links</h2>
              {r.by_link.length === 0 ? (
                <p className="small">The email had no tracked links.</p>
              ) : (
                <table className="table">
                  <thead>
                    <tr>
                      <th>Link</th>
                      <th title={explain(r.metrics.clicked)}>Clicked</th>
                      <th title={explain(r.metrics.clicks)}>Total clicks</th>
                    </tr>
                  </thead>
                  <tbody>
                    {r.by_link.map((l) => (
                      <tr key={l.link_id}>
                        <td style={{ wordBreak: "break-all" }}>{l.url}</td>
                        <td>{num(l.clicked)}</td>
                        <td>{num(l.clicks)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </section>
          )}

          {r.by_domain.length > 0 && (
            <section className="section" aria-label="Recipient domains">
              <h2>Recipient domains</h2>
              <table className="table">
                <thead>
                  <tr>
                    <th>Domain</th>
                    <th>Sent</th>
                    <th>Delivered</th>
                    <th>Bounced</th>
                    <th>Complaints</th>
                    {r.campaign.track_opens && <th>Opened</th>}
                    {r.campaign.track_clicks && <th>Clicked</th>}
                  </tr>
                </thead>
                <tbody>
                  {r.by_domain.map((d) => (
                    <tr key={d.domain}>
                      <td>{d.domain}</td>
                      <td>{num(d.accepted)}</td>
                      <td>{num(d.delivered)}</td>
                      <td>{num(d.bounced)}</td>
                      <td>{num(d.complained)}</td>
                      {r.campaign.track_opens && <td>{num(d.opened)}</td>}
                      {r.campaign.track_clicks && <td>{num(d.clicked)}</td>}
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          )}
        </>
      )}
    </>
  );
}

function AbSection({ ab }: { ab: NonNullable<CampaignReport["ab"]> }) {
  const stats = ab.live ?? (ab.result?.a && ab.result?.b ? { a: ab.result.a, b: ab.result.b } : null);
  const what = ab.test.metric === "opens" ? "Open rate" : "Click rate";
  return (
    <section className="section" aria-label="Subject line test">
      <h2>Subject line test</h2>
      <p>
        {ab.winner ? (
          <>
            Winner: <strong>subject {ab.winner.toUpperCase()}</strong>, sent to everyone else
            {ab.decided_at && (
              <>
                {" "}
                on <DateTime value={ab.decided_at} />
              </>
            )}
            . {ab.result?.reason}
          </>
        ) : ab.result?.reason ? (
          ab.result.reason
        ) : ab.decide_at ? (
          <>
            Testing: the winner is chosen on <DateTime value={ab.decide_at} /> by {what.toLowerCase()}.
          </>
        ) : (
          <>
            {ab.test.test_percent}% of the audience gets a test subject; the winner by {what.toLowerCase()}{" "}
            goes to the rest after {ab.test.wait_hours} hours.
          </>
        )}
      </p>
      {stats && (
        <table className="table">
          <thead>
            <tr>
              <th>Subject</th>
              <th>Sent</th>
              <th>Delivered</th>
              <th>{ab.test.metric === "opens" ? "Opened" : "Clicked"}</th>
              <th>{what}</th>
            </tr>
          </thead>
          <tbody>
            {(["a", "b"] as const).map((v) => (
              <tr key={v}>
                <td>
                  {v.toUpperCase()}: {v === "a" ? ab.subject_a : ab.test.subject_b}
                  {ab.winner === v ? " (winner)" : ""}
                </td>
                <td>{num(stats[v].sent)}</td>
                <td>{num(stats[v].delivered)}</td>
                <td>{num(ab.test.metric === "opens" ? stats[v].opened : stats[v].clicked)}</td>
                <td>{pct(stats[v].rate)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
