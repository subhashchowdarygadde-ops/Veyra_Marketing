"use client";

import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";
import { CampaignStatusBadge } from "@/components/campaign-status";
import { SendingModeNotice } from "@/components/sending-mode";
import { DateTime, ErrorAlert, Field, Notice, PageHeader } from "@/components/ui";
import {
  ApiError,
  get,
  patch,
  post,
  type Campaign,
  type CampaignAbTest,
  type CampaignAudience,
  type CampaignReadiness,
  type CampaignRecipient,
  type ContactList,
  type LinkCheckResult,
  type Segment,
  type SenderIdentity,
  type TestSendResult,
} from "@/lib/api";
import { useSession } from "@/lib/session";
import { useAction, useLoad } from "@/lib/use-async";
import { isoToZoned, zonedToIso } from "@/lib/zoned-time";

type Source = { id: string; name: string; kind: "list" | "segment"; note?: string };

const STEP_LABEL: Record<string, string> = {
  audience: "Audience",
  sender: "Sender",
  subject: "Subject",
  content: "Content",
  tracking: "Tracking",
  schedule: "Schedule",
  review: "Review",
  sending: "Sending",
};

const AB_DEFAULT: CampaignAbTest = { subject_b: "", test_percent: 20, metric: "opens", wait_hours: 4 };

export default function CampaignPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const { permissions, organization, me } = useSession();
  const tz = organization.time_zone;
  const loaded = useLoad(() => get<Campaign>(`/campaigns/${id}`), [id]);
  const readiness = useLoad(() => get<CampaignReadiness>(`/campaigns/${id}/readiness`), [id]);
  const c = loaded.data;
  const editable =
    !!c &&
    !c.archived_at &&
    (c.status === "draft" || c.status === "in_review") &&
    permissions.has("campaigns.write");
  const lists = useLoad(() => get<ContactList[]>("/lists"));
  const segments = useLoad(() => get<Segment[]>("/segments"));
  const senders = useLoad(
    async () => (c ? get<SenderIdentity[]>(`/sender-identities?brand_id=${c.brand_id}`) : []),
    [c?.brand_id],
  );
  const action = useAction();
  const save = useAction();

  // Checklist form state.
  const [name, setName] = useState("");
  const [audience, setAudience] = useState<CampaignAudience>({
    include_lists: [],
    include_segments: [],
    exclude_lists: [],
    exclude_segments: [],
  });
  const [senderId, setSenderId] = useState("");
  const [subject, setSubject] = useState("");
  const [preheader, setPreheader] = useState("");
  const [utmOn, setUtmOn] = useState(false);
  const [utm, setUtm] = useState({ source: "veyra", medium: "email", campaign: "" });
  const [trackClicks, setTrackClicks] = useState(true);
  const [trackOpens, setTrackOpens] = useState(false);
  const [abOn, setAbOn] = useState(false);
  const [ab, setAb] = useState<CampaignAbTest>(AB_DEFAULT);
  const [localTime, setLocalTime] = useState(false);
  const [later, setLater] = useState(false);
  const [when, setWhen] = useState("");
  const [dirty, setDirty] = useState(false);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    if (!c) return;
    setName(c.name);
    setAudience(c.audience);
    setSenderId(c.sender_identity_id ?? "");
    setSubject(c.subject);
    setPreheader(c.preheader);
    setUtmOn(!!c.utm);
    setUtm(
      c.utm ?? {
        source: "veyra",
        medium: "email",
        campaign: c.name
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "-")
          .slice(0, 60),
      },
    );
    setTrackClicks(c.track_clicks);
    setTrackOpens(c.track_opens);
    setAbOn(!!c.ab_test);
    setAb(c.ab_test ?? AB_DEFAULT);
    setLocalTime(c.send_time === "contact_local");
    setLater(!!c.scheduled_at);
    setWhen(c.scheduled_at ? isoToZoned(c.scheduled_at, tz) : "");
    setDirty(false);
  }, [c, tz]);

  const change =
    <T,>(set: (v: T) => void) =>
    (v: T) => {
      set(v);
      setDirty(true);
      setSaved(false);
    };

  async function reloadAll() {
    await Promise.all([loaded.reload(), readiness.reload()]);
  }

  async function onSave(e?: FormEvent) {
    e?.preventDefault();
    if (!c) return;
    const r = await save.run(() =>
      patch<Campaign>(`/campaigns/${c.id}`, {
        name,
        audience,
        sender_identity_id: senderId || null,
        subject,
        preheader,
        utm: utmOn ? utm : null,
        track_clicks: trackClicks,
        track_opens: trackOpens,
        ab_test: abOn ? ab : null,
        send_time: later && localTime ? "contact_local" : "organization",
        scheduled_at: later && when ? zonedToIso(when, tz) : null,
        version: c.version,
      }),
    );
    if (r) {
      setSaved(true);
      await reloadAll();
    }
  }

  async function run(path: string, body?: unknown) {
    const r = await action.run(() => post<Campaign>(`/campaigns/${id}/${path}`, body ?? {}));
    if (r) await reloadAll();
    return r;
  }

  if (loaded.error) return <ErrorAlert error={loaded.error} />;
  if (!c) return <p className="small">Loading…</p>;
  const fields = save.error instanceof ApiError ? save.error.fieldErrors() : {};
  const brandSources = (s: { brand_id: string | null; archived_at: string | null }) =>
    !s.archived_at && (s.brand_id === null || s.brand_id === c.brand_id);
  const sources: Source[] = [
    ...(lists.data ?? []).filter(brandSources).map((l) => ({
      id: l.id,
      name: l.name,
      kind: "list" as const,
      note: `${l.member_count} members`,
    })),
    ...(segments.data ?? []).filter(brandSources).map((s) => ({
      id: s.id,
      name: s.name,
      kind: "segment" as const,
      note: `${s.member_count} members`,
    })),
  ];
  const stale = save.error instanceof ApiError && save.error.status === 409;

  return (
    <>
      <PageHeader
        title={c.name}
        description={c.objective ?? undefined}
        actions={
          <>
            <CampaignStatusBadge campaign={c} />
            {permissions.has("campaigns.write") && (
              <button
                className="btn"
                disabled={action.pending}
                onClick={() =>
                  void action
                    .run(() => post<Campaign>(`/campaigns/${c.id}/duplicate`))
                    .then((d) => d && router.push(`/campaigns/${d.id}`))
                }
              >
                Duplicate
              </button>
            )}
            {permissions.has("campaigns.write") &&
              ["draft", "completed", "cancelled", "failed"].includes(c.status) && (
                <button
                  className="btn btn-ghost"
                  disabled={action.pending}
                  onClick={() => void run(c.archived_at ? "restore" : "archive")}
                >
                  {c.archived_at ? "Restore" : "Archive"}
                </button>
              )}
          </>
        }
      />
      <p className="small">
        <Link href="/campaigns">← All campaigns</Link>
      </p>
      <SendingModeNotice />
      <ErrorAlert error={action.error} />
      {c.status_reason &&
        (c.status === "paused" ||
          c.status === "failed" ||
          c.status === "completed" ||
          (c.status === "sending" && !!c.ab_test && !c.ab_winner)) && (
          <Notice kind={c.status === "failed" ? "warning" : "info"}>{c.status_reason}</Notice>
        )}

      {editable ? (
        <form className="section" onSubmit={(e) => void onSave(e)} aria-label="Campaign checklist" noValidate>
          <h2>Checklist</h2>
          {stale ? (
            <div className="alert alert-error" role="alert">
              Someone else changed this campaign.{" "}
              <button type="button" className="link-button" onClick={() => void reloadAll()}>
                Reload their version
              </button>
            </div>
          ) : (
            <ErrorAlert error={save.error} />
          )}
          {saved && !dirty && <Notice>Saved.</Notice>}
          {c.status === "in_review" && (
            <Notice kind="info">
              Saving a change returns the campaign to draft: it needs approval again.
            </Notice>
          )}
          <Field label="Campaign name" name="c-name" error={fields.name}>
            <input
              id="c-name"
              value={name}
              maxLength={120}
              onChange={(e) => change(setName)(e.target.value)}
            />
          </Field>

          <fieldset className="fieldset">
            <legend>1. Audience</legend>
            {fields.audience && (
              <p className="error" role="alert">
                {fields.audience}
              </p>
            )}
            <AudiencePicker
              label="Send to"
              sources={sources}
              lists={audience.include_lists}
              segments={audience.include_segments}
              onChange={(l, s) => change(setAudience)({ ...audience, include_lists: l, include_segments: s })}
            />
            <AudiencePicker
              label="Leave out"
              sources={sources}
              lists={audience.exclude_lists}
              segments={audience.exclude_segments}
              onChange={(l, s) => change(setAudience)({ ...audience, exclude_lists: l, exclude_segments: s })}
            />
            {sources.length === 0 && (
              <p className="small">
                No lists or segments for this brand yet. Create one in{" "}
                <Link href="/audience/lists">Lists</Link> or <Link href="/audience/segments">Segments</Link>.
              </p>
            )}
          </fieldset>

          <fieldset className="fieldset">
            <legend>2. Sender</legend>
            <Field label="From" name="c-sender" error={fields.sender_identity_id}>
              <select id="c-sender" value={senderId} onChange={(e) => change(setSenderId)(e.target.value)}>
                <option value="">Choose a sender address</option>
                {senders.data
                  ?.filter((s) => !s.archived_at)
                  .map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.from_name} &lt;{s.from_email}&gt;
                      {s.domain_status !== "verified" ? " (domain not verified)" : ""}
                    </option>
                  ))}
              </select>
            </Field>
            {senders.data?.length === 0 && (
              <p className="small">
                Add a sender address in <Link href="/settings/senders">Sender addresses</Link>.
              </p>
            )}
          </fieldset>

          <fieldset className="fieldset">
            <legend>3. Subject and preview text</legend>
            <div className="grid-2">
              <Field
                label="Subject"
                name="c-subject"
                error={fields.subject}
                hint={'Personalize with {{ contact.first_name | default: "there" }}'}
              >
                <input
                  id="c-subject"
                  value={subject}
                  maxLength={200}
                  onChange={(e) => change(setSubject)(e.target.value)}
                />
              </Field>
              <Field
                label="Preview text"
                name="c-preheader"
                error={fields.preheader}
                hint="Shown after the subject in most inboxes."
              >
                <input
                  id="c-preheader"
                  value={preheader}
                  maxLength={200}
                  onChange={(e) => change(setPreheader)(e.target.value)}
                />
              </Field>
            </div>
            <label className="row">
              <input type="checkbox" checked={abOn} onChange={(e) => change(setAbOn)(e.target.checked)} />{" "}
              Test two subject lines: part of the audience gets each, and the winner goes to everyone else
            </label>
            {abOn && (
              <div className="ab-settings">
                <div className="grid-2">
                  <Field label="Subject B" name="c-subject-b" error={fields["ab_test.subject_b"]}>
                    <input
                      id="c-subject-b"
                      value={ab.subject_b}
                      maxLength={200}
                      onChange={(e) => change(setAb)({ ...ab, subject_b: e.target.value })}
                    />
                  </Field>
                  <Field
                    label="Preview text B (optional)"
                    name="c-preheader-b"
                    hint="Left empty, both get the same preview text."
                  >
                    <input
                      id="c-preheader-b"
                      value={ab.preheader_b ?? ""}
                      maxLength={200}
                      onChange={(e) => {
                        const { preheader_b: _drop, ...rest } = ab;
                        change(setAb)(e.target.value ? { ...rest, preheader_b: e.target.value } : rest);
                      }}
                    />
                  </Field>
                </div>
                <div className="row" style={{ alignItems: "flex-start", flexWrap: "wrap" }}>
                  <Field
                    label="Test group size (% of audience)"
                    name="c-ab-percent"
                    error={fields["ab_test.test_percent"]}
                    hint="Half of it gets subject A, half subject B."
                  >
                    <input
                      id="c-ab-percent"
                      type="number"
                      min={10}
                      max={50}
                      value={ab.test_percent}
                      onChange={(e) => change(setAb)({ ...ab, test_percent: Number(e.target.value) })}
                    />
                  </Field>
                  <Field label="Winner by" name="c-ab-metric">
                    <select
                      id="c-ab-metric"
                      value={ab.metric}
                      onChange={(e) =>
                        change(setAb)({ ...ab, metric: e.target.value as CampaignAbTest["metric"] })
                      }
                    >
                      <option value="opens">Open rate</option>
                      <option value="clicks">Click rate</option>
                    </select>
                  </Field>
                  <Field
                    label="Wait before choosing (hours)"
                    name="c-ab-wait"
                    error={fields["ab_test.wait_hours"]}
                  >
                    <input
                      id="c-ab-wait"
                      type="number"
                      min={1}
                      max={72}
                      value={ab.wait_hours}
                      onChange={(e) => change(setAb)({ ...ab, wait_hours: Number(e.target.value) })}
                    />
                  </Field>
                </div>
                <p className="small">
                  Needs at least 100 recipients. On a tie, or without enough delivered emails, subject A is
                  kept.
                </p>
              </div>
            )}
          </fieldset>

          <fieldset className="fieldset">
            <legend>4. Content</legend>
            <p>
              {c.issues.length === 0 ? (
                <span>The email has no problems.</span>
              ) : (
                <span className="error">
                  {c.issues.length === 1 ? "1 problem to fix" : `${c.issues.length} problems to fix`} in the
                  content.
                </span>
              )}{" "}
              <Link className="btn" href={`/campaigns/${c.id}/content`}>
                Edit content
              </Link>
            </p>
          </fieldset>

          <fieldset className="fieldset">
            <legend>5. Tracking</legend>
            <label className="row">
              <input
                type="checkbox"
                checked={trackClicks}
                onChange={(e) => change(setTrackClicks)(e.target.checked)}
              />{" "}
              Track clicks: links go through a tracking address, so you can see who clicked what
            </label>
            <label className="row">
              <input
                type="checkbox"
                checked={trackOpens}
                onChange={(e) => change(setTrackOpens)(e.target.checked)}
              />{" "}
              Track opens with an invisible image. Some mail apps load images without the person opening the
              email, so opens are only a hint.
            </label>
            <label className="row">
              <input type="checkbox" checked={utmOn} onChange={(e) => change(setUtmOn)(e.target.checked)} />{" "}
              Add UTM parameters to links, so web analytics can attribute visits to this campaign
            </label>
            {utmOn && (
              <div className="row" style={{ alignItems: "flex-start", flexWrap: "wrap" }}>
                {(["source", "medium", "campaign"] as const).map((k) => (
                  <Field key={k} label={`utm_${k}`} name={`c-utm-${k}`} error={fields[`utm.${k}`]}>
                    <input
                      id={`c-utm-${k}`}
                      value={utm[k]}
                      maxLength={100}
                      onChange={(e) => change(setUtm)({ ...utm, [k]: e.target.value })}
                    />
                  </Field>
                ))}
              </div>
            )}
          </fieldset>

          <fieldset className="fieldset">
            <legend>6. Schedule</legend>
            <label className="row">
              <input type="radio" name="c-when" checked={!later} onChange={() => change(setLater)(false)} />{" "}
              Send as soon as it is launched
            </label>
            <label className="row">
              <input type="radio" name="c-when" checked={later} onChange={() => change(setLater)(true)} />{" "}
              Send at a set time
            </label>
            {later && (
              <Field label={`Date and time (${tz})`} name="c-schedule" error={fields.scheduled_at}>
                <input
                  id="c-schedule"
                  type="datetime-local"
                  value={when}
                  onChange={(e) => change(setWhen)(e.target.value)}
                />
              </Field>
            )}
            {later && (
              <label className="row">
                <input
                  type="checkbox"
                  checked={localTime}
                  onChange={(e) => change(setLocalTime)(e.target.checked)}
                />{" "}
                Send at this clock time in each contact&apos;s own time zone (contacts without one get {tz}{" "}
                time). Sending starts in the earliest time zone, up to a day before the time shown.
              </label>
            )}
          </fieldset>

          <div className="row">
            <button className="btn btn-primary" disabled={save.pending || !dirty}>
              {save.pending ? "Saving…" : dirty ? "Save" : "Saved"}
            </button>
          </div>
        </form>
      ) : (
        <ProgressPanel
          campaign={c}
          tz={tz}
          onAction={run}
          onRefresh={loaded.reload}
          pending={action.pending}
        />
      )}

      {editable && (
        <>
          <ReadinessPanel readiness={readiness.data} error={readiness.error} dirty={dirty} />
          <LinksPanel campaignId={c.id} disabled={dirty} onChecked={() => void readiness.reload()} />
          <TestPanel campaign={c} defaultTo={me.email} disabled={dirty} onSent={() => void reloadAll()} />
          {c.settings.approval_required && (
            <ReviewPanel campaign={c} myId={me.id} onAction={run} pending={action.pending} />
          )}
          {permissions.has("campaigns.send") && (
            <LaunchPanel
              campaign={c}
              readiness={readiness.data}
              dirty={dirty}
              tz={tz}
              onLaunched={reloadAll}
            />
          )}
        </>
      )}
    </>
  );
}

function AudiencePicker({
  label,
  sources,
  lists,
  segments,
  onChange,
}: {
  label: string;
  sources: Source[];
  lists: string[];
  segments: string[];
  onChange: (lists: string[], segments: string[]) => void;
}) {
  const chosen = new Set([...lists, ...segments]);
  const toggle = (s: Source, on: boolean) => {
    const l = new Set(lists);
    const g = new Set(segments);
    const set = s.kind === "list" ? l : g;
    if (on) set.add(s.id);
    else set.delete(s.id);
    onChange([...l], [...g]);
  };
  return (
    <div className="field" role="group" aria-label={label}>
      <span className="label">{label}</span>
      <ul className="choice-list">
        {sources.map((s) => (
          <li key={`${s.kind}-${s.id}`}>
            <label className="row">
              <input
                type="checkbox"
                checked={chosen.has(s.id)}
                onChange={(e) => toggle(s, e.target.checked)}
              />
              {s.name}{" "}
              <span className="small muted">
                · {s.kind === "list" ? "List" : "Segment"} · {s.note}
              </span>
            </label>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Exclusions({ counts, labels }: { counts: Record<string, number>; labels: Record<string, string> }) {
  const entries = Object.entries(counts).filter(([, n]) => n > 0);
  if (!entries.length) return null;
  return (
    <ul className="small" aria-label="Left out">
      {entries.map(([reason, n]) => (
        <li key={reason}>
          {labels[reason] ?? reason}: {n}
        </li>
      ))}
    </ul>
  );
}

const LINK_RESULT: Record<LinkCheckResult["result"], { label: string; kind: string }> = {
  ok: { label: "Works", kind: "badge-success" },
  broken: { label: "Broken", kind: "badge-danger" },
  unverified: { label: "Not confirmed", kind: "badge-warning" },
};

/** Link reachability (CMP-04): checks every link in the content; broken ones become warnings. */
function LinksPanel({
  campaignId,
  disabled,
  onChecked,
}: {
  campaignId: string;
  disabled: boolean;
  onChecked: () => void;
}) {
  const [links, setLinks] = useState<LinkCheckResult[] | null>(null);
  const check = useAction();
  const run = (fresh: boolean) =>
    void check.run(async () => {
      setLinks(await post<LinkCheckResult[]>(`/campaigns/${campaignId}/check-links`, { fresh }));
      onChecked();
    });
  return (
    <section className="section" aria-label="Links">
      <h2>Links</h2>
      <p className="small muted">
        Checks that every link in the email opens a page. Results are kept for 24 hours. A broken link is a
        warning, not a block.
      </p>
      <ErrorAlert error={check.error} />
      <div className="row">
        <button type="button" className="btn" disabled={disabled || check.pending} onClick={() => run(false)}>
          {check.pending ? "Checking…" : "Check links"}
        </button>
        {links && links.length > 0 && (
          <button
            type="button"
            className="btn"
            disabled={disabled || check.pending}
            onClick={() => run(true)}
          >
            Check again now
          </button>
        )}
      </div>
      {links && links.length === 0 && <p className="muted">This email has no links to other sites.</p>}
      {links && links.length > 0 && (
        <table aria-label="Link checks">
          <thead>
            <tr>
              <th>Link</th>
              <th>Result</th>
            </tr>
          </thead>
          <tbody>
            {links.map((l) => (
              <tr key={l.url}>
                <td className="break">{l.url}</td>
                <td>
                  <span className={`badge ${LINK_RESULT[l.result].kind}`}>{LINK_RESULT[l.result].label}</span>{" "}
                  <span className="small">{l.message}</span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

function ReadinessPanel({
  readiness,
  error,
  dirty,
}: {
  readiness: CampaignReadiness | null;
  error: unknown;
  dirty: boolean;
}) {
  return (
    <section className="section" aria-label="Readiness">
      <h2>Ready to send?</h2>
      <ErrorAlert error={error} />
      {dirty && <Notice kind="info">Save your changes to check them.</Notice>}
      {readiness && (
        <>
          {readiness.audience && (
            <dl className="stats">
              <div>
                <dt>In the audience</dt>
                <dd>{readiness.audience.included}</dd>
              </div>
              <div>
                <dt>Will receive it</dt>
                <dd data-testid="eligible-count">{readiness.audience.eligible}</dd>
              </div>
              <div>
                <dt>Left out</dt>
                <dd>{readiness.audience.excluded}</dd>
              </div>
            </dl>
          )}
          {readiness.audience && (
            <Exclusions counts={readiness.audience.exclusions} labels={readiness.exclusion_labels} />
          )}
          <ul className="checklist" data-testid="readiness">
            {readiness.blocking.map((b, i) => (
              <li key={`b${i}`}>
                <span className="badge badge-danger">To fix</span> <strong>{STEP_LABEL[b.step]}:</strong>{" "}
                {b.message}
              </li>
            ))}
            {readiness.warnings.map((w, i) => (
              <li key={`w${i}`}>
                <span className="badge badge-warning">Check</span> <strong>{STEP_LABEL[w.step]}:</strong>{" "}
                {w.message}
              </li>
            ))}
            {readiness.ready && readiness.warnings.length === 0 && (
              <li>
                <span className="badge badge-success">Ready</span> Everything is in place.
              </li>
            )}
          </ul>
          <p className="small muted">
            Who receives it is settled when sending starts: people who unsubscribe or are suppressed before
            then are left out.
          </p>
        </>
      )}
    </section>
  );
}

function TestPanel({
  campaign,
  defaultTo,
  disabled,
  onSent,
}: {
  campaign: Campaign;
  defaultTo: string;
  disabled: boolean;
  onSent: () => void;
}) {
  const [to, setTo] = useState(defaultTo);
  const send = useAction();
  const [result, setResult] = useState<TestSendResult | null>(null);
  const fields = send.error instanceof ApiError ? send.error.fieldErrors() : {};
  async function submit(e: FormEvent) {
    e.preventDefault();
    const r = await send.run(() =>
      post<TestSendResult>(`/campaigns/${campaign.id}/test-send`, {
        to: to
          .split(/[,\s]+/)
          .map((a) => a.trim())
          .filter(Boolean),
      }),
    );
    if (r) {
      setResult(r);
      onSent();
    }
  }
  return (
    <form className="section" onSubmit={(e) => void submit(e)} aria-label="Send a test">
      <h2>Send a test</h2>
      <p className="small">
        Sends the saved campaign with sample values for personal fields and “[Test]” before the subject.
        Suppressed addresses are refused.
      </p>
      <ErrorAlert error={send.error} />
      <Field
        label="To"
        name="campaign-test-to"
        error={fields.to}
        hint="Up to 10 addresses, separated by commas."
      >
        <input id="campaign-test-to" value={to} onChange={(e) => setTo(e.target.value)} />
      </Field>
      {result && (
        <Notice>
          Test sent to {result.messages.map((m) => m.to_address).join(", ")}.{" "}
          {result.mode === "capture" && (
            <>
              It is in the <Link href="/content/test-inbox">Test inbox</Link>.
            </>
          )}
        </Notice>
      )}
      <button
        className="btn"
        type="submit"
        disabled={send.pending || disabled || !to.trim()}
        title={disabled ? "Save first" : undefined}
      >
        {send.pending ? "Sending…" : "Send test"}
      </button>
    </form>
  );
}

function ReviewPanel({
  campaign,
  myId,
  onAction,
  pending,
}: {
  campaign: Campaign;
  myId: string;
  onAction: (path: string, body?: unknown) => Promise<Campaign | undefined>;
  pending: boolean;
}) {
  const { permissions } = useSession();
  const [comment, setComment] = useState("");
  const inReview = campaign.status === "in_review";
  const canApprove =
    permissions.has("campaigns.approve") &&
    inReview &&
    campaign.approval_status === "pending" &&
    campaign.submitted_by !== myId;
  const done = async (path: string) => {
    if (await onAction(path, path === "withdraw" ? {} : { comment: comment || null })) setComment("");
  };
  return (
    <section className="section" aria-label="Review">
      <h2>Review</h2>
      <p className="small">
        Your organization asks for a reviewer&apos;s approval before a campaign is sent. Any change after
        approval needs a new one.
      </p>
      {campaign.reviews.length > 0 && (
        <ul className="checklist">
          {campaign.reviews.map((r, i) => (
            <li key={i}>
              <strong>{r.user_name ?? "Someone"}</strong> {r.action}
              {r.comment && <>: “{r.comment}”</>} <DateTime value={r.created_at} />
            </li>
          ))}
        </ul>
      )}
      {(campaign.status === "draft" || canApprove) && (
        <Field label="Comment" name="review-comment" hint={canApprove ? "Required to reject." : undefined}>
          <textarea
            id="review-comment"
            value={comment}
            maxLength={2000}
            onChange={(e) => setComment(e.target.value)}
          />
        </Field>
      )}
      <div className="row">
        {campaign.status === "draft" && permissions.has("campaigns.write") && (
          <button className="btn btn-primary" disabled={pending} onClick={() => void done("submit")}>
            Ask for review
          </button>
        )}
        {canApprove && (
          <>
            <button className="btn btn-primary" disabled={pending} onClick={() => void done("approve")}>
              Approve
            </button>
            <button className="btn" disabled={pending || !comment.trim()} onClick={() => void done("reject")}>
              Reject
            </button>
          </>
        )}
        {inReview && campaign.submitted_by === myId && campaign.approval_status === "pending" && (
          <span className="small muted">Someone else with approval rights must approve it.</span>
        )}
        {inReview && permissions.has("campaigns.write") && (
          <button className="btn btn-ghost" disabled={pending} onClick={() => void done("withdraw")}>
            Withdraw from review
          </button>
        )}
      </div>
    </section>
  );
}

function LaunchPanel({
  campaign,
  readiness,
  dirty,
  tz,
  onLaunched,
}: {
  campaign: Campaign;
  readiness: CampaignReadiness | null;
  dirty: boolean;
  tz: string;
  onLaunched: () => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");
  const launch = useAction();
  const n = readiness?.audience?.eligible ?? 0;
  const needsCount = !!readiness?.requires_typed_count;
  const ok = !needsCount || typed.trim() === String(n);

  async function confirm() {
    const r = await launch.run(() =>
      post<Campaign>(`/campaigns/${campaign.id}/launch`, {
        version: campaign.version,
        ...(needsCount ? { confirm_count: Number(typed.trim()) } : {}),
      }),
    );
    if (r) {
      setOpen(false);
      await onLaunched();
    }
  }

  return (
    <section className="section" aria-label="Launch">
      <h2>Launch</h2>
      {!open ? (
        <button
          className="btn btn-primary"
          disabled={dirty || !readiness?.ready}
          title={dirty ? "Save first" : !readiness?.ready ? "Fix the items above first" : undefined}
          onClick={() => setOpen(true)}
        >
          {campaign.scheduled_at ? "Schedule campaign" : "Send campaign"}
        </button>
      ) : (
        <div role="dialog" aria-label="Confirm launch" className="confirm">
          <p>
            <strong>{n}</strong> {n === 1 ? "person" : "people"} will receive “{campaign.subject}”
            {campaign.scheduled_at ? (
              <>
                {" "}
                at <DateTime value={campaign.scheduled_at} timeZone={tz} />{" "}
                {campaign.send_time === "contact_local" ? "in each contact's own time zone." : `(${tz}).`}
              </>
            ) : (
              " now."
            )}
          </p>
          {readiness?.audience && readiness.audience.excluded > 0 && (
            <>
              <p className="small">{readiness.audience.excluded} left out:</p>
              <Exclusions counts={readiness.audience.exclusions} labels={readiness.exclusion_labels} />
            </>
          )}
          {needsCount && (
            <Field
              label={`Type ${n} to confirm`}
              name="confirm-count"
              hint={`This is a large send (${readiness!.confirm_threshold} or more recipients).`}
            >
              <input
                id="confirm-count"
                inputMode="numeric"
                value={typed}
                onChange={(e) => setTyped(e.target.value)}
              />
            </Field>
          )}
          <ErrorAlert error={launch.error} />
          <div className="row">
            <button
              className="btn btn-primary"
              disabled={!ok || launch.pending}
              onClick={() => void confirm()}
            >
              {launch.pending
                ? "Launching…"
                : campaign.scheduled_at
                  ? "Confirm schedule"
                  : "Confirm and send"}
            </button>
            <button className="btn btn-ghost" onClick={() => setOpen(false)}>
              Cancel
            </button>
          </div>
        </div>
      )}
    </section>
  );
}

function ProgressPanel({
  campaign: c,
  tz,
  onAction,
  onRefresh,
  pending,
}: {
  campaign: Campaign;
  tz: string;
  onAction: (path: string) => Promise<Campaign | undefined>;
  onRefresh: () => Promise<void>;
  pending: boolean;
}) {
  const { permissions } = useSession();
  const canSend = permissions.has("campaigns.send");
  const [filter, setFilter] = useState<"" | "queued" | "excluded" | "skipped">("");
  const recipients = useLoad(
    async () =>
      c.recipient_count !== null
        ? get<CampaignRecipient[]>(
            `/campaigns/${c.id}/recipients?limit=100${filter ? `&status=${filter}` : ""}`,
          )
        : [],
    [c.id, c.recipient_count, c.queued_count, filter],
  );
  // While it is going out, refresh the numbers.
  const active = c.status === "sending" || c.status === "scheduled";
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => void onRefresh(), 5000);
    return () => clearInterval(t);
  }, [active, onRefresh]);

  return (
    <section className="section" aria-label="Sending">
      <div className="row" style={{ justifyContent: "space-between" }}>
        <h2>{c.status === "scheduled" ? "Scheduled" : "Sending"}</h2>
        {c.recipient_count !== null && (
          <Link className="btn" href={`/campaigns/${c.id}/report`}>
            View report
          </Link>
        )}
      </div>
      {c.status === "scheduled" && c.scheduled_at && (
        <p>
          Goes out at <DateTime value={c.scheduled_at} timeZone={tz} /> ({tz})
          {c.send_time === "contact_local"
            ? ", at that clock time in each contact's time zone. Sending starts in the earliest time zone, and who receives it is settled then."
            : ". Who receives it is settled then."}
        </p>
      )}
      {c.status === "sending" && c.send_time === "contact_local" && (
        <p>
          Each contact gets the email at {c.scheduled_at && <DateTime value={c.scheduled_at} timeZone={tz} />}{" "}
          in their own time zone, so sending can take up to a day.
        </p>
      )}
      <dl className="stats">
        <div>
          <dt>Recipients</dt>
          <dd data-testid="recipient-count">{c.recipient_count ?? "—"}</dd>
        </div>
        <div>
          <dt>Emails queued</dt>
          <dd>{c.queued_count}</dd>
        </div>
        <div>
          <dt>Left out</dt>
          <dd>{c.excluded_count ?? "—"}</dd>
        </div>
      </dl>
      {c.exclusions && <Exclusions counts={c.exclusions} labels={c.exclusion_labels} />}
      <p className="small muted">
        The delivery status of each email is in the <Link href="/settings/messages">Message log</Link>. A
        campaign report with opens and clicks comes in a later update.
      </p>
      {canSend && (
        <div className="row">
          {c.status === "scheduled" && (
            <button className="btn" disabled={pending} onClick={() => void onAction("unschedule")}>
              Unschedule to edit
            </button>
          )}
          {c.status === "sending" && (
            <button className="btn" disabled={pending} onClick={() => void onAction("pause")}>
              Pause
            </button>
          )}
          {c.status === "paused" && (
            <button className="btn btn-primary" disabled={pending} onClick={() => void onAction("resume")}>
              Resume
            </button>
          )}
          {["scheduled", "sending", "paused"].includes(c.status) && (
            <button className="btn btn-ghost" disabled={pending} onClick={() => void onAction("cancel")}>
              Cancel campaign
            </button>
          )}
        </div>
      )}
      {c.recipient_count !== null && (
        <>
          <h3>Recipients</h3>
          <label className="row small">
            Show{" "}
            <select value={filter} onChange={(e) => setFilter(e.target.value as typeof filter)}>
              <option value="">Everyone</option>
              <option value="queued">Sent to the pipeline</option>
              <option value="excluded">Left out</option>
              <option value="skipped">Skipped</option>
            </select>
          </label>
          <ErrorAlert error={recipients.error} />
          <table className="table">
            <thead>
              <tr>
                <th>Contact</th>
                <th>Email</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {recipients.data?.map((r) => (
                <tr key={r.contact_id}>
                  <td>
                    <Link href={`/audience/contacts/${r.contact_id}`}>
                      {[r.first_name, r.last_name].filter(Boolean).join(" ") || "Unnamed"}
                    </Link>
                  </td>
                  <td>{r.email ?? <span className="muted">—</span>}</td>
                  <td>
                    {r.status === "queued"
                      ? "Sent to the pipeline"
                      : r.status === "pending"
                        ? "Waiting"
                        : `${r.status === "excluded" ? "Left out" : "Skipped"}: ${c.exclusion_labels[r.reason ?? ""] ?? r.reason}`}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {recipients.data?.length === 100 && <p className="small muted">Showing the first 100.</p>}
        </>
      )}
    </section>
  );
}
