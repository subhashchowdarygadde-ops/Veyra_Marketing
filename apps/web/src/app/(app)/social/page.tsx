"use client";

import { useEffect, useMemo, useState } from "react";
import { WritingAssist } from "@/components/writing-assist";
import { Badge, DateTime, ErrorAlert, Field, Notice, PageHeader } from "@/components/ui";
import {
  ApiError,
  get,
  patch,
  post,
  uploadFile,
  type Asset,
  type Brand,
  type SocialNetwork,
  type SocialNetworkRules,
  type SocialPost,
  type SocialConnection,
  type SocialPostDetail,
  type SocialPostStatus,
  type SocialPublication,
  type SocialPublishStatus,
} from "@/lib/api";
import { useSession } from "@/lib/session";
import { useAction, useLoad } from "@/lib/use-async";
import { isoToZoned, zonedToIso } from "@/lib/zoned-time";

const STATUS: Record<SocialPostStatus, { label: string; kind?: "accent" | "success" | "warning" }> = {
  draft: { label: "Draft" },
  in_review: { label: "In review", kind: "warning" },
  approved: { label: "Approved", kind: "success" },
  archived: { label: "Archived" },
};
const PUBLISH: Record<
  SocialPublishStatus,
  { label: string; kind?: "accent" | "success" | "warning" | "danger" }
> = {
  scheduled: { label: "Scheduled", kind: "accent" },
  publishing: { label: "Publishing", kind: "warning" },
  published: { label: "Published", kind: "success" },
  partially_published: { label: "Partly published", kind: "warning" },
  failed: { label: "Failed", kind: "danger" },
};
const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/** A plain calendar date ("2027-03-01") moved by whole days. */
function addDays(date: string, days: number) {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y!, m! - 1, d! + days)).toISOString().slice(0, 10);
}

/** The Monday-to-Sunday weeks that cover a month ("2027-03"). */
function monthGrid(month: string) {
  const first = `${month}-01`;
  const [y, m] = month.split("-").map(Number);
  const weekday = (new Date(Date.UTC(y!, m! - 1, 1)).getUTCDay() + 6) % 7;
  const start = addDays(first, -weekday);
  const days: string[] = [];
  for (let i = 0; i < 42; i++) days.push(addDays(start, i));
  return days;
}

function shiftMonth(month: string, by: number) {
  const [y, m] = month.split("-").map(Number);
  return new Date(Date.UTC(y!, m! - 1 + by, 1)).toISOString().slice(0, 7);
}

export default function SocialPage() {
  const { permissions, organization } = useSession();
  const tz = organization.time_zone;
  const canWrite = permissions.has("social.write");
  const today = isoToZoned(new Date().toISOString(), tz).slice(0, 10);
  const [month, setMonth] = useState(today.slice(0, 7));
  const [brandFilter, setBrandFilter] = useState("");
  const [openId, setOpenId] = useState<string | null>(null);
  const [creating, setCreating] = useState<{ date: string | null } | null>(null);
  const days = useMemo(() => monthGrid(month), [month]);
  const from = zonedToIso(`${days[0]}T00:00`, tz);
  const to = zonedToIso(`${addDays(days[days.length - 1]!, 1)}T00:00`, tz);

  const brands = useLoad(() => get<Brand[]>("/brands"));
  const networks = useLoad(() => get<SocialNetworkRules[]>("/social-networks"));
  const posts = useLoad(
    () =>
      get<SocialPost[]>(
        `/social-posts?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}${brandFilter ? `&brand_id=${brandFilter}` : ""}`,
      ),
    [from, to, brandFilter],
  );
  const active = brands.data?.filter((b) => !b.archived_at) ?? [];
  const brandName = (id: string) => brands.data?.find((b) => b.id === id)?.name ?? "";
  const byDay = new Map<string, SocialPost[]>();
  for (const p of posts.data ?? []) {
    if (!p.scheduled_at) continue;
    const day = isoToZoned(p.scheduled_at, tz).slice(0, 10);
    byDay.set(day, [...(byDay.get(day) ?? []), p]);
  }
  const unscheduled = (posts.data ?? []).filter((p) => !p.scheduled_at);
  const monthLabel = new Intl.DateTimeFormat(undefined, {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(`${month}-01T00:00:00Z`));
  const label = (p: SocialPost) => p.body.trim().slice(0, 40) || "(no text yet)";

  return (
    <>
      <PageHeader
        title="Social"
        description={`Write a post once for several networks, check it against each network's rules, send it for review and plan it on the calendar. Times are in ${tz}.`}
        actions={
          canWrite && (
            <button className="btn btn-primary" onClick={() => setCreating({ date: null })}>
              New post
            </button>
          )
        }
      />
      <Notice kind="info">
        Publishing to the networks needs connected accounts, which are not available yet. Approved posts wait
        on the calendar; nothing is posted for you.
      </Notice>
      <ErrorAlert error={posts.error ?? brands.error ?? networks.error} />

      {creating && networks.data && (
        <NewPost
          brands={active}
          rules={networks.data}
          date={creating.date}
          tz={tz}
          onCancel={() => setCreating(null)}
          onCreated={(id) => {
            setCreating(null);
            setOpenId(id);
            void posts.reload();
          }}
        />
      )}

      {openId && networks.data && (
        <PostEditor
          key={openId}
          id={openId}
          rules={networks.data}
          tz={tz}
          brandName={brandName}
          onClose={() => setOpenId(null)}
          onChanged={() => void posts.reload()}
        />
      )}

      <div className="section">
        <div className="row" style={{ justifyContent: "space-between" }}>
          <div className="row">
            <button
              className="btn btn-sm"
              aria-label="Previous month"
              onClick={() => setMonth(shiftMonth(month, -1))}
            >
              ‹
            </button>
            <h2 style={{ margin: 0 }} aria-live="polite">
              {monthLabel}
            </h2>
            <button
              className="btn btn-sm"
              aria-label="Next month"
              onClick={() => setMonth(shiftMonth(month, 1))}
            >
              ›
            </button>
            <button className="btn btn-ghost btn-sm" onClick={() => setMonth(today.slice(0, 7))}>
              Today
            </button>
          </div>
          {active.length > 1 && (
            <select aria-label="Brand" value={brandFilter} onChange={(e) => setBrandFilter(e.target.value)}>
              <option value="">All brands</option>
              {active.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
          )}
        </div>
        <div className="social-calendar" role="grid" aria-label={`Posts in ${monthLabel}`}>
          {WEEKDAYS.map((d) => (
            <div key={d} className="social-weekday" role="columnheader">
              {d}
            </div>
          ))}
          {days.map((day) => (
            <div
              key={day}
              role="gridcell"
              aria-label={day}
              className={`social-day${day.slice(0, 7) !== month ? " social-day-out" : ""}${day === today ? " social-day-today" : ""}`}
            >
              <div className="row" style={{ justifyContent: "space-between" }}>
                <span className="small">{Number(day.slice(8))}</span>
                {canWrite && day >= today && (
                  <button
                    className="btn btn-ghost btn-sm social-add"
                    aria-label={`New post on ${day}`}
                    onClick={() => setCreating({ date: day })}
                  >
                    +
                  </button>
                )}
              </div>
              {(byDay.get(day) ?? []).map((p) => (
                <button
                  key={p.id}
                  className={`social-chip social-${p.status}`}
                  onClick={() => setOpenId(p.id)}
                >
                  {isoToZoned(p.scheduled_at!, tz).slice(11, 16)} {label(p)}
                </button>
              ))}
            </div>
          ))}
        </div>
      </div>

      <div className="section">
        <h2>Not scheduled</h2>
        {unscheduled.length === 0 ? (
          <p className="small muted">Every post has a time.</p>
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>Post</th>
                <th>Networks</th>
                <th>Brand</th>
                <th>Status</th>
                <th>Changed</th>
              </tr>
            </thead>
            <tbody>
              {unscheduled.map((p) => (
                <tr key={p.id}>
                  <td>
                    <button className="link-button" onClick={() => setOpenId(p.id)}>
                      {label(p)}
                    </button>
                  </td>
                  <td>
                    {p.networks.map((n) => networks.data?.find((r) => r.key === n)?.label ?? n).join(", ")}
                  </td>
                  <td>{brandName(p.brand_id)}</td>
                  <td>
                    <StatusBadge post={p} />
                  </td>
                  <td>
                    <DateTime value={p.updated_at} timeZone={tz} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </>
  );
}

function StatusBadge({ post }: { post: SocialPost }) {
  const s = post.publish_status ? PUBLISH[post.publish_status] : STATUS[post.status];
  return (
    <span className="row" style={{ gap: 4 }}>
      <Badge kind={s.kind}>{s.label}</Badge>
      {post.issue_count > 0 && post.status === "draft" && (
        <Badge kind="danger">
          {post.issue_count} {post.issue_count === 1 ? "issue" : "issues"}
        </Badge>
      )}
    </span>
  );
}

function NewPost({
  brands,
  rules,
  date,
  tz,
  onCancel,
  onCreated,
}: {
  brands: Brand[];
  rules: SocialNetworkRules[];
  date: string | null;
  tz: string;
  onCancel: () => void;
  onCreated: (id: string) => void;
}) {
  const [brandId, setBrandId] = useState(brands.find((b) => b.is_default)?.id ?? brands[0]?.id ?? "");
  const [nets, setNets] = useState<SocialNetwork[]>(["linkedin"]);
  const create = useAction();
  const errors = create.error instanceof ApiError ? create.error.fieldErrors() : {};
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const p = await create.run(() =>
      post<SocialPostDetail>("/social-posts", {
        brand_id: brandId,
        networks: nets,
        scheduled_at: date ? zonedToIso(`${date}T09:00`, tz) : null,
      }),
    );
    if (p) onCreated(p.id);
  }
  return (
    <form className="section" aria-label="New post" onSubmit={(e) => void submit(e)} noValidate>
      <h2>New post{date ? ` on ${date}` : ""}</h2>
      <ErrorAlert error={create.error} />
      <div className="grid-2">
        <Field label="Brand" name="post-brand" error={errors.brand_id}>
          <select id="post-brand" value={brandId} onChange={(e) => setBrandId(e.target.value)}>
            {brands.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </select>
        </Field>
        <NetworkPicker rules={rules} value={nets} onChange={setNets} error={errors.networks} />
      </div>
      <div className="row">
        <button className="btn btn-primary" disabled={create.pending || nets.length === 0}>
          Create draft
        </button>
        <button type="button" className="btn btn-ghost" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function NetworkPicker({
  rules,
  value,
  onChange,
  error,
  disabled,
}: {
  rules: SocialNetworkRules[];
  value: SocialNetwork[];
  onChange: (v: SocialNetwork[]) => void;
  error?: string;
  disabled?: boolean;
}) {
  return (
    <fieldset className="field">
      <legend className="label">Networks</legend>
      <div className="row">
        {rules.map((r) => (
          <label key={r.key} className="checkbox">
            <input
              type="checkbox"
              disabled={disabled}
              checked={value.includes(r.key)}
              onChange={(e) =>
                onChange(e.target.checked ? [...value, r.key] : value.filter((n) => n !== r.key))
              }
            />{" "}
            {r.label}
          </label>
        ))}
      </div>
      {error && (
        <span className="error" role="alert">
          {error}
        </span>
      )}
    </fieldset>
  );
}

function PostEditor({
  id,
  rules,
  tz,
  brandName,
  onClose,
  onChanged,
}: {
  id: string;
  rules: SocialNetworkRules[];
  tz: string;
  brandName: (id: string) => string;
  onClose: () => void;
  onChanged: () => void;
}) {
  const { permissions, me } = useSession();
  const loaded = useLoad(() => get<SocialPostDetail>(`/social-posts/${id}`), [id]);
  const [post_, setPost] = useState<SocialPostDetail | null>(null);
  const p = post_ ?? loaded.data;
  const [form, setForm] = useState<{
    networks: SocialNetwork[];
    body: string;
    media: string[];
    link: string;
    when: string;
  } | null>(null);
  useEffect(() => {
    if (p && !form)
      setForm({
        networks: p.networks,
        body: p.body,
        media: p.media_file_ids,
        link: p.link_url ?? "",
        when: p.scheduled_at ? isoToZoned(p.scheduled_at, tz) : "",
      });
  }, [p, form, tz]);
  const [counts, setCounts] = useState<Record<string, number>>({});
  useEffect(() => {
    if (!form) return;
    const t = setTimeout(() => {
      void post<Record<string, number>>("/social-networks/count", {
        body: form.body,
        link_url: form.link || null,
      })
        .then(setCounts)
        .catch(() => setCounts({}));
    }, 250);
    return () => clearTimeout(t);
  }, [form?.body, form?.link]);
  const [note, setNote] = useState("");
  const [browsing, setBrowsing] = useState(false);
  const library = useLoad(
    async () =>
      browsing && p
        ? (await get<Asset[]>("/assets?kind=image&limit=48")).filter(
            (a) => a.brand_id === null || a.brand_id === p.brand_id,
          )
        : null,
    [browsing, p?.brand_id],
  );
  const action = useAction();
  const errors = action.error instanceof ApiError ? action.error.fieldErrors() : {};
  if (!p || !form)
    return (
      <div className="section">
        <ErrorAlert error={loaded.error} />
        {!loaded.error && <p className="small">Loading…</p>}
      </div>
    );

  const editable = permissions.has("social.write") && p.status !== "archived" && !p.publish_status;
  const canReview = permissions.has("social.publish") && p.status === "in_review";
  const ownSubmission = p.submitted_by === me.id;
  const dirty =
    form.body !== p.body ||
    form.link !== (p.link_url ?? "") ||
    form.networks.join() !== p.networks.join() ||
    form.media.join() !== p.media_file_ids.join() ||
    form.when !== (p.scheduled_at ? isoToZoned(p.scheduled_at, tz) : "");

  async function act(fn: () => Promise<SocialPostDetail>) {
    const next = await action.run(fn);
    if (next) {
      setPost(next);
      setForm(null);
      onChanged();
    }
    return next;
  }
  const save = () =>
    act(() =>
      patch<SocialPostDetail>(`/social-posts/${id}`, {
        networks: form.networks,
        body: form.body,
        media_file_ids: form.media,
        link_url: form.link.trim() || null,
        scheduled_at: form.when ? zonedToIso(form.when, tz) : null,
        version: p.version,
      }),
    );

  return (
    <section className="section social-editor" aria-label="Post">
      <div className="row" style={{ justifyContent: "space-between" }}>
        <h2 style={{ margin: 0 }}>
          Post · {brandName(p.brand_id)} <StatusBadge post={p} />
        </h2>
        <button className="btn btn-ghost btn-sm" onClick={onClose}>
          Close
        </button>
      </div>
      <ErrorAlert error={action.error} />
      {p.review_note && p.status === "draft" && (
        <Notice kind="warning">Changes requested: {p.review_note}</Notice>
      )}
      {p.status === "approved" && (
        <Notice>
          Approved <DateTime value={p.approved_at} timeZone={tz} />. Editing it sends it back to draft.
        </Notice>
      )}
      <NetworkPicker
        rules={rules}
        value={form.networks}
        disabled={!editable}
        error={errors.networks}
        onChange={(networks) => setForm({ ...form, networks })}
      />
      <Field label="Text" name="post-body" error={errors.body}>
        <textarea
          id="post-body"
          rows={6}
          value={form.body}
          readOnly={!editable}
          onChange={(e) => setForm({ ...form, body: e.target.value })}
        />
      </Field>
      {editable && (
        <WritingAssist
          brandId={p.brand_id}
          text={form.body}
          tasks={["social", "rewrite", "shorten"]}
          onUse={(body) => setForm({ ...form, body })}
        />
      )}
      <div className="row small" aria-label="Characters per network" data-testid="post-counts">
        {form.networks.map((n) => {
          const r = rules.find((x) => x.key === n)!;
          const c = counts[n] ?? 0;
          return (
            <span key={n} className={c > r.maxChars ? "error" : "muted"}>
              {r.label} {c}/{r.maxChars}
            </span>
          );
        })}
      </div>
      <div className="grid-2">
        <Field label="Link (optional)" name="post-link" error={errors.link_url} hint="An https:// address.">
          <input
            id="post-link"
            type="url"
            value={form.link}
            readOnly={!editable}
            onChange={(e) => setForm({ ...form, link: e.target.value })}
          />
        </Field>
        <Field
          label={`Time (${tz})`}
          name="post-when"
          error={errors.scheduled_at}
          hint="Leave empty to plan it later."
        >
          <input
            id="post-when"
            type="datetime-local"
            value={form.when}
            readOnly={!editable}
            onChange={(e) => setForm({ ...form, when: e.target.value })}
          />
        </Field>
      </div>
      <div className="field">
        <span className="label">Images</span>
        <div className="asset-picker" aria-label="Post images">
          {form.media.map((fid) => (
            <span key={fid} className="asset-pick">
              <img src={`/api/v1/files/${fid}/content`} alt="" />
              {editable && (
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => setForm({ ...form, media: form.media.filter((m) => m !== fid) })}
                >
                  Remove
                </button>
              )}
            </span>
          ))}
          {form.media.length === 0 && <span className="small muted">No images.</span>}
        </div>
        {editable && (
          <div className="row">
            <label className="btn btn-sm">
              Upload image
              <input
                type="file"
                accept="image/png,image/jpeg,image/gif,image/webp"
                className="sr-only"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file)
                    void action
                      .run(() => uploadFile(file, "asset", p.brand_id))
                      .then((fid) => fid && setForm((f) => f && { ...f, media: [...f.media, fid] }));
                }}
              />
            </label>
            <button type="button" className="btn btn-sm" onClick={() => setBrowsing(!browsing)}>
              {browsing ? "Close library" : "Choose from library"}
            </button>
          </div>
        )}
        {browsing && (
          <div className="asset-picker" role="list" aria-label="Image library">
            {library.data?.length === 0 && <span className="small muted">No images in the library yet.</span>}
            {library.data?.map((a) => (
              <button
                key={a.id}
                type="button"
                role="listitem"
                className="asset-pick"
                aria-label={`Use ${a.name}`}
                onClick={() => {
                  if (!form.media.includes(a.id)) setForm({ ...form, media: [...form.media, a.id] });
                  setBrowsing(false);
                }}
              >
                <img src={`/api/v1/files/${a.id}/content`} alt="" />
              </button>
            ))}
          </div>
        )}
      </div>

      {p.issues.length > 0 && !dirty && (
        <div className="alert alert-warning" role="status" aria-label="Issues">
          <strong>Fix before review:</strong>
          <ul>
            {p.issues.map((i, n) => (
              <li key={n}>{i.message}</li>
            ))}
          </ul>
        </div>
      )}

      <div className="row">
        {editable && (
          <button className="btn btn-primary" disabled={!dirty || action.pending} onClick={() => void save()}>
            Save
          </button>
        )}
        {editable && p.status === "draft" && (
          <button
            className="btn"
            disabled={dirty || action.pending || p.issues.length > 0}
            onClick={() => void act(() => post<SocialPostDetail>(`/social-posts/${id}/submit`))}
          >
            Send for review
          </button>
        )}
        {canReview && !ownSubmission && (
          <button
            className="btn btn-primary"
            disabled={action.pending}
            onClick={() => void act(() => post<SocialPostDetail>(`/social-posts/${id}/approve`))}
          >
            Approve
          </button>
        )}
        {permissions.has("social.write") && (
          <button
            className="btn btn-ghost"
            disabled={action.pending}
            onClick={() =>
              void act(() =>
                post<SocialPostDetail>(
                  `/social-posts/${id}/${p.status === "archived" ? "restore" : "archive"}`,
                ),
              )
            }
          >
            {p.status === "archived" ? "Restore" : "Archive"}
          </button>
        )}
      </div>
      {p.status === "approved" && (
        <PublishingPanel
          post={p}
          tz={tz}
          onChanged={(next) => {
            setPost(next);
            setForm(null);
            onChanged();
          }}
        />
      )}
      {canReview && ownSubmission && (
        <p className="small muted">
          You sent this for review, so someone else with permission to publish approves it.
        </p>
      )}
      {canReview && (
        <div className="row">
          <Field label="Ask for changes" name="review-note">
            <input id="review-note" value={note} maxLength={1000} onChange={(e) => setNote(e.target.value)} />
          </Field>
          <button
            className="btn"
            disabled={!note.trim() || action.pending}
            onClick={() =>
              void act(() => post<SocialPostDetail>(`/social-posts/${id}/request-changes`, { note })).then(
                (r) => r && setNote(""),
              )
            }
          >
            Send back
          </button>
        </div>
      )}
    </section>
  );
}

/**
 * Publishing (launch readiness): an approved post is scheduled on every network it is for, and only
 * when each is connected. A network shows Published only once its provider confirmed it.
 */
function PublishingPanel({
  post: p,
  tz,
  onChanged,
}: {
  post: SocialPostDetail;
  tz: string;
  onChanged: (next: SocialPostDetail) => void;
}) {
  const { permissions } = useSession();
  const connections = useLoad(() => get<SocialConnection[]>("/social-connections"));
  const publications = useLoad(
    () => get<SocialPublication[]>(`/social-posts/${p.id}/publications`),
    [p.id, p.publish_status],
  );
  const action = useAction();
  const mine = (connections.data ?? []).filter((c) => p.networks.includes(c.network));
  const missing = mine.filter((c) => c.status !== "connected");
  const canPublish = permissions.has("social.publish");

  async function schedule() {
    if (await action.run(() => post(`/social-posts/${p.id}/schedule`)))
      onChanged(await get<SocialPostDetail>(`/social-posts/${p.id}`));
  }
  async function unschedule() {
    const next = await action.run(() => post<SocialPostDetail>(`/social-posts/${p.id}/unschedule`));
    if (next) onChanged(next);
  }

  return (
    <div className="section" aria-label="Publishing">
      <h3>Publishing</h3>
      <ErrorAlert error={action.error} />
      {!p.publish_status && missing.length > 0 && (
        <Notice kind="info">
          Publishing is not available yet for {missing.map((m) => m.label).join(", ")}: no account is
          connected. The post stays approved on the calendar, and nothing is posted.
        </Notice>
      )}
      {!p.publish_status && missing.length === 0 && connections.data && (
        <p className="small">
          {p.scheduled_at ? (
            <>
              Ready to schedule for <DateTime value={p.scheduled_at} timeZone={tz} />.
            </>
          ) : (
            "Choose a time to schedule it."
          )}
        </p>
      )}
      {(publications.data ?? []).length > 0 && (
        <table className="table">
          <thead>
            <tr>
              <th>Network</th>
              <th>Status</th>
              <th>Details</th>
            </tr>
          </thead>
          <tbody>
            {publications.data!.map((x) => (
              <tr key={x.network}>
                <td>{mine.find((m) => m.network === x.network)?.label ?? x.network}</td>
                <td>
                  {x.status === "published" ? "Published" : x.status[0]!.toUpperCase() + x.status.slice(1)}
                </td>
                <td>
                  {x.status === "published" && x.provider_url ? (
                    <a href={x.provider_url} target="_blank" rel="noreferrer noopener">
                      View post
                    </a>
                  ) : x.status === "failed" ? (
                    <span className="error">{x.error_message}</span>
                  ) : (
                    <DateTime value={x.scheduled_at} timeZone={tz} />
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {canPublish && (
        <div className="row">
          {!p.publish_status && (
            <button
              className="btn btn-primary"
              disabled={action.pending || missing.length > 0 || !p.scheduled_at}
              onClick={() => void schedule()}
            >
              Schedule
            </button>
          )}
          {p.publish_status === "scheduled" && (
            <button className="btn" disabled={action.pending} onClick={() => void unschedule()}>
              Unschedule
            </button>
          )}
        </div>
      )}
    </div>
  );
}
