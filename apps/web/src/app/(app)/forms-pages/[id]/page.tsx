"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useEffect, useState } from "react";
import { FormBuilder, FormStatusBadge } from "@/components/form-builder";
import { Badge, DateTime, EmptyState, ErrorAlert, PageHeader } from "@/components/ui";
import {
  api,
  get,
  post,
  type ContactList,
  type CustomField,
  type Form,
  type FormSubmission,
  type Tag,
  type Topic,
} from "@/lib/api";
import { useSession } from "@/lib/session";
import { useAction, useLoad } from "@/lib/use-async";

type Tab = "build" | "share" | "submissions";
const SUBMISSION_STATUS: Record<
  FormSubmission["status"],
  { label: string; kind?: "success" | "warning" | "danger" }
> = {
  accepted: { label: "Accepted", kind: "success" },
  pending_confirmation: { label: "Waiting for confirmation", kind: "warning" },
  confirmed: { label: "Confirmed", kind: "success" },
  spam: { label: "Spam", kind: "danger" },
};

export default function FormPage() {
  const { id } = useParams<{ id: string }>();
  const { permissions, organization } = useSession();
  const canWrite = permissions.has("forms.write");
  const canPublish = permissions.has("forms.publish");
  const canSeeContacts = permissions.has("contacts.read");
  const canExport = canSeeContacts && permissions.has("contacts.export");
  const loaded = useLoad(() => get<Form>(`/forms/${id}`), [id]);
  const refs = useLoad(async () => {
    const [customFields, topics, lists, tags] = await Promise.all([
      get<CustomField[]>("/custom-fields"),
      get<Topic[]>("/subscription-topics"),
      get<ContactList[]>("/lists"),
      get<Tag[]>("/tags"),
    ]);
    return { customFields, topics, lists, tags };
  });
  const [form, setForm] = useState<Form | null>(null);
  const [tab, setTab] = useState<Tab>("build");
  const action = useAction();
  useEffect(() => setForm(loaded.data), [loaded.data]);

  async function act(what: "publish" | "unpublish" | "archive" | "restore") {
    const f = await action.run(() => post<Form>(`/forms/${id}/${what}`));
    if (f) setForm(f);
  }

  if (!form) return <ErrorAlert error={loaded.error} />;
  return (
    <>
      <PageHeader
        title={form.name}
        description={
          form.published_version
            ? `Version ${form.published_version} is live${form.has_changes ? "; you have changes that are not published yet" : ""}.`
            : "Not published yet: visitors cannot use this form."
        }
        actions={
          <>
            {canPublish && form.status !== "archived" && (form.status === "draft" || form.has_changes) && (
              <button
                className="btn btn-primary"
                onClick={() => void act("publish")}
                disabled={action.pending}
              >
                {form.published_version ? "Publish changes" : "Publish"}
              </button>
            )}
            {canPublish && form.status === "published" && (
              <button className="btn" onClick={() => void act("unpublish")} disabled={action.pending}>
                Unpublish
              </button>
            )}
            {canWrite && form.status !== "archived" && (
              <button className="btn btn-ghost" onClick={() => void act("archive")} disabled={action.pending}>
                Archive
              </button>
            )}
            {canWrite && form.status === "archived" && (
              <button className="btn" onClick={() => void act("restore")} disabled={action.pending}>
                Restore
              </button>
            )}
          </>
        }
      />
      <ErrorAlert error={action.error ?? refs.error} />
      <dl className="stats">
        <div>
          <dt>Status</dt>
          <dd>
            <FormStatusBadge status={form.status} />
          </dd>
        </div>
        <div>
          <dt>Views</dt>
          <dd>{form.view_count.toLocaleString()}</dd>
        </div>
        <div>
          <dt>Submissions</dt>
          <dd>{form.submission_count.toLocaleString()}</dd>
        </div>
        <div>
          <dt>Conversion</dt>
          <dd>{form.view_count ? `${Math.round((form.submission_count / form.view_count) * 100)}%` : "—"}</dd>
        </div>
      </dl>
      <div className="tabs" role="tablist" aria-label="Form">
        {(["build", "share", "submissions"] as const).map((t) => (
          <button key={t} role="tab" aria-selected={tab === t} className="tab" onClick={() => setTab(t)}>
            {t === "build" ? "Build" : t === "share" ? "Share" : "Submissions"}
          </button>
        ))}
      </div>
      {tab === "build" &&
        (refs.data ? (
          <FormBuilder key={form.id} form={form} {...refs.data} canWrite={canWrite} onSaved={setForm} />
        ) : (
          <p className="muted">Loading…</p>
        ))}
      {tab === "share" && <Share form={form} />}
      {tab === "submissions" &&
        (canSeeContacts ? (
          <Submissions form={form} canExport={canExport} timeZone={organization.time_zone} />
        ) : (
          <EmptyState title="You can't see submissions">
            Submissions hold personal data; your role cannot view contacts.
          </EmptyState>
        ))}
    </>
  );
}

function Share({ form }: { form: Form }) {
  const [origin, setOrigin] = useState("");
  useEffect(() => setOrigin(window.location.origin), []);
  const hosted = `${origin}/f/${form.public_key}`;
  const snippet = `<div data-veyra-form="${form.public_key}"></div>\n<script src="${origin}/embed.js" async></script>`;
  // The address of this app, known only in the browser; nothing is shown until it is.
  if (!origin) return null;
  if (!form.published_version)
    return (
      <EmptyState title="Publish the form to share it">
        Once published, you get a hosted page and a snippet to embed the form in your website.
      </EmptyState>
    );
  return (
    <div className="section">
      {form.status !== "published" && (
        <p className="alert alert-warning">
          The form is not published at the moment, so these links show “not available”.
        </p>
      )}
      <h2>Hosted page</h2>
      <p>
        <a href={hosted} target="_blank" rel="noreferrer">
          {hosted}
        </a>
      </p>
      <h2>Embed in your website</h2>
      <p className="small muted">
        Paste this where the form should appear. The site must be listed under Embedding in the Build tab. The
        form inherits your page&apos;s fonts; no frames or cookies are used.
      </p>
      <label htmlFor="embed-snippet" className="sr-only">
        Embed code
      </label>
      <textarea
        id="embed-snippet"
        className="mono"
        rows={3}
        readOnly
        value={snippet}
        onFocus={(e) => e.target.select()}
      />
      {form.settings.allowed_origins.length === 0 && (
        <p className="small">
          <Badge kind="warning">No sites yet</Badge> Add your site&apos;s address in the Build tab, then
          publish.
        </p>
      )}
    </div>
  );
}

function Submissions({ form, canExport, timeZone }: { form: Form; canExport: boolean; timeZone: string }) {
  const [items, setItems] = useState<FormSubmission[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [spam, setSpam] = useState(false);
  const action = useAction();
  const columns = form.definition.fields.filter((f) => f.type !== "hidden").slice(0, 4);

  async function load(next?: string) {
    const res = await action.run(() =>
      api<FormSubmission[]>(
        "GET",
        `/forms/${form.id}/submissions?limit=50${spam ? "&include_spam=true" : ""}${next ? `&cursor=${encodeURIComponent(next)}` : ""}`,
      ),
    );
    if (!res) return;
    setItems((m) => (next ? [...m, ...res.data] : res.data));
    setCursor((res.meta.next_cursor as string | null) ?? null);
  }
  useEffect(() => {
    void load();
  }, [form.id, spam]);

  const show = (v: unknown) =>
    Array.isArray(v) ? v.join(", ") : typeof v === "boolean" ? (v ? "Yes" : "No") : String(v ?? "");
  return (
    <div className="section">
      <div className="row" style={{ justifyContent: "space-between" }}>
        <label className="row small">
          <input type="checkbox" checked={spam} onChange={(e) => setSpam(e.target.checked)} /> Include spam
        </label>
        {canExport && (
          <a className="btn btn-sm" href={`/api/v1/forms/${form.id}/submissions/export`}>
            Download CSV
          </a>
        )}
      </div>
      <ErrorAlert error={action.error} />
      {items.length === 0 && !action.pending ? (
        <EmptyState title="No submissions yet" />
      ) : (
        <table className="table">
          <thead>
            <tr>
              <th>Submitted</th>
              <th>Status</th>
              {columns.map((c) => (
                <th key={c.id}>{c.label}</th>
              ))}
              <th>Contact</th>
            </tr>
          </thead>
          <tbody>
            {items.map((s) => (
              <tr key={s.id}>
                <td>
                  <DateTime value={s.created_at} timeZone={timeZone} />
                </td>
                <td>
                  <Badge kind={SUBMISSION_STATUS[s.status].kind}>{SUBMISSION_STATUS[s.status].label}</Badge>
                  {s.spam_reason && (
                    <div className="small muted">
                      {s.spam_reason === "honeypot" ? "Hidden field filled" : "Sent too fast"}
                    </div>
                  )}
                </td>
                {columns.map((c) => (
                  <td key={c.id}>{show(s.data?.[c.id])}</td>
                ))}
                <td>
                  {s.contact_id ? (
                    <Link href={`/audience/contacts/${s.contact_id}`}>Open</Link>
                  ) : (
                    <span className="muted">—</span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {cursor && (
        <button className="btn btn-sm" onClick={() => void load(cursor)} disabled={action.pending}>
          Load more
        </button>
      )}
    </div>
  );
}
