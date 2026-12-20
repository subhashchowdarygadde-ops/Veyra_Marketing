"use client";

import { useEffect, useState, type FormEvent } from "react";
import { Badge, DateTime, EmptyState, ErrorAlert, Field, Notice, PageHeader } from "@/components/ui";
import { ApiError, del, get, patch, post, type TrackingSite } from "@/lib/api";
import { useSession } from "@/lib/session";
import { useAction, useLoad } from "@/lib/use-async";

const EMPTY = { name: "", origins: "", consent_mode: "opt_in" as TrackingSite["consent_mode"] };

function snippet(origin: string, s: TrackingSite) {
  return [
    `<script src="${origin}/t.js" data-key="${s.public_key}" data-consent="${s.consent_mode}" async></script>`,
    s.consent_mode === "opt_in"
      ? `<!-- From your consent banner, once the visitor agrees: veyra("consent", "granted") -->`
      : `<!-- From your consent banner, if the visitor says no: veyra("consent", "denied") -->`,
  ].join("\n");
}

export default function WebsiteTrackingPage() {
  const { permissions, organization } = useSession();
  const canManage = permissions.has("developers.manage");
  const sites = useLoad(() => get<TrackingSite[]>("/tracking-sites"));
  const action = useAction();
  const [form, setForm] = useState(EMPTY);
  const [origin, setOrigin] = useState("");
  const [deleting, setDeleting] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  useEffect(() => setOrigin(window.location.origin), []);
  const fields = action.error instanceof ApiError ? action.error.fieldErrors() : {};

  async function create(e: FormEvent) {
    e.preventDefault();
    const created = await action.run(() =>
      post("/tracking-sites", {
        name: form.name,
        allowed_origins: form.origins
          .split(/[\s,]+/)
          .map((o) => o.trim())
          .filter(Boolean),
        consent_mode: form.consent_mode,
      }),
    );
    if (created) {
      setForm(EMPTY);
      await sites.reload();
    }
  }

  async function setStatus(s: TrackingSite, status: TrackingSite["status"]) {
    if (await action.run(() => patch(`/tracking-sites/${s.id}`, { status }))) await sites.reload();
  }

  async function remove(id: string) {
    if (await action.run(() => del(`/tracking-sites/${id}`))) {
      setDeleting(null);
      await sites.reload();
    }
  }

  async function copy(s: TrackingSite) {
    await navigator.clipboard.writeText(snippet(origin, s));
    setCopied(s.id);
  }

  return (
    <>
      <PageHeader
        title="Website tracking"
        description="Record page views and events from your own websites on contacts' timelines. Visitors stay anonymous until they fill in one of your forms."
      />
      {!canManage ? (
        <Notice>You need the Developers permission to manage website tracking.</Notice>
      ) : (
        <>
          <ErrorAlert error={sites.error ?? action.error} />
          <Notice>
            With <strong>Ask first</strong>, the snippet sends nothing and sets no cookie until your consent
            banner calls <code>veyra(&quot;consent&quot;, &quot;granted&quot;)</code>. Browsers with Global
            Privacy Control or Do Not Track are never tracked. Only page paths are kept, never query strings.
          </Notice>
          <form className="section" onSubmit={create}>
            <div className="row" style={{ alignItems: "flex-start", flexWrap: "wrap" }}>
              <Field label="Name" name="site-name" error={fields.name}>
                <input
                  id="site-name"
                  required
                  maxLength={120}
                  value={form.name}
                  onChange={(e) => setForm({ ...form, name: e.target.value })}
                  placeholder="Main website"
                />
              </Field>
              <Field
                label="Site addresses"
                name="site-origins"
                hint="One or more, like https://www.example.com"
                error={fields.allowed_origins ?? fields["allowed_origins.0"]}
              >
                <input
                  id="site-origins"
                  required
                  maxLength={2000}
                  value={form.origins}
                  onChange={(e) => setForm({ ...form, origins: e.target.value })}
                  placeholder="https://www.example.com"
                />
              </Field>
              <Field label="Consent" name="site-consent">
                <select
                  id="site-consent"
                  value={form.consent_mode}
                  onChange={(e) =>
                    setForm({ ...form, consent_mode: e.target.value as TrackingSite["consent_mode"] })
                  }
                >
                  <option value="opt_in">Ask first (opt-in)</option>
                  <option value="opt_out">Track until the visitor says no (opt-out)</option>
                </select>
              </Field>
            </div>
            <button
              className="btn btn-primary"
              type="submit"
              disabled={action.pending || !form.name.trim() || !form.origins.trim()}
            >
              Add website
            </button>
          </form>
          <div className="section">
            {sites.data?.length === 0 ? (
              <EmptyState title="No websites yet">Add a website to get its tracking snippet.</EmptyState>
            ) : (
              sites.data?.map((s) => (
                <div key={s.id} className="card" style={{ marginBottom: 16 }} aria-label={s.name}>
                  <div className="row" style={{ justifyContent: "space-between" }}>
                    <h3 style={{ margin: 0 }}>
                      {s.name}{" "}
                      {s.status === "active" ? <Badge kind="success">Active</Badge> : <Badge>Paused</Badge>}{" "}
                      <Badge>{s.consent_mode === "opt_in" ? "Ask first" : "Opt-out"}</Badge>
                    </h3>
                    <div className="actions">
                      <button
                        className="btn btn-sm btn-ghost"
                        disabled={action.pending}
                        onClick={() => void setStatus(s, s.status === "active" ? "disabled" : "active")}
                      >
                        {s.status === "active" ? "Pause" : "Resume"}
                      </button>
                      {deleting === s.id ? (
                        <>
                          <button
                            className="btn btn-sm btn-danger"
                            disabled={action.pending}
                            onClick={() => void remove(s.id)}
                          >
                            Delete website
                          </button>
                          <button className="btn btn-sm btn-ghost" onClick={() => setDeleting(null)}>
                            Keep
                          </button>
                        </>
                      ) : (
                        <button className="btn btn-sm btn-ghost" onClick={() => setDeleting(s.id)}>
                          Delete
                        </button>
                      )}
                    </div>
                  </div>
                  <p className="small muted">
                    {s.allowed_origins.join(", ")} · {Number(s.event_count).toLocaleString()} events
                    {s.last_event_at && (
                      <>
                        {" "}
                        · last <DateTime value={s.last_event_at} timeZone={organization.time_zone} />
                      </>
                    )}
                  </p>
                  <label className="small" htmlFor={`snippet-${s.id}`}>
                    Paste before &lt;/head&gt; on every page
                  </label>
                  <textarea
                    id={`snippet-${s.id}`}
                    readOnly
                    rows={3}
                    style={{ width: "100%", fontFamily: "monospace", fontSize: 12 }}
                    value={snippet(origin, s)}
                  />
                  <div className="row">
                    <button className="btn btn-sm" onClick={() => void copy(s)}>
                      Copy snippet
                    </button>
                    {copied === s.id && (
                      <span className="small muted" role="status">
                        Copied
                      </span>
                    )}
                  </div>
                  <p className="small muted">
                    Custom events:{" "}
                    <code>veyra(&quot;track&quot;, &quot;trial_started&quot;, {'{ plan: "pro" }'})</code>.
                    VEYRA forms on the same site link the visitor to the contact.
                  </p>
                </div>
              ))
            )}
          </div>
        </>
      )}
    </>
  );
}
