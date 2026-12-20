"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useEffect, useMemo, useState, type FormEvent } from "react";
import { JourneyCanvas } from "@/components/journey-canvas";
import { ConditionEditor, Pick } from "@/components/journey-condition";
import { AddStep, StepPanel } from "@/components/journey-step";
import { JourneyStatusBadge, RunStatusBadge } from "@/components/journey-status";
import { DateTime, EmptyState, ErrorAlert, Notice, PageHeader } from "@/components/ui";
import {
  LIFECYCLE_STAGES,
  get,
  patch,
  post,
  type CampaignSummary,
  type Contact,
  type CustomField,
  type Member,
  type ContactList,
  type EmailTemplateSummary,
  type Form,
  type Journey,
  type JourneyDefinition,
  type JourneyIssue,
  type JourneyReport,
  type JourneyRun,
  type JourneyRunStatus,
  type JourneyStats,
  type JourneyTestResult,
  type JourneyTrace,
  type JourneyTrigger,
  type JourneyVersion,
  type Segment,
  type SenderIdentity,
  type Tag,
} from "@/lib/api";
import {
  TRIGGER_TYPES,
  changes,
  insertStep,
  offsetText,
  removeStep,
  stepLabel,
  type Choices,
} from "@/lib/journey-model";
import { useSession } from "@/lib/session";
import { useAction, useLoad } from "@/lib/use-async";

type Tab = "builder" | "settings" | "test" | "contacts" | "report" | "versions";
const TABS: Tab[] = ["builder", "settings", "test", "contacts", "report", "versions"];

export default function JourneyPage() {
  const { id } = useParams<{ id: string }>();
  const { permissions } = useSession();
  const journey = useLoad(() => get<Journey>(`/journeys/${id}`), [id]);
  const j = journey.data;
  const [draft, setDraft] = useState<JourneyDefinition | null>(null);
  const [meta, setMeta] = useState<{ name: string; description: string }>({ name: "", description: "" });
  const [dirty, setDirty] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>("builder");
  const [issues, setIssues] = useState<JourneyIssue[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [runFilter, setRunFilter] = useState<JourneyRunStatus | "">("");
  const [confirming, setConfirming] = useState<string[] | null>(null);
  const action = useAction();
  const stats = useLoad(
    async () => (j?.published_version ? get<JourneyStats>(`/journeys/${id}/stats`) : null),
    [id, j?.published_version?.id, j?.active_runs],
  );

  // Links from Home open a tab with a filter: ?tab=contacts&status=failed.
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const t = q.get("tab") as Tab | null;
    if (t && TABS.includes(t)) setTab(t);
    const st = q.get("status");
    if (st) setRunFilter(st as JourneyRunStatus);
  }, []);

  useEffect(() => {
    if (!j) return;
    setDraft(j.draft);
    setMeta({ name: j.name, description: j.description ?? "" });
    setIssues(j.issues);
    setDirty(false);
  }, [j]);

  const choices = useChoices(j?.brand_id ?? null);
  const names = useMemo(() => {
    const maps: Record<string, Map<string, string>> = {
      template: new Map(choices.templates.map((x) => [x.id, x.name])),
      tag: new Map(choices.tags.map((x) => [x.id, x.name])),
      list: new Map(choices.lists.map((x) => [x.id, x.name])),
      segment: new Map(choices.segments.map((x) => [x.id, x.name])),
      form: new Map(choices.forms.map((x) => [x.id, x.name])),
      campaign: new Map(choices.campaigns.map((x) => [x.id, x.name])),
      member: new Map(choices.members.map((x) => [x.id, x.name])),
      date: new Map(choices.dateFields.map((x) => [x.id, x.name])),
    };
    return (kind: string, value: string) => maps[kind]?.get(value) ?? "(missing)";
  }, [choices]);

  if (journey.error) return <ErrorAlert error={journey.error} />;
  if (!j || !draft) return <p className="muted">Loading…</p>;

  const canWrite = permissions.has("journeys.write") && j.status !== "archived";
  const canPublish = permissions.has("journeys.publish");
  const change = (d: JourneyDefinition) => {
    setDraft(d);
    setDirty(true);
    setNotice(null);
  };
  const emailSteps = draft.nodes
    .filter((n) => n.type === "send_email")
    .map((n) => ({
      id: n.id,
      label: n.label || `${n.id}: ${names("template", (n as { template_id: string }).template_id)}`,
    }));

  async function save() {
    const saved = await action.run(() =>
      patch<Journey>(`/journeys/${id}`, {
        name: meta.name,
        description: meta.description || null,
        draft,
        version: j!.version,
      }),
    );
    if (!saved) return null;
    const checked = await action.run(() => post<{ issues: JourneyIssue[] }>(`/journeys/${id}/validate`));
    journey.reload();
    if (checked) setIssues(checked.issues);
    return { saved, issues: checked?.issues ?? saved.issues };
  }

  /** Saves the draft if needed, then shows what publishing changes before it happens. */
  async function review() {
    let current = issues;
    if (dirty) {
      const r = await save();
      if (!r) return;
      current = r.issues;
    }
    if (current.length) return;
    const versions = j!.published_version
      ? await action.run(() => get<JourneyVersion[]>(`/journeys/${id}/versions`))
      : [];
    if (versions === undefined) return;
    setConfirming(changes(versions[0]?.definition ?? null, draft!));
  }

  async function run(path: string, done: string) {
    const res = await action.run(() => post<Journey>(`/journeys/${id}/${path}`));
    if (res) {
      setNotice(done);
      journey.reload();
    }
  }

  const triggerText = draft.trigger
    ? `${TRIGGER_TYPES.find((t) => t.type === draft.trigger!.type)?.label}${triggerDetail(draft.trigger, names)}`
    : "No trigger chosen";
  const node = draft.nodes.find((n) => n.id === selected) ?? null;

  return (
    <>
      <p className="small">
        <Link href="/journeys">Journeys</Link>
      </p>
      <PageHeader
        title={j.name}
        description={j.description ?? undefined}
        actions={
          <>
            <JourneyStatusBadge status={j.status} version={j.published_version?.number ?? null} />
            {canWrite && (
              <button
                className="btn"
                disabled={!dirty || action.pending}
                onClick={() => void save().then((r) => r && setNotice("Draft saved"))}
              >
                {dirty ? "Save draft" : "Saved"}
              </button>
            )}
            {canPublish && j.status !== "archived" && (
              <button
                className="btn btn-primary"
                disabled={action.pending || confirming !== null}
                onClick={() => void review()}
              >
                Publish…
              </button>
            )}
            {canPublish && j.status === "active" && (
              <button
                className="btn"
                disabled={action.pending}
                onClick={() => void run("pause", "Paused: no new contacts, and contacts in it are held")}
              >
                Pause
              </button>
            )}
            {canPublish && j.status === "paused" && (
              <button className="btn" disabled={action.pending} onClick={() => void run("resume", "Resumed")}>
                Resume
              </button>
            )}
            {canPublish && (j.status === "paused" || j.status === "draft") && (
              <button
                className="btn btn-ghost"
                disabled={action.pending}
                onClick={() => void run("archive", "Archived")}
              >
                Archive
              </button>
            )}
          </>
        }
      />
      <ErrorAlert error={action.error} />
      {notice && <Notice>{notice}</Notice>}
      {confirming && (
        <div className="section" role="dialog" aria-label="Publish this journey">
          <h2>Publish version {(j.published_version?.number ?? 0) + 1}?</h2>
          <ul data-testid="publish-changes">
            {confirming.map((c, k) => (
              <li key={k}>{c}</li>
            ))}
          </ul>
          {j.active_runs > 0 && (
            <p className="small">
              {j.active_runs} contact{j.active_runs === 1 ? " is" : "s are"} in the journey now and stay on
              the version they entered. You can move them afterwards under Versions.
            </p>
          )}
          <div className="row">
            <button
              className="btn btn-primary"
              disabled={action.pending}
              onClick={() =>
                void run("publish", "Published: new contacts start on this version").then(() =>
                  setConfirming(null),
                )
              }
            >
              Publish
            </button>
            <button className="btn btn-ghost" onClick={() => setConfirming(null)}>
              Cancel
            </button>
          </div>
        </div>
      )}
      {stats.data && (
        <div className="kpis" data-testid="journey-totals">
          {(
            [
              ["entered", "Entered"],
              ["now", "In it now"],
              ["completed", "Completed"],
              ["goal_reached", "Goal reached"],
              ["exited", "Exited"],
              ["failed", "Failed"],
            ] as const
          ).map(([k, label]) => (
            <div key={k} className="kpi">
              <span className="small muted">{label}</span>
              <strong>
                {k === "now" ? stats.data!.totals.active + stats.data!.totals.waiting : stats.data!.totals[k]}
              </strong>
            </div>
          ))}
        </div>
      )}
      {j.published_version && dirty === false && j.status !== "archived" && (
        <p className="small muted">
          Contacts already in the journey stay on the version they entered. Changes reach new contacts when
          you publish.
        </p>
      )}
      {issues.length > 0 && (
        <div className="alert alert-warning" role="status" data-testid="journey-issues">
          <strong>
            {issues.length} issue{issues.length === 1 ? "" : "s"} to fix before publishing
          </strong>
          {dirty && <span className="small"> (as of the last save; save to check again)</span>}
          <ul className="issue-list">
            {issues.map((i, k) => (
              <li key={k}>
                {i.node_id && draft.nodes.some((n) => n.id === i.node_id) ? (
                  <button
                    type="button"
                    className="link-button"
                    onClick={() => {
                      setSelected(i.node_id);
                      setTab("builder");
                    }}
                  >
                    {i.node_id}
                  </button>
                ) : null}
                {i.node_id ? ": " : ""}
                {i.message}
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="tabs" role="tablist">
        {(
          [
            ["builder", "Steps"],
            ["settings", "Trigger and rules"],
            ["test", "Test"],
            ["contacts", `Contacts (${j.active_runs} in it now)`],
            ["report", "Report"],
            ["versions", "Versions"],
          ] as [Tab, string][]
        ).map(([t, label]) => (
          <button key={t} role="tab" className="tab" aria-selected={tab === t} onClick={() => setTab(t)}>
            {label}
          </button>
        ))}
      </div>

      {tab === "builder" && (
        <div className="journey-grid">
          <div>
            {draft.nodes.length === 0 ? (
              <EmptyState title="No steps yet">
                Add the first step: for example, send a welcome email, then wait two days.
              </EmptyState>
            ) : (
              <JourneyCanvas
                def={draft}
                trigger={triggerText}
                selected={selected}
                onSelect={setSelected}
                issues={issues}
                names={names}
                stats={stats.data?.nodes}
              />
            )}
            {canWrite && (
              <div className="field" style={{ marginTop: 12 }}>
                <span className="label">
                  {draft.nodes.length ? "Add a step at the start" : "Add the first step"}
                </span>
                <AddStep
                  label={draft.nodes.length ? "Step to put first" : "First step"}
                  choices={choices}
                  onAdd={(t) => {
                    const r = insertStep(draft, null, t, choices);
                    change(r.def);
                    setSelected(r.id);
                  }}
                />
              </div>
            )}
            {draft.nodes.length > 0 && (
              <details className="section">
                <summary>All steps as a list</summary>
                <ol>
                  {draft.nodes.map((n) => (
                    <li key={n.id}>
                      <button type="button" className="link-button" onClick={() => setSelected(n.id)}>
                        {n.label || stepLabel(n.type)} ({n.id})
                      </button>
                      {draft.start === n.id && <span className="small muted"> · first step</span>}
                    </li>
                  ))}
                </ol>
              </details>
            )}
          </div>
          <aside className="editor-panel" aria-label="Step settings">
            {node ? (
              <StepPanel
                key={node.id}
                node={node}
                issues={issues.filter((i) => i.node_id === node.id)}
                choices={choices}
                emailSteps={emailSteps}
                readOnly={!canWrite}
                onChange={(n) => change({ ...draft, nodes: draft.nodes.map((x) => (x.id === n.id ? n : x)) })}
                onAddAfter={(key, t) => {
                  const r = insertStep(draft, { node: node.id, key }, t, choices);
                  change(r.def);
                  setSelected(r.id);
                }}
                onRemove={() => {
                  change(removeStep(draft, node.id));
                  setSelected(null);
                }}
              />
            ) : (
              <p className="muted">Select a step on the canvas to change it or to add a step after it.</p>
            )}
          </aside>
        </div>
      )}

      {tab === "settings" && (
        <SettingsTab
          draft={draft}
          meta={meta}
          readOnly={!canWrite}
          choices={choices}
          emailSteps={emailSteps}
          onMeta={(m) => {
            setMeta(m);
            setDirty(true);
          }}
          onChange={change}
        />
      )}
      {tab === "test" && <TestTab journeyId={id} dirty={dirty} canWrite={canWrite} />}
      {tab === "contacts" && (
        <RunsTab
          journeyId={id}
          canCancel={canPublish}
          status={runFilter}
          onStatus={setRunFilter}
          onChanged={() => void journey.reload()}
        />
      )}
      {tab === "report" && <ReportTab journeyId={id} names={(nid) => stepName(draft, nid)} />}
      {tab === "versions" && (
        <VersionsTab
          journeyId={id}
          canMove={canPublish && j.status !== "archived"}
          onMoved={() => void journey.reload()}
        />
      )}
    </>
  );
}

function triggerDetail(t: JourneyTrigger, names: (kind: string, id: string) => string) {
  switch (t.type) {
    case "form_submitted":
      return `: ${names("form", t.form_id)}`;
    case "tag_added":
      return `: ${names("tag", t.tag_id)}`;
    case "list_joined":
      return `: ${names("list", t.list_id)}`;
    case "segment_entered":
    case "segment_exited":
      return `: ${names("segment", t.segment_id)}`;
    case "email_clicked":
      return t.campaign_id ? `: ${names("campaign", t.campaign_id)}` : "";
    case "lifecycle_stage_changed":
      return t.to ? ` to ${t.to}` : "";
    case "custom_event":
      return `: ${t.event}`;
    case "date":
      return `: ${names("date", t.field)}${t.match === "anniversary" ? " (each year)" : ""}, ${offsetText(t.offset_days)}, at ${t.time}`;
    default:
      return "";
  }
}

/** The tags, lists, segments, forms, templates, senders and campaigns a journey of the brand may use. */
function useChoices(brandId: string | null): Choices {
  const data = useLoad(async () => {
    if (!brandId) return null;
    const [templates, senders, tags, lists, segments, forms, campaigns, members, fields] = await Promise.all([
      get<EmailTemplateSummary[]>(`/email-templates?brand_id=${brandId}`),
      get<SenderIdentity[]>("/sender-identities"),
      get<Tag[]>("/tags"),
      get<ContactList[]>("/lists"),
      get<Segment[]>("/segments"),
      get<Form[]>("/forms"),
      get<CampaignSummary[]>(`/campaigns?brand_id=${brandId}`),
      get<Member[]>("/members"),
      get<CustomField[]>("/custom-fields"),
    ]);
    const ours = (b: string | null) => b === null || b === brandId;
    return {
      templates: templates.filter((t) => !t.archived_at).map((t) => ({ id: t.id, name: t.name })),
      senders: senders
        .filter((s) => !s.archived_at && ours(s.brand_id) && s.domain_status === "verified")
        .map((s) => ({ id: s.id, label: `${s.from_name} <${s.from_email}>` })),
      tags: tags.map((t) => ({ id: t.id, name: t.name })),
      lists: lists.filter((l) => !l.archived_at && ours(l.brand_id)).map((l) => ({ id: l.id, name: l.name })),
      segments: segments
        .filter((s) => !s.archived_at && ours(s.brand_id))
        .map((s) => ({ id: s.id, name: s.name })),
      forms: forms
        .filter((f) => f.status !== "archived" && f.brand_id === brandId)
        .map((f) => ({ id: f.id, name: f.name })),
      campaigns: campaigns.map((c) => ({ id: c.id, name: c.name })),
      // Who may be told about a contact of this brand; the server checks their permissions too.
      members: members
        .filter(
          (m) => m.status === "active" && (m.brand_access === "all" || (m.brand_ids ?? []).includes(brandId)),
        )
        .map((m) => ({ id: m.id, name: m.name || m.email })),
      dateFields: [
        { id: "created_at", name: "Date the contact was created" },
        ...fields
          .filter((f) => !f.archived_at && (f.data_type === "date" || f.data_type === "datetime"))
          .map((f) => ({ id: `custom:${f.key}`, name: f.label })),
      ],
    };
  }, [brandId]);
  return (
    data.data ?? {
      templates: [],
      senders: [],
      tags: [],
      lists: [],
      segments: [],
      forms: [],
      campaigns: [],
      members: [],
      dateFields: [],
    }
  );
}

function SettingsTab({
  draft,
  meta,
  readOnly,
  choices,
  emailSteps,
  onMeta,
  onChange,
}: {
  draft: JourneyDefinition;
  meta: { name: string; description: string };
  readOnly: boolean;
  choices: Choices;
  emailSteps: { id: string; label: string }[];
  onMeta: (m: { name: string; description: string }) => void;
  onChange: (d: JourneyDefinition) => void;
}) {
  const t = draft.trigger;
  const setTrigger = (type: string) => {
    const first = (items: { id: string }[]) => items[0]?.id;
    const next: JourneyTrigger | null =
      type === "contact_created"
        ? { type }
        : type === "form_submitted" && first(choices.forms)
          ? { type, form_id: first(choices.forms)! }
          : type === "tag_added" && first(choices.tags)
            ? { type, tag_id: first(choices.tags)! }
            : type === "list_joined" && first(choices.lists)
              ? { type, list_id: first(choices.lists)! }
              : (type === "segment_entered" || type === "segment_exited") && first(choices.segments)
                ? { type, segment_id: first(choices.segments)! }
                : type === "email_clicked"
                  ? { type, campaign_id: null }
                  : type === "lifecycle_stage_changed"
                    ? { type, to: null }
                    : type === "custom_event"
                      ? { type, event: "" }
                      : type === "date"
                        ? { type, field: "created_at", match: "anniversary", offset_days: 0, time: "09:00" }
                        : null;
    onChange({ ...draft, trigger: next });
  };
  const available = (type: string) =>
    type === "form_submitted"
      ? choices.forms.length > 0
      : type === "tag_added"
        ? choices.tags.length > 0
        : type === "list_joined"
          ? choices.lists.length > 0
          : type.startsWith("segment_")
            ? choices.segments.length > 0
            : true;
  return (
    <fieldset disabled={readOnly} className="section stack" style={{ maxWidth: 720 }}>
      <div className="field">
        <label htmlFor="journey-name">Name</label>
        <input
          id="journey-name"
          value={meta.name}
          maxLength={120}
          onChange={(e) => onMeta({ ...meta, name: e.target.value })}
        />
      </div>
      <div className="field">
        <label htmlFor="journey-description">Description</label>
        <input
          id="journey-description"
          value={meta.description}
          maxLength={500}
          onChange={(e) => onMeta({ ...meta, description: e.target.value })}
        />
      </div>
      <div className="field">
        <label htmlFor="journey-trigger">Starts when</label>
        <select id="journey-trigger" value={t?.type ?? ""} onChange={(e) => setTrigger(e.target.value)}>
          <option value="">Choose…</option>
          {TRIGGER_TYPES.map((x) => (
            <option key={x.type} value={x.type} disabled={!available(x.type)}>
              {x.label}
            </option>
          ))}
        </select>
      </div>
      {t?.type === "form_submitted" && (
        <Pick
          label="Which form"
          value={t.form_id}
          items={choices.forms}
          onChange={(v) => onChange({ ...draft, trigger: { ...t, form_id: v } })}
        />
      )}
      {t?.type === "tag_added" && (
        <Pick
          label="Which tag"
          value={t.tag_id}
          items={choices.tags}
          onChange={(v) => onChange({ ...draft, trigger: { ...t, tag_id: v } })}
        />
      )}
      {t?.type === "list_joined" && (
        <Pick
          label="Which list"
          value={t.list_id}
          items={choices.lists}
          onChange={(v) => onChange({ ...draft, trigger: { ...t, list_id: v } })}
        />
      )}
      {(t?.type === "segment_entered" || t?.type === "segment_exited") && (
        <Pick
          label="Which segment"
          value={t.segment_id}
          items={choices.segments}
          onChange={(v) => onChange({ ...draft, trigger: { ...t, segment_id: v } })}
        />
      )}
      {t?.type === "email_clicked" && (
        <select
          aria-label="Which campaign"
          value={t.campaign_id ?? ""}
          onChange={(e) => onChange({ ...draft, trigger: { ...t, campaign_id: e.target.value || null } })}
        >
          <option value="">Any campaign</option>
          {choices.campaigns.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
      )}
      {t?.type === "lifecycle_stage_changed" && (
        <select
          aria-label="Which stage"
          value={t.to ?? ""}
          onChange={(e) => onChange({ ...draft, trigger: { ...t, to: e.target.value || null } })}
        >
          <option value="">Any stage</option>
          {LIFECYCLE_STAGES.map((s) => (
            <option key={s.value} value={s.value}>
              {s.label}
            </option>
          ))}
        </select>
      )}
      {t?.type === "custom_event" && (
        <div className="field">
          <label htmlFor="journey-event">Event name</label>
          <input
            id="journey-event"
            value={t.event}
            maxLength={64}
            placeholder="trial.started"
            onChange={(e) => onChange({ ...draft, trigger: { ...t, event: e.target.value.trim() } })}
          />
          <span className="small muted">
            As your website or app sends it to the tracking API for a known contact.
          </span>
        </div>
      )}
      {t?.type === "date" && (
        <>
          <Pick
            label="Which date"
            value={t.field}
            items={choices.dateFields}
            onChange={(v) => onChange({ ...draft, trigger: { ...t, field: v } })}
          />
          <div className="field">
            <label htmlFor="journey-date-match">When</label>
            <select
              id="journey-date-match"
              value={t.match}
              onChange={(e) =>
                onChange({
                  ...draft,
                  trigger: { ...t, match: e.target.value as "anniversary" | "on_date" },
                })
              }
            >
              <option value="anniversary">Every year on that day (birthdays, anniversaries)</option>
              <option value="on_date">Once, on that date (renewals, events)</option>
            </select>
          </div>
          <div className="row">
            <label className="field">
              Days before (−) or after (+)
              <input
                type="number"
                min={-365}
                max={365}
                value={t.offset_days}
                onChange={(e) =>
                  onChange({
                    ...draft,
                    trigger: {
                      ...t,
                      offset_days: Math.max(-365, Math.min(365, Number(e.target.value) || 0)),
                    },
                  })
                }
              />
            </label>
            <label className="field">
              At (organization time)
              <input
                type="time"
                value={t.time}
                onChange={(e) => onChange({ ...draft, trigger: { ...t, time: e.target.value || "09:00" } })}
              />
            </label>
          </div>
          <span className="small muted">
            Contacts enter {offsetText(t.offset_days)}
            {t.offset_days === 0 ? "" : " the date"} at {t.time}. The first run is the next time that comes
            round after publishing.
          </span>
        </>
      )}
      <div className="field">
        <label htmlFor="journey-entry">A contact can enter</label>
        <select
          id="journey-entry"
          value={draft.entry.mode}
          onChange={(e) => {
            const mode = e.target.value as JourneyDefinition["entry"]["mode"];
            onChange({
              ...draft,
              entry: {
                mode,
                period_days: mode === "once_per_period" ? (draft.entry.period_days ?? 30) : null,
              },
            });
          }}
        >
          <option value="once">Once</option>
          <option value="once_per_period">Once every so many days</option>
          <option value="every_time">Every time the trigger happens (one run at a time)</option>
        </select>
      </div>
      {draft.entry.mode === "once_per_period" && (
        <div className="field">
          <label htmlFor="journey-period">Days before they may enter again</label>
          <input
            id="journey-period"
            type="number"
            min={1}
            max={3650}
            value={draft.entry.period_days ?? 30}
            onChange={(e) =>
              onChange({
                ...draft,
                entry: { ...draft.entry, period_days: Math.max(1, Math.round(Number(e.target.value) || 1)) },
              })
            }
          />
        </div>
      )}
      {(["goal", "exit_when"] as const).map((key) => (
        <div key={key} className="fieldset stack">
          <label>
            <input
              type="checkbox"
              checked={draft[key] !== null}
              onChange={(e) =>
                onChange({
                  ...draft,
                  [key]: e.target.checked ? { type: "lifecycle_stage", in: ["customer"] } : null,
                })
              }
            />{" "}
            {key === "goal"
              ? "Goal: contacts who meet it leave as converted"
              : "Exit condition: contacts who meet it leave"}
          </label>
          {draft[key] && (
            <ConditionEditor
              id={key}
              value={draft[key]!}
              onChange={(c) => onChange({ ...draft, [key]: c })}
              choices={choices}
              emailSteps={emailSteps}
            />
          )}
          <span className="small muted">Checked before every step.</span>
        </div>
      ))}
    </fieldset>
  );
}

function RunsTab({
  journeyId,
  canCancel,
  status,
  onStatus,
  onChanged,
}: {
  journeyId: string;
  canCancel: boolean;
  status: JourneyRunStatus | "";
  onStatus: (s: JourneyRunStatus | "") => void;
  onChanged: () => void;
}) {
  const { organization } = useSession();
  const runs = useLoad(
    () => get<JourneyRun[]>(`/journeys/${journeyId}/runs${status ? `?status=${status}` : ""}`),
    [journeyId, status],
  );
  const [open, setOpen] = useState<string | null>(null);
  return (
    <div className="section">
      <ErrorAlert error={runs.error} />
      <label className="row small" style={{ marginBottom: 12 }}>
        Show{" "}
        <select
          aria-label="Run status"
          value={status}
          onChange={(e) => onStatus(e.target.value as JourneyRunStatus | "")}
        >
          <option value="">Everyone</option>
          <option value="waiting">Waiting</option>
          <option value="active">In progress</option>
          <option value="completed">Completed</option>
          <option value="goal_reached">Goal reached</option>
          <option value="exited">Exited</option>
          <option value="failed">Failed</option>
          <option value="cancelled">Cancelled</option>
        </select>
      </label>
      {runs.data?.length === 0 ? (
        <EmptyState title="Nobody has entered yet">
          Contacts enter when the trigger happens after the journey is published.
        </EmptyState>
      ) : (
        <table className="table">
          <thead>
            <tr>
              <th>Contact</th>
              <th>Version</th>
              <th>Status</th>
              <th>Now at</th>
              <th>Entered</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {runs.data?.map((r) => (
              <RunRow
                key={r.id}
                run={r}
                open={open === r.id}
                onToggle={() => setOpen(open === r.id ? null : r.id)}
                timeZone={organization?.time_zone}
                canCancel={canCancel}
                onChanged={() => {
                  void runs.reload();
                  onChanged();
                }}
              />
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

function RunRow({
  run,
  open,
  onToggle,
  timeZone,
  canCancel,
  onChanged,
}: {
  run: JourneyRun;
  open: boolean;
  onToggle: () => void;
  timeZone?: string;
  canCancel: boolean;
  onChanged: () => void;
}) {
  const trace = useLoad(
    async () => (open ? get<JourneyTrace>(`/journey-runs/${run.id}`) : null),
    [open, run.id],
  );
  const cancel = useAction();
  const retry = useAction();
  const live = run.status === "active" || run.status === "waiting";
  return (
    <>
      <tr>
        <td>
          <Link href={`/audience/contacts/${run.contact_id}`}>{run.contact_email ?? "Contact"}</Link>
        </td>
        <td>v{run.version}</td>
        <td>
          <RunStatusBadge status={run.status} />
        </td>
        <td>
          {live ? run.current_node : <span className="muted">{run.end_reason}</span>}
          {run.status === "waiting" && run.wake_at && (
            <span className="small muted">
              {" "}
              until <DateTime value={run.wake_at} timeZone={timeZone} />
            </span>
          )}
        </td>
        <td>
          <DateTime value={run.entered_at} timeZone={timeZone} />
        </td>
        <td>
          <button type="button" className="btn btn-ghost btn-sm" onClick={onToggle} aria-expanded={open}>
            {open ? "Hide steps" : "Show steps"}
          </button>
        </td>
      </tr>
      {open && (
        <tr>
          <td colSpan={6}>
            <ErrorAlert error={trace.error ?? cancel.error ?? retry.error} />
            {trace.data && (
              <ol className="timeline" aria-label="Steps taken">
                {trace.data.steps.map((s) => (
                  <li key={s.seq}>
                    <strong>{s.node_id}</strong>{" "}
                    <span className="small muted">({stepLabel(s.node_type)})</span>: {s.outcome}
                    {s.reason ? ` · ${s.reason}` : ""}{" "}
                    <span className="small muted">
                      <DateTime value={s.occurred_at} timeZone={timeZone} />
                    </span>
                  </li>
                ))}
                {trace.data.steps.length === 0 && <li className="muted">No step has run yet.</li>}
              </ol>
            )}
            {canCancel && live && (
              <button
                type="button"
                className="btn btn-danger btn-sm"
                disabled={cancel.pending}
                onClick={() =>
                  void cancel.run(() => post(`/journey-runs/${run.id}/cancel`)).then((r) => r && onChanged())
                }
              >
                Take out of the journey
              </button>
            )}
            {canCancel && run.status === "failed" && (
              <button
                type="button"
                className="btn btn-sm"
                disabled={retry.pending}
                onClick={() =>
                  void retry.run(() => post(`/journey-runs/${run.id}/retry`)).then((r) => r && onChanged())
                }
              >
                Retry the failed step
              </button>
            )}
          </td>
        </tr>
      )}
    </>
  );
}

function VersionsTab({
  journeyId,
  canMove,
  onMoved,
}: {
  journeyId: string;
  canMove: boolean;
  onMoved: () => void;
}) {
  const { organization } = useSession();
  const versions = useLoad(() => get<JourneyVersion[]>(`/journeys/${journeyId}/versions`), [journeyId]);
  const move = useAction();
  const [notice, setNotice] = useState<string | null>(null);
  const latest = versions.data?.reduce((a, v) => Math.max(a, v.number), 0) ?? 0;
  const older = versions.data?.filter((v) => v.number !== latest).reduce((a, v) => a + v.active_runs, 0) ?? 0;

  async function migrate() {
    if (
      !window.confirm(
        `Move the ${older} contact(s) on older versions to v${latest}? Each moves only if the step it is at exists in v${latest} with the same type; the others finish on their version.`,
      )
    )
      return;
    const r = await move.run(() =>
      post<{ moved: number; kept: number; version: number }>(`/journeys/${journeyId}/migrate`),
    );
    if (r) {
      setNotice(
        `${r.moved} contact(s) moved to v${r.version}.` +
          (r.kept ? ` ${r.kept} stayed on their version because their step is not in v${r.version}.` : ""),
      );
      await versions.reload();
      onMoved();
    }
  }

  return (
    <div className="section">
      <ErrorAlert error={versions.error ?? move.error} />
      {notice && <Notice>{notice}</Notice>}
      {canMove && older > 0 && (
        <p className="row">
          <span>{older} contact(s) are still on older versions.</span>
          <button type="button" className="btn btn-sm" disabled={move.pending} onClick={() => void migrate()}>
            Move contacts to v{latest}
          </button>
        </p>
      )}
      {versions.data?.length === 0 ? (
        <EmptyState title="Not published yet">
          Publishing saves the steps as a version that can no longer change.
        </EmptyState>
      ) : (
        <table className="table">
          <thead>
            <tr>
              <th>Version</th>
              <th>Published</th>
              <th>By</th>
              <th>Steps</th>
              <th>Contacts in it now</th>
            </tr>
          </thead>
          <tbody>
            {versions.data?.map((v) => (
              <tr key={v.id}>
                <td>v{v.number}</td>
                <td>
                  <DateTime value={v.published_at} timeZone={organization?.time_zone} />
                </td>
                <td>{v.published_by_name ?? <span className="muted">—</span>}</td>
                <td>{v.definition.nodes.length}</td>
                <td>{v.active_runs}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

function TestTab({ journeyId, dirty, canWrite }: { journeyId: string; dirty: boolean; canWrite: boolean }) {
  const action = useAction();
  const [q, setQ] = useState("");
  const [found, setFound] = useState<Contact[] | null>(null);
  const [contact, setContact] = useState<Contact | null>(null);
  const [events, setEvents] = useState<"happen" | "time_out">("time_out");
  const [send, setSend] = useState(false);
  const [result, setResult] = useState<JourneyTestResult | null>(null);

  if (!canWrite)
    return (
      <div className="section">
        <p className="muted">Testing needs permission to change journeys.</p>
      </div>
    );

  async function search(e: FormEvent) {
    e.preventDefault();
    const r = await action.run(() => get<Contact[]>(`/contacts?limit=10&q=${encodeURIComponent(q)}`));
    if (r) setFound(r);
  }

  async function run() {
    if (!contact) return;
    const r = await action.run(() =>
      post<JourneyTestResult>(`/journeys/${journeyId}/test-run`, {
        contact_id: contact.id,
        events,
        send_emails: send,
      }),
    );
    if (r) setResult(r);
  }

  return (
    <div className="section journey-test">
      <p className="muted">
        A test follows the saved draft for one contact and shows each step it would take. Nothing changes: no
        contact is updated, no wait is kept and nobody else is emailed.
      </p>
      {dirty && <Notice>You have unsaved changes. The test uses the draft as it was last saved.</Notice>}
      <ErrorAlert error={action.error} />
      <form className="row" onSubmit={(e) => void search(e)}>
        <input
          aria-label="Find a contact"
          placeholder="Email or name"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        <button type="submit" className="btn btn-sm" disabled={action.pending || !q.trim()}>
          Find
        </button>
      </form>
      {found && found.length === 0 && <p className="muted">No contact matches.</p>}
      {found && found.length > 0 && (
        <ul className="list" aria-label="Contacts found">
          {found.map((c) => (
            <li key={c.id}>
              <label>
                <input
                  type="radio"
                  name="test-contact"
                  checked={contact?.id === c.id}
                  onChange={() => setContact(c)}
                />{" "}
                {c.email ?? c.name ?? c.id}
              </label>
            </li>
          ))}
        </ul>
      )}
      <label className="field">
        When a step waits for something to happen
        <select value={events} onChange={(e) => setEvents(e.target.value as "happen" | "time_out")}>
          <option value="time_out">Act as if it never happens</option>
          <option value="happen">Act as if it happens</option>
        </select>
      </label>
      <label className="row small">
        <input type="checkbox" checked={send} onChange={(e) => setSend(e.target.checked)} /> Send the emails
        to me, rendered for this contact
      </label>
      <p>
        <button
          type="button"
          className="btn btn-primary"
          disabled={!contact || action.pending}
          onClick={() => void run()}
        >
          Run test
        </button>
      </p>
      {result && (
        <div aria-label="Test result">
          <p>
            <strong>Result:</strong> {result.outcome}
            {result.sent_to && <span className="muted"> · emails sent to {result.sent_to}</span>}
          </p>
          <ol className="timeline" aria-label="Test steps">
            {result.steps.map((s, i) => (
              <li key={i}>
                <strong>{s.node_id}</strong> <span className="small muted">({stepLabel(s.node_type)})</span>:{" "}
                {s.outcome}
                {s.reason ? ` · ${s.reason}` : ""}
              </li>
            ))}
          </ol>
          {result.emails.length > 0 && (
            <p className="small">
              Emails it would send: {result.emails.map((e) => `"${e.subject}"`).join(", ")}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

function stepName(d: JourneyDefinition, id: string) {
  const n = d.nodes.find((x) => x.id === id);
  return n ? n.label || `${stepLabel(n.type)} (${id})` : id;
}

const pct = (v: number | null) => (v === null ? "—" : `${(v * 100).toFixed(1)}%`);

/** The journey report: contacts who entered in the period, how far they got and each email's numbers. */
function ReportTab({ journeyId, names }: { journeyId: string; names: (id: string) => string }) {
  const [days, setDays] = useState(30);
  const report = useLoad(
    () => get<JourneyReport>(`/journeys/${journeyId}/report?days=${days}`),
    [journeyId, days],
  );
  const r = report.data;
  return (
    <div className="section stack">
      <ErrorAlert error={report.error} />
      <label className="row small">
        Contacts who entered in the last{" "}
        <select aria-label="Period" value={days} onChange={(e) => setDays(Number(e.target.value))}>
          <option value={7}>7 days</option>
          <option value={30}>30 days</option>
          <option value={90}>90 days</option>
        </select>
      </label>
      {r && r.outcome.entered === 0 && (
        <EmptyState title="Nobody entered in this period">
          The report counts contacts who entered the journey in the period you choose.
        </EmptyState>
      )}
      {r && r.outcome.entered > 0 && (
        <>
          <div className="kpis" data-testid="report-outcome">
            {(
              [
                ["entered", "Entered"],
                ["in_progress", "Still in it"],
                ["completed", "Completed"],
                ["goal_reached", "Goal reached"],
                ["exited", "Exited"],
                ["failed", "Failed"],
              ] as const
            ).map(([k, label]) => (
              <div key={k}>
                <span className="small muted">{label}</span>
                <strong>{r.outcome[k]}</strong>
              </div>
            ))}
            <div>
              <span className="small muted">Conversion (goal reached ÷ entered)</span>
              <strong>{pct(r.conversion_rate)}</strong>
            </div>
          </div>
          <h3>How far contacts got</h3>
          <table className="table" aria-label="Steps reached">
            <thead>
              <tr>
                <th>Step</th>
                <th>Reached</th>
                <th>Of those who entered</th>
                <th>Done</th>
                <th>Skipped</th>
                <th>Failed</th>
              </tr>
            </thead>
            <tbody>
              {r.steps.map((st) => (
                <tr key={st.node_id}>
                  <td>{st.label || names(st.node_id)}</td>
                  <td>{st.reached}</td>
                  <td>{pct(st.reached / r.outcome.entered)}</td>
                  <td>{st.done}</td>
                  <td>{st.skipped}</td>
                  <td>{st.failed}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {r.emails.length > 0 && (
            <>
              <h3>Emails</h3>
              <table className="table" aria-label="Email results">
                <thead>
                  <tr>
                    <th>Email</th>
                    <th>Sent</th>
                    <th>Delivered</th>
                    <th>Bounced</th>
                    <th>Opened</th>
                    <th>Clicked</th>
                    <th>Click rate</th>
                  </tr>
                </thead>
                <tbody>
                  {r.emails.map((e) => (
                    <tr key={e.node_id}>
                      <td>
                        {e.subject ?? names(e.node_id)}
                        <div className="small muted">{e.label || names(e.node_id)}</div>
                      </td>
                      <td>{e.sent}</td>
                      <td>
                        {e.delivered} <span className="small muted">({pct(e.delivery_rate)})</span>
                      </td>
                      <td>{e.bounced}</td>
                      <td>{e.track_opens ? `${e.opened} (${pct(e.open_rate)})` : "Not tracked"}</td>
                      <td>{e.clicked}</td>
                      <td>{pct(e.click_rate)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="small muted">
                Sent means accepted by the email provider; delivered includes complaints; opens and clicks
                count each email once. Rates are of delivered emails.
              </p>
            </>
          )}
          <h3>By day ({r.period.time_zone})</h3>
          <table className="table" aria-label="Entries by day">
            <thead>
              <tr>
                <th>Day</th>
                <th>Entered</th>
                <th>Goal reached since</th>
              </tr>
            </thead>
            <tbody>
              {r.by_day.map((d) => (
                <tr key={d.day}>
                  <td>{d.day}</td>
                  <td>{d.entered}</td>
                  <td>{d.goal_reached}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </div>
  );
}
