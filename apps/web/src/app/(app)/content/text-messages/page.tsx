"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { WritingAssist } from "@/components/writing-assist";
import { Badge, DateTime, EmptyState, ErrorAlert, Field, Notice, PageHeader } from "@/components/ui";
import {
  ApiError,
  get,
  patch,
  post,
  type Brand,
  type TextChannel,
  type TextEvaluation,
  type TextTemplate,
  type TextTemplateDetail,
} from "@/lib/api";
import { useSession } from "@/lib/session";
import { useAction, useLoad } from "@/lib/use-async";

const CHANNEL_LABEL: Record<TextChannel, string> = { sms: "SMS", whatsapp: "WhatsApp" };

/** SMS and WhatsApp templates (Phase 6): write, check, preview and test-send into the test inbox. */
export default function TextMessagesPage() {
  const { permissions } = useSession();
  const canWrite = permissions.has("content.write");
  const [channel, setChannel] = useState<TextChannel | "">("");
  const list = useLoad(
    () => get<TextTemplate[]>(`/text-templates${channel ? `?channel=${channel}` : ""}`),
    [channel],
  );
  const brands = useLoad(() => get<Brand[]>("/brands"));
  const active = brands.data?.filter((b) => !b.archived_at) ?? [];
  const brandName = (id: string) => brands.data?.find((b) => b.id === id)?.name ?? "";
  const [openId, setOpenId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  return (
    <>
      <PageHeader
        title="SMS and WhatsApp"
        description="Text messages with the same personalization as emails, checked for length and an opt-out."
        actions={
          canWrite &&
          !creating && (
            <button className="btn btn-primary" onClick={() => setCreating(true)}>
              New text template
            </button>
          )
        }
      />
      <Notice kind="info">
        No SMS or WhatsApp provider is connected yet. Test sends go to the{" "}
        <Link href="/content/test-inbox">test inbox</Link>, never to a phone.
      </Notice>
      <ErrorAlert error={list.error ?? brands.error} />
      {creating && (
        <NewTemplate
          brands={active}
          onCancel={() => setCreating(false)}
          onCreated={(id) => {
            setCreating(false);
            setOpenId(id);
            void list.reload();
          }}
        />
      )}
      {openId && (
        <TemplateEditor
          key={openId}
          id={openId}
          brandName={brandName}
          onClose={() => setOpenId(null)}
          onChanged={() => void list.reload()}
        />
      )}
      <div className="section">
        <div className="row">
          <select
            aria-label="Channel"
            value={channel}
            onChange={(e) => setChannel(e.target.value as TextChannel | "")}
          >
            <option value="">SMS and WhatsApp</option>
            <option value="sms">SMS</option>
            <option value="whatsapp">WhatsApp</option>
          </select>
        </div>
        {list.data?.length === 0 ? (
          <EmptyState title="No text templates yet">
            Create one to write an SMS or a WhatsApp message.
          </EmptyState>
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>Name</th>
                <th>Channel</th>
                <th>Brand</th>
                <th>Status</th>
                <th>Changed</th>
              </tr>
            </thead>
            <tbody>
              {list.data?.map((t) => (
                <tr key={t.id}>
                  <td>
                    <button className="link-button" onClick={() => setOpenId(t.id)}>
                      {t.name}
                    </button>
                  </td>
                  <td>{CHANNEL_LABEL[t.channel]}</td>
                  <td>{brandName(t.brand_id)}</td>
                  <td>
                    {t.issue_count > 0 ? (
                      <Badge kind="danger">
                        {t.issue_count} {t.issue_count === 1 ? "issue" : "issues"}
                      </Badge>
                    ) : (
                      <Badge kind="success">Ready</Badge>
                    )}
                  </td>
                  <td>
                    <DateTime value={t.updated_at} />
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

function NewTemplate({
  brands,
  onCancel,
  onCreated,
}: {
  brands: Brand[];
  onCancel: () => void;
  onCreated: (id: string) => void;
}) {
  const [name, setName] = useState("");
  const [channel, setChannel] = useState<TextChannel>("sms");
  const [brandId, setBrandId] = useState(brands.find((b) => b.is_default)?.id ?? brands[0]?.id ?? "");
  const create = useAction();
  const errors = create.error instanceof ApiError ? create.error.fieldErrors() : {};
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const t = await create.run(() =>
      post<TextTemplateDetail>("/text-templates", {
        name,
        channel,
        brand_id: brandId,
        body: channel === "sms" ? "Reply STOP to opt out" : "",
      }),
    );
    if (t) onCreated(t.id);
  }
  return (
    <form className="section" aria-label="New text template" onSubmit={(e) => void submit(e)} noValidate>
      <h2>New text template</h2>
      <ErrorAlert error={create.error} />
      <div className="grid-2">
        <Field label="Name" name="text-name" error={errors.name}>
          <input id="text-name" value={name} maxLength={120} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label="Channel" name="text-channel">
          <select
            id="text-channel"
            value={channel}
            onChange={(e) => setChannel(e.target.value as TextChannel)}
          >
            <option value="sms">SMS</option>
            <option value="whatsapp">WhatsApp</option>
          </select>
        </Field>
        <Field label="Brand" name="text-brand" error={errors.brand_id}>
          <select id="text-brand" value={brandId} onChange={(e) => setBrandId(e.target.value)}>
            {brands.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </select>
        </Field>
      </div>
      <div className="row">
        <button className="btn btn-primary" disabled={create.pending || !name.trim()}>
          Create
        </button>
        <button type="button" className="btn btn-ghost" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function TemplateEditor({
  id,
  brandName,
  onClose,
  onChanged,
}: {
  id: string;
  brandName: (id: string) => string;
  onClose: () => void;
  onChanged: () => void;
}) {
  const { permissions } = useSession();
  const loaded = useLoad(() => get<TextTemplateDetail>(`/text-templates/${id}`), [id]);
  const [saved, setSaved] = useState<TextTemplateDetail | null>(null);
  const t = saved ?? loaded.data;
  const [body, setBody] = useState<string | null>(null);
  const [category, setCategory] = useState<"marketing" | "utility">("marketing");
  const [language, setLanguage] = useState("en");
  const [live, setLive] = useState<TextEvaluation | null>(null);
  const [phone, setPhone] = useState("");
  const [sent, setSent] = useState(false);
  const action = useAction();
  const errors = action.error instanceof ApiError ? action.error.fieldErrors() : {};

  useEffect(() => {
    if (t && body === null) {
      setBody(t.body);
      setCategory(t.whatsapp_category ?? "marketing");
      setLanguage(t.language);
    }
  }, [t, body]);
  // Counts and checks on the server as you type, so they match what a send would use.
  useEffect(() => {
    if (!t || body === null) return;
    const timer = setTimeout(() => {
      void post<TextEvaluation>("/text-preview", { brand_id: t.brand_id, channel: t.channel, body })
        .then(setLive)
        .catch(() => setLive(null));
    }, 250);
    return () => clearTimeout(timer);
  }, [t?.brand_id, t?.channel, body]);

  if (!t || body === null)
    return (
      <div className="section">
        <ErrorAlert error={loaded.error} />
        {!loaded.error && <p className="small">Loading…</p>}
      </div>
    );
  const editable = permissions.has("content.write") && !t.archived_at;
  const view = live ?? t;
  const dirty =
    body !== t.body ||
    (t.channel === "whatsapp" && (category !== t.whatsapp_category || language !== t.language));

  async function act(fn: () => Promise<TextTemplateDetail>) {
    const next = await action.run(fn);
    if (next) {
      setSaved(next);
      onChanged();
    }
  }

  return (
    <section className="section" aria-label="Text template">
      <div className="row" style={{ justifyContent: "space-between" }}>
        <h2 style={{ margin: 0 }}>
          {t.name} · {CHANNEL_LABEL[t.channel]} · {brandName(t.brand_id)}
        </h2>
        <button className="btn btn-ghost btn-sm" onClick={onClose}>
          Close
        </button>
      </div>
      <ErrorAlert error={action.error} />
      <div className="grid-2">
        <div className="stack">
          <Field
            label="Message"
            name="text-body"
            error={errors.body}
            hint="Personalize with variables such as {{ contact.first_name }} or {{ brand.name }}."
          >
            <textarea
              id="text-body"
              rows={7}
              value={body}
              readOnly={!editable}
              onChange={(e) => setBody(e.target.value)}
            />
          </Field>
          {editable && (
            <WritingAssist
              brandId={t.brand_id}
              text={body}
              tasks={t.channel === "sms" ? ["sms", "rewrite", "shorten"] : ["rewrite", "shorten"]}
              onUse={setBody}
            />
          )}
          {t.channel === "sms" ? (
            <p className="small" data-testid="text-length">
              {view.length.encoding === "gsm7" ? "Standard characters" : "Unicode characters"} ·{" "}
              {view.length.units} characters · {view.length.parts}{" "}
              {view.length.parts === 1 ? "part" : "parts"} · {view.length.remaining} left in this part
            </p>
          ) : (
            <p className="small" data-testid="text-length">
              {[...view.text].length} / 1024 characters
            </p>
          )}
          {t.channel === "whatsapp" && (
            <div className="grid-2">
              <Field
                label="Category"
                name="text-category"
                hint="As you would submit it to WhatsApp for approval."
              >
                <select
                  id="text-category"
                  value={category}
                  disabled={!editable}
                  onChange={(e) => setCategory(e.target.value as "marketing" | "utility")}
                >
                  <option value="marketing">Marketing</option>
                  <option value="utility">Utility</option>
                </select>
              </Field>
              <Field label="Language" name="text-language" error={errors.language}>
                <input
                  id="text-language"
                  value={language}
                  readOnly={!editable}
                  onChange={(e) => setLanguage(e.target.value)}
                />
              </Field>
            </div>
          )}
          {editable && (
            <div className="row">
              <button
                className="btn btn-primary"
                disabled={!dirty || action.pending}
                onClick={() =>
                  void act(() =>
                    patch<TextTemplateDetail>(`/text-templates/${id}`, {
                      body,
                      ...(t.channel === "whatsapp" ? { whatsapp_category: category, language } : {}),
                      version: t.version,
                    }),
                  )
                }
              >
                Save
              </button>
              <button
                className="btn btn-ghost"
                disabled={action.pending}
                onClick={() => void act(() => post<TextTemplateDetail>(`/text-templates/${id}/archive`))}
              >
                Archive
              </button>
            </div>
          )}
          {t.archived_at && permissions.has("content.write") && (
            <button
              className="btn"
              onClick={() => void act(() => post<TextTemplateDetail>(`/text-templates/${id}/restore`))}
            >
              Restore
            </button>
          )}
        </div>
        <div className="stack">
          <span className="label">Preview with sample values</span>
          <div className="text-bubble" data-testid="text-preview">
            {view.text || <span className="muted">Nothing to show yet.</span>}
          </div>
          {view.issues.length > 0 && (
            <div className="alert alert-warning" role="status" aria-label="Issues">
              <ul>
                {view.issues.map((i, n) => (
                  <li key={n}>{i.message}</li>
                ))}
              </ul>
            </div>
          )}
          {editable && (
            <form
              className="stack"
              aria-label="Send a test"
              onSubmit={(e) => {
                e.preventDefault();
                setSent(false);
                void action
                  .run(() =>
                    post(`/text-templates/${id}/test-send`, { to_phone: phone.replace(/[\s-]/g, "") }),
                  )
                  .then((r) => r && setSent(true));
              }}
            >
              <Field
                label="Test to (phone)"
                name="text-test-phone"
                error={errors.to_phone}
                hint="International format, such as +919876543210. Kept in the test inbox."
              >
                <input id="text-test-phone" value={phone} onChange={(e) => setPhone(e.target.value)} />
              </Field>
              <button
                className="btn"
                disabled={action.pending || dirty || !phone.trim() || t.issue_count > 0}
              >
                Send test
              </button>
              {sent && (
                <Notice>
                  Test kept in the <Link href="/content/test-inbox">test inbox</Link>. It was not sent to a
                  phone.
                </Notice>
              )}
            </form>
          )}
        </div>
      </div>
    </section>
  );
}
