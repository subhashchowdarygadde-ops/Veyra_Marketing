"use client";

import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";
import { BASIS_LABELS, CHANNEL_LABELS, MarketingBadge } from "@/components/audience";
import { ContactMaintenance } from "@/components/contact-merge";
import { ContactTimeline } from "@/components/contact-timeline";
import { Badge, DateTime, ErrorAlert, Field, Notice, PageHeader } from "@/components/ui";
import {
  ApiError,
  LIFECYCLE_STAGES,
  del,
  get,
  patch,
  post,
  type Channel,
  type ConsentState,
  type ContactDetail,
  type ContactList,
  type CustomField,
} from "@/lib/api";
import { useSession } from "@/lib/session";
import { useAction, useLoad } from "@/lib/use-async";

const STANDARD = [
  ["email", "Email"],
  ["phone", "Phone"],
  ["external_id", "External id"],
  ["first_name", "First name"],
  ["last_name", "Last name"],
  ["company_name", "Company"],
  ["job_title", "Job title"],
  ["country", "Country (ISO code)"],
  ["region", "Region"],
  ["city", "City"],
  ["locale", "Language"],
  ["time_zone", "Time zone"],
] as const;

type FormState = Record<string, string>;

function toForm(c: ContactDetail, fields: CustomField[]): FormState {
  const f: FormState = { lifecycle_stage: c.lifecycle_stage, audience_type: c.audience_type ?? "" };
  for (const [k] of STANDARD) f[k] = (c[k] as string | null) ?? "";
  for (const field of fields) {
    const v = c.attributes[field.key];
    f[`attr:${field.key}`] = v === undefined || v === null ? "" : Array.isArray(v) ? v.join(", ") : String(v);
  }
  return f;
}

function CustomInput({
  field,
  value,
  onChange,
}: {
  field: CustomField;
  value: string;
  onChange: (v: string) => void;
}) {
  const id = `attr-${field.key}`;
  if (field.data_type === "single_select" || field.data_type === "boolean") {
    const options =
      field.data_type === "boolean"
        ? [
            { value: "true", label: "Yes" },
            { value: "false", label: "No" },
          ]
        : field.options;
    return (
      <select id={id} value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">—</option>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    );
  }
  return (
    <input
      id={id}
      type={
        field.data_type === "date"
          ? "date"
          : field.data_type === "number"
            ? "number"
            : field.data_type === "url"
              ? "url"
              : "text"
      }
      step="any"
      value={value}
      onChange={(e) => onChange(e.target.value)}
      placeholder={
        field.data_type === "multi_select" ? field.options.map((o) => o.value).join(", ") : undefined
      }
    />
  );
}

/** A signed link to the contact's preference centre, for support to send by hand. */
function PreferenceLink({ contactId }: { contactId: string }) {
  const [link, setLink] = useState<{ url: string; expires_at: string } | null>(null);
  const action = useAction();
  return (
    <div className="small" style={{ margin: "8px 0" }}>
      <ErrorAlert error={action.error} />
      {link ? (
        <>
          <label htmlFor="pref-link">
            Preference centre link (valid until {new Date(link.expires_at).toLocaleDateString()})
          </label>
          <input id="pref-link" readOnly value={link.url} onFocus={(e) => e.target.select()} />
        </>
      ) : (
        <button
          type="button"
          className="btn btn-sm"
          disabled={action.pending}
          onClick={() =>
            void action
              .run(() =>
                post<{ url: string; expires_at: string }>(`/contacts/${contactId}/preference-link`, {
                  brand_id: null,
                }),
              )
              .then((r) => r && setLink(r))
          }
        >
          Get preference centre link
        </button>
      )}
    </div>
  );
}

export default function ContactPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const { permissions } = useSession();
  const canWrite = permissions.has("contacts.write");
  const contact = useLoad(() => get<ContactDetail>(`/contacts/${id}`), [id]);
  const consent = useLoad(() => get<ConsentState>(`/contacts/${id}/consent`), [id]);
  const fieldsDef = useLoad(() => get<CustomField[]>("/custom-fields"));
  const lists = useLoad(() => get<ContactList[]>("/lists"));
  const action = useAction();
  const [notice, setNotice] = useState<string | null>(null);
  const [form, setForm] = useState<FormState | null>(null);
  const errors = action.error instanceof ApiError ? action.error.fieldErrors() : {};

  useEffect(() => {
    if (contact.data && fieldsDef.data) setForm(toForm(contact.data, fieldsDef.data));
  }, [contact.data, fieldsDef.data]);

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!form || !contact.data || !fieldsDef.data) return;
    const body: Record<string, unknown> = { version: contact.data.version };
    for (const [k] of STANDARD) body[k] = form[k]?.trim() || null;
    body.lifecycle_stage = form.lifecycle_stage;
    body.audience_type = form.audience_type || null;
    const attributes: Record<string, unknown> = {};
    for (const f of fieldsDef.data) {
      const raw = form[`attr:${f.key}`] ?? "";
      attributes[f.key] =
        raw === ""
          ? null
          : f.data_type === "multi_select"
            ? raw
                .split(",")
                .map((s) => s.trim())
                .filter(Boolean)
            : raw;
    }
    if (fieldsDef.data.length) body.attributes = attributes;
    if (await action.run(() => patch(`/contacts/${id}`, body))) {
      setNotice("Contact saved.");
      await contact.reload();
    }
  }

  async function remove() {
    if (
      !window.confirm(
        "Delete this contact permanently? Their data is erased; consent proof and suppressions stay.",
      )
    )
      return;
    if (await action.run(() => del(`/contacts/${id}`))) router.replace("/audience/contacts");
  }

  // ----- tags and lists -----
  const [tagName, setTagName] = useState("");
  const [listId, setListId] = useState("");
  async function addTag(e: FormEvent) {
    e.preventDefault();
    if (await action.run(() => post(`/contacts/${id}/tags`, { add_names: [tagName] }))) {
      setTagName("");
      await contact.reload();
    }
  }
  async function change(path: "tags" | "lists", body: Record<string, string[]>) {
    if (await action.run(() => post(`/contacts/${id}/${path}`, body))) {
      setListId("");
      await contact.reload();
    }
  }

  // ----- consent -----
  const [consentForm, setConsentForm] = useState({
    channel: "email" as Channel,
    topic_id: "",
    status: "opted_in",
    basis: "consent",
    note: "",
  });
  async function recordConsent(e: FormEvent) {
    e.preventDefault();
    const ok = await action.run(() =>
      post(`/contacts/${id}/consent`, {
        channel: consentForm.channel,
        topic_id: consentForm.topic_id || null,
        status: consentForm.status,
        basis: consentForm.status === "opted_in" ? consentForm.basis : null,
        note: consentForm.note || undefined,
      }),
    );
    if (ok) {
      setConsentForm({ ...consentForm, note: "" });
      setNotice("Consent recorded.");
      await Promise.all([consent.reload(), contact.reload()]);
    }
  }

  const c = contact.data;
  if (contact.error) return <ErrorAlert error={contact.error} />;
  if (!c || !form || !fieldsDef.data) return <p className="muted">Loading…</p>;
  const canOptIn = permissions.has("compliance.manage");
  const topicChoices =
    consent.data?.topics.filter((t) => t.channel === consentForm.channel && !t.archived) ?? [];

  return (
    <>
      <PageHeader
        title={c.name ?? c.email ?? c.phone ?? c.external_id ?? "Contact"}
        description={`Added ${new Date(c.created_at).toLocaleDateString()} · source: ${c.source}`}
        actions={
          <>
            <Link className="btn btn-ghost" href="/audience/contacts">
              Back to contacts
            </Link>
            {permissions.has("contacts.delete") && (
              <button className="btn btn-danger" onClick={() => void remove()}>
                Delete contact
              </button>
            )}
          </>
        }
      />
      <ErrorAlert error={action.error} />
      {notice && <Notice>{notice}</Notice>}

      <div className="grid-2" style={{ alignItems: "start" }}>
        <form className="section" onSubmit={save} aria-label="Contact details">
          <h2>Details</h2>
          <div className="grid-2">
            {STANDARD.map(([k, label]) => (
              <Field key={k} label={label} name={`f-${k}`} error={errors[k]}>
                <input
                  id={`f-${k}`}
                  value={form[k]}
                  disabled={!canWrite}
                  onChange={(e) => setForm({ ...form, [k]: e.target.value })}
                />
              </Field>
            ))}
            <Field label="Lifecycle stage" name="f-stage">
              <select
                id="f-stage"
                value={form.lifecycle_stage}
                disabled={!canWrite}
                onChange={(e) => setForm({ ...form, lifecycle_stage: e.target.value })}
              >
                {LIFECYCLE_STAGES.map((s) => (
                  <option key={s.value} value={s.value}>
                    {s.label}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Audience" name="f-audience">
              <select
                id="f-audience"
                value={form.audience_type}
                disabled={!canWrite}
                onChange={(e) => setForm({ ...form, audience_type: e.target.value })}
              >
                <option value="">—</option>
                <option value="b2b">Business (B2B)</option>
                <option value="b2c">Consumer (B2C)</option>
              </select>
            </Field>
          </div>
          {fieldsDef.data.length > 0 && (
            <>
              <h3>Custom fields</h3>
              <div className="grid-2">
                {fieldsDef.data.map((f) => (
                  <Field
                    key={f.key}
                    label={f.label}
                    name={`attr-${f.key}`}
                    error={errors[`attributes.${f.key}`]}
                    hint={f.data_type === "multi_select" ? "Separate values with commas" : undefined}
                  >
                    <CustomInput
                      field={f}
                      value={form[`attr:${f.key}`] ?? ""}
                      onChange={(v) => setForm({ ...form, [`attr:${f.key}`]: v })}
                    />
                  </Field>
                ))}
              </div>
            </>
          )}
          {canWrite && (
            <button className="btn btn-primary" type="submit" disabled={action.pending}>
              Save contact
            </button>
          )}
        </form>

        <div>
          <section className="section" aria-label="Marketing consent">
            <h2>Marketing consent</h2>
            <table className="table">
              <tbody>
                {(Object.keys(CHANNEL_LABELS) as Channel[]).map((ch) => (
                  <tr key={ch}>
                    <td>{CHANNEL_LABELS[ch]}</td>
                    <td>
                      <MarketingBadge state={c.marketing?.[ch]} />
                    </td>
                    <td className="small muted">
                      {c.marketing?.[ch]?.basis ? BASIS_LABELS[c.marketing[ch].basis!] : ""}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {consent.data && consent.data.topics.length > 0 && (
              <>
                <h3>Topics</h3>
                <ul className="small">
                  {consent.data.topics.map((t) => (
                    <li key={t.topic_id}>
                      {t.name} ({CHANNEL_LABELS[t.channel]}):{" "}
                      {t.status === "opted_in"
                        ? "subscribed"
                        : t.status === "opted_out"
                          ? "unsubscribed"
                          : "not set"}
                      {t.archived && " · archived"}
                    </li>
                  ))}
                </ul>
              </>
            )}
            {permissions.has("compliance.manage") && <PreferenceLink contactId={id} />}
            {canWrite && (
              <form onSubmit={recordConsent} aria-label="Record consent">
                <h3>Record a change</h3>
                <div className="grid-2">
                  <Field label="Channel" name="cs-channel">
                    <select
                      id="cs-channel"
                      value={consentForm.channel}
                      onChange={(e) =>
                        setConsentForm({ ...consentForm, channel: e.target.value as Channel, topic_id: "" })
                      }
                    >
                      {(Object.keys(CHANNEL_LABELS) as Channel[]).map((ch) => (
                        <option key={ch} value={ch}>
                          {CHANNEL_LABELS[ch]}
                        </option>
                      ))}
                    </select>
                  </Field>
                  <Field label="Scope" name="cs-topic">
                    <select
                      id="cs-topic"
                      value={consentForm.topic_id}
                      onChange={(e) => setConsentForm({ ...consentForm, topic_id: e.target.value })}
                    >
                      <option value="">All marketing on this channel</option>
                      {topicChoices.map((t) => (
                        <option key={t.topic_id} value={t.topic_id}>
                          {t.name}
                        </option>
                      ))}
                    </select>
                  </Field>
                  <Field label="Change" name="cs-status">
                    <select
                      id="cs-status"
                      value={consentForm.status}
                      onChange={(e) => setConsentForm({ ...consentForm, status: e.target.value })}
                    >
                      {canOptIn && <option value="opted_in">Opted in</option>}
                      <option value="opted_out">Opted out</option>
                    </select>
                  </Field>
                  {consentForm.status === "opted_in" && canOptIn && (
                    <Field label="Basis" name="cs-basis" error={errors.basis}>
                      <select
                        id="cs-basis"
                        value={consentForm.basis}
                        onChange={(e) => setConsentForm({ ...consentForm, basis: e.target.value })}
                      >
                        {Object.entries(BASIS_LABELS).map(([v, l]) => (
                          <option key={v} value={v}>
                            {l}
                          </option>
                        ))}
                      </select>
                    </Field>
                  )}
                </div>
                <Field
                  label="How was this given or withdrawn?"
                  name="cs-note"
                  hint="Kept as proof in the consent history"
                >
                  <input
                    id="cs-note"
                    maxLength={1000}
                    value={consentForm.note}
                    onChange={(e) => setConsentForm({ ...consentForm, note: e.target.value })}
                  />
                </Field>
                <button
                  className="btn"
                  type="submit"
                  disabled={action.pending || (consentForm.status === "opted_in" && !canOptIn)}
                >
                  Record consent
                </button>
                {!canOptIn && (
                  <p className="small muted">Recording an opt-in needs the compliance permission.</p>
                )}
              </form>
            )}
          </section>

          <section className="section" aria-label="Tags and lists">
            <h2>Tags</h2>
            <div className="row" style={{ flexWrap: "wrap", gap: 6 }}>
              {c.tags.length === 0 && <span className="muted small">No tags</span>}
              {c.tags.map((t) => (
                <span key={t.id} className="badge">
                  {t.name}
                  {canWrite && (
                    <button
                      className="btn btn-sm btn-ghost"
                      aria-label={`Remove tag ${t.name}`}
                      onClick={() => void change("tags", { remove: [t.id] })}
                    >
                      ×
                    </button>
                  )}
                </span>
              ))}
            </div>
            {canWrite && permissions.has("tags.write") && (
              <form className="row" onSubmit={addTag} style={{ marginTop: 8 }}>
                <input
                  aria-label="Tag name"
                  placeholder="Add a tag"
                  maxLength={80}
                  value={tagName}
                  onChange={(e) => setTagName(e.target.value)}
                />
                <button className="btn btn-sm" type="submit" disabled={!tagName.trim() || action.pending}>
                  Add tag
                </button>
              </form>
            )}
            <h2>Lists</h2>
            <ul className="small">
              {c.lists.length === 0 && <li className="muted">Not in any list</li>}
              {c.lists.map((l) => (
                <li key={l.id}>
                  {l.name} {l.archived_at && <Badge>Archived</Badge>}
                  {canWrite && permissions.has("lists.write") && (
                    <button
                      className="btn btn-sm btn-ghost"
                      aria-label={`Remove from ${l.name}`}
                      onClick={() => void change("lists", { remove: [l.id] })}
                    >
                      Remove
                    </button>
                  )}
                </li>
              ))}
            </ul>
            {canWrite && permissions.has("lists.write") && (
              <div className="row">
                <select aria-label="Add to list" value={listId} onChange={(e) => setListId(e.target.value)}>
                  <option value="">Add to list…</option>
                  {lists.data
                    ?.filter((l) => !c.lists.some((x) => x.id === l.id))
                    .map((l) => (
                      <option key={l.id} value={l.id}>
                        {l.name}
                      </option>
                    ))}
                </select>
                <button
                  className="btn btn-sm"
                  disabled={!listId || action.pending}
                  onClick={() => void change("lists", { add: [listId] })}
                >
                  Add
                </button>
              </div>
            )}
          </section>

          <section className="section" aria-label="Consent history">
            <h2>Consent history</h2>
            {!consent.data?.records?.length ? (
              <p className="small muted">Nothing recorded yet.</p>
            ) : (
              <table className="table small">
                <thead>
                  <tr>
                    <th>When</th>
                    <th>Change</th>
                    <th>Source</th>
                    <th>Proof</th>
                  </tr>
                </thead>
                <tbody>
                  {consent.data.records.map((r) => (
                    <tr key={r.id}>
                      <td>
                        <DateTime value={r.occurred_at} />
                      </td>
                      <td>
                        {CHANNEL_LABELS[r.channel]}
                        {r.topic_name ? ` · ${r.topic_name}` : ""}:{" "}
                        {r.status === "opted_in" ? "opted in" : "opted out"}
                        {r.basis ? ` (${BASIS_LABELS[r.basis]})` : ""}
                      </td>
                      <td>{r.source.replace(/_/g, " ")}</td>
                      <td className="muted">{typeof r.evidence.note === "string" ? r.evidence.note : "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>

          <ContactTimeline contactId={id} />

          <ContactMaintenance
            contactId={id}
            onChanged={async () => {
              await Promise.all([contact.reload(), consent.reload()]);
            }}
          />
        </div>
      </div>
    </>
  );
}
