"use client";

import { useEffect, useState, type FormEvent } from "react";
import { SendingModeNotice } from "@/components/sending-mode";
import { DateTime, ErrorAlert, Field, Notice, PageHeader } from "@/components/ui";
import { ApiError, get, put, type SendingPolicy } from "@/lib/api";
import { useSession } from "@/lib/session";
import { useAction, useLoad } from "@/lib/use-async";

const pct = (n: number) => `${(n * 100).toFixed(2)}%`;

export default function SendingPolicyPage() {
  const { permissions, allBrands } = useSession();
  const canManage = permissions.has("channels.manage") && allBrands;
  const policy = useLoad(() => get<SendingPolicy>("/sending/policy"));
  const save = useAction();
  const [capOn, setCapOn] = useState(true);
  const [count, setCount] = useState(3);
  const [days, setDays] = useState(7);
  const [quietOn, setQuietOn] = useState(false);
  const [start, setStart] = useState("21:00");
  const [end, setEnd] = useState("08:00");
  const [rateOn, setRateOn] = useState(false);
  const [perHour, setPerHour] = useState(10000);
  const [saved, setSaved] = useState(false);
  const fields = save.error instanceof ApiError ? save.error.fieldErrors() : {};

  useEffect(() => {
    const p = policy.data;
    if (!p) return;
    setCapOn(p.frequency_cap_count !== null);
    setCount(p.frequency_cap_count ?? 3);
    setDays(p.frequency_cap_days);
    setQuietOn(p.quiet_hours_start !== null);
    setStart(p.quiet_hours_start ?? "21:00");
    setEnd(p.quiet_hours_end ?? "08:00");
    setRateOn(p.max_per_hour !== null);
    setPerHour(p.max_per_hour ?? 10000);
  }, [policy.data]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setSaved(false);
    const p = await save.run(() =>
      put<SendingPolicy>("/sending/policy", {
        frequency_cap_count: capOn ? count : null,
        frequency_cap_days: days,
        quiet_hours_start: quietOn ? start : null,
        quiet_hours_end: quietOn ? end : null,
        max_per_hour: rateOn ? perHour : null,
      }),
    );
    if (p) {
      setSaved(true);
      await policy.reload();
    }
  }

  const p = policy.data;
  return (
    <>
      <PageHeader
        title="Sending policy"
        description="Limits for marketing emails: how often one contact may receive them, and when they wait. Test and transactional emails are not limited."
      />
      <SendingModeNotice />
      <ErrorAlert error={policy.error ?? save.error} />
      {p?.paused_at && (
        <div className="alert alert-error" role="alert" data-testid="sending-paused">
          <strong>Marketing sending is paused</strong> since <DateTime value={p.paused_at} />:{" "}
          {p.pause_reason}. Remove the addresses that caused it, then contact support to review and resume
          sending.
        </div>
      )}
      {p && (
        <section className="section" aria-label="Sending reputation">
          <h2>Last {p.reputation.window_days} days</h2>
          <div className="kpis">
            <div>
              <span className="small muted">Accepted by the provider</span>
              <strong>{p.reputation.accepted}</strong>
            </div>
            <div>
              <span className="small muted">Delivered</span>
              <strong>{p.reputation.delivered}</strong>
            </div>
            <div>
              <span className="small muted">
                Hard bounces (pause above {pct(p.reputation.limits.bounce_rate)})
              </span>
              <strong data-testid="bounce-rate">
                {p.reputation.bounced_hard} · {pct(p.reputation.bounce_rate)}
              </strong>
            </div>
            <div>
              <span className="small muted">
                Complaints (pause above {pct(p.reputation.limits.complaint_rate)})
              </span>
              <strong>
                {p.reputation.complained} · {pct(p.reputation.complaint_rate)}
              </strong>
            </div>
          </div>
          <p className="small muted">
            Rates count once at least 100 emails were accepted in the period. Hard bounces and complaints are
            added to suppressions at once.
          </p>
        </section>
      )}
      {p && (
        <section className="section" aria-label="Daily sending limit">
          <h2>Daily sending limit</h2>
          <p>
            Your organization can send{" "}
            <strong data-testid="daily-limit">{p.send_tier.daily_limit.toLocaleString()}</strong> marketing
            emails in any 24 hours (level {p.send_tier.tier + 1} of {p.send_tier.tiers.length}).
          </p>
          <p className="small muted">
            Every organization starts at {p.send_tier.tiers[0]!.toLocaleString()} a day. The limit rises by
            itself, at most once every 3 days, after 7 days with at least twice today&apos;s limit sent and
            hard bounces under {pct(0.02)} and complaints under {pct(0.001)}; it falls when they reach those
            rates. Campaigns over the limit carry on by themselves as it frees up. For a higher limit, contact
            support.
          </p>
          {p.send_tier.reason && (
            <p className="small">
              Last change <DateTime value={p.send_tier.changed_at} />: {p.send_tier.reason}
            </p>
          )}
        </section>
      )}
      {p && (
        <form className="section" onSubmit={submit} aria-label="Sending limits">
          <h2>Frequency cap</h2>
          <label className="row">
            <input
              type="checkbox"
              checked={capOn}
              disabled={!canManage}
              onChange={(e) => setCapOn(e.target.checked)}
            />
            Limit marketing emails per contact
          </label>
          {capOn && (
            <div className="row" style={{ alignItems: "flex-start" }}>
              <Field label="At most" name="cap-count" error={fields.frequency_cap_count}>
                <input
                  id="cap-count"
                  type="number"
                  min={1}
                  max={100}
                  value={count}
                  disabled={!canManage}
                  onChange={(e) => setCount(Number(e.target.value))}
                />
              </Field>
              <Field label="Emails in (days)" name="cap-days" error={fields.frequency_cap_days}>
                <input
                  id="cap-days"
                  type="number"
                  min={1}
                  max={90}
                  value={days}
                  disabled={!canManage}
                  onChange={(e) => setDays(Number(e.target.value))}
                />
              </Field>
            </div>
          )}
          <h2>Quiet hours</h2>
          <label className="row">
            <input
              type="checkbox"
              checked={quietOn}
              disabled={!canManage}
              onChange={(e) => setQuietOn(e.target.checked)}
            />
            Hold marketing emails during quiet hours, in each contact&apos;s time zone (or the
            organization&apos;s)
          </label>
          {quietOn && (
            <div className="row" style={{ alignItems: "flex-start" }}>
              <Field label="From" name="quiet-start" error={fields.quiet_hours_start}>
                <input
                  id="quiet-start"
                  type="time"
                  value={start}
                  disabled={!canManage}
                  onChange={(e) => setStart(e.target.value)}
                />
              </Field>
              <Field label="Until" name="quiet-end" error={fields.quiet_hours_end}>
                <input
                  id="quiet-end"
                  type="time"
                  value={end}
                  disabled={!canManage}
                  onChange={(e) => setEnd(e.target.value)}
                />
              </Field>
            </div>
          )}
          <h2>Sending rate</h2>
          <label className="row">
            <input
              type="checkbox"
              checked={rateOn}
              disabled={!canManage}
              onChange={(e) => setRateOn(e.target.checked)}
            />
            Limit how many campaign emails go out each hour (useful while a new domain warms up)
          </label>
          {rateOn && (
            <Field label="Emails an hour (100 to 1,000,000)" name="max-per-hour" error={fields.max_per_hour}>
              <input
                id="max-per-hour"
                type="number"
                min={100}
                max={1000000}
                value={perHour}
                disabled={!canManage}
                onChange={(e) => setPerHour(Number(e.target.value))}
              />
            </Field>
          )}
          {saved && <Notice>Sending policy saved.</Notice>}
          {canManage && (
            <button className="btn btn-primary" type="submit" disabled={save.pending}>
              Save sending policy
            </button>
          )}
        </form>
      )}
    </>
  );
}
