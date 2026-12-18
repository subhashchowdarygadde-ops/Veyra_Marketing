"use client";

import { resolveBrandKit } from "@veyra-marketing/content-model";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { EmailEditor, type EditorValue } from "@/components/email-editor";
import { TestSendPanel } from "@/components/test-send";
import { Badge, ErrorAlert, Notice, PageHeader } from "@/components/ui";
import { ApiError, get, patch, post, type Brand, type EmailTemplate } from "@/lib/api";
import { useSession } from "@/lib/session";
import { useAction, useLoad } from "@/lib/use-async";

export default function TemplateEditorPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const { permissions } = useSession();
  const loaded = useLoad(() => get<EmailTemplate>(`/email-templates/${id}`), [id]);
  const [template, setTemplate] = useState<EmailTemplate | null>(null);
  const [value, setValue] = useState<EditorValue | null>(null);
  const [name, setName] = useState("");
  const [dirty, setDirty] = useState(false);
  const [savedAt, setSavedAt] = useState<number | null>(null);
  const [testing, setTesting] = useState(false);
  const brand = useLoad(
    async () => (template ? get<Brand>(`/brands/${template.brand_id}`) : null),
    [template?.brand_id],
  );
  const save = useAction();
  const action = useAction();

  useEffect(() => {
    if (!loaded.data) return;
    setTemplate(loaded.data);
    setValue({
      subject: loaded.data.subject,
      preheader: loaded.data.preheader,
      document: loaded.data.document,
    });
    setName(loaded.data.name);
    setDirty(false);
  }, [loaded.data]);

  // Warn before leaving with unsaved changes.
  useEffect(() => {
    if (!dirty) return;
    const h = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", h);
    return () => window.removeEventListener("beforeunload", h);
  }, [dirty]);

  const readOnly = !permissions.has("content.write") || !!template?.archived_at;

  async function onSave() {
    if (!template || !value) return;
    const t = await save.run(() =>
      patch<EmailTemplate>(`/email-templates/${template.id}`, { ...value, name, version: template.version }),
    );
    if (t) {
      setTemplate(t);
      setDirty(false);
      setSavedAt(Date.now());
    }
  }

  if (loaded.error) return <ErrorAlert error={loaded.error} />;
  if (!template || !value) return <p className="small">Loading…</p>;
  const kit = resolveBrandKit(brand.data?.kit);
  const stale = save.error instanceof ApiError && save.error.status === 409;

  return (
    <>
      <PageHeader
        title={template.name}
        description={brand.data ? `Brand: ${brand.data.name}` : undefined}
        actions={
          <>
            {template.archived_at ? (
              <Badge>Archived</Badge>
            ) : template.issue_count > 0 ? (
              <Badge kind="warning">
                {template.issue_count === 1 ? "1 to fix" : `${template.issue_count} to fix`}
              </Badge>
            ) : (
              <Badge kind="success">Ready</Badge>
            )}
            {!readOnly && (
              <button
                className="btn btn-primary"
                onClick={() => void onSave()}
                disabled={save.pending || !dirty}
              >
                {save.pending ? "Saving…" : dirty ? "Save" : "Saved"}
              </button>
            )}
            {permissions.has("content.write") && !template.archived_at && (
              <button
                className="btn"
                disabled={dirty || template.issue_count > 0}
                title={dirty ? "Save first" : template.issue_count > 0 ? "Fix the issues first" : undefined}
                onClick={() => setTesting(true)}
              >
                Send test
              </button>
            )}
            {permissions.has("content.write") && (
              <button
                className="btn"
                disabled={action.pending || dirty}
                title={dirty ? "Save first" : undefined}
                onClick={() =>
                  void action
                    .run(() => post<EmailTemplate>(`/email-templates/${template.id}/duplicate`))
                    .then((t) => t && router.push(`/content/templates/${t.id}`))
                }
              >
                Duplicate
              </button>
            )}
            {permissions.has("content.write") && (
              <button
                className="btn btn-ghost"
                disabled={action.pending}
                onClick={() =>
                  void action
                    .run(() =>
                      post<EmailTemplate>(
                        `/email-templates/${template.id}/${template.archived_at ? "restore" : "archive"}`,
                      ),
                    )
                    .then((t) => t && void loaded.reload())
                }
              >
                {template.archived_at ? "Restore" : "Archive"}
              </button>
            )}
          </>
        }
      />
      <p className="small">
        <Link href="/content/templates">← All templates</Link>
      </p>
      {stale && (
        <div className="alert alert-error" role="alert">
          Someone else saved this template since you opened it.{" "}
          <button className="link-button" onClick={() => void loaded.reload()}>
            Reload their version
          </button>{" "}
          (your unsaved changes will be lost).
        </div>
      )}
      {!stale && <ErrorAlert error={save.error ?? action.error ?? brand.error} />}
      {savedAt && !dirty && <Notice>Saved.</Notice>}
      {testing && (
        <TestSendPanel
          templateId={template.id}
          brandId={template.brand_id}
          onClose={() => setTesting(false)}
        />
      )}
      {!readOnly && (
        <div className="field" style={{ maxWidth: 420 }}>
          <label htmlFor="template-name">Template name</label>
          <input
            id="template-name"
            value={name}
            maxLength={120}
            onChange={(e) => {
              setName(e.target.value);
              setDirty(true);
            }}
          />
        </div>
      )}
      <EmailEditor
        value={value}
        onChange={(v) => {
          setValue(v);
          setDirty(true);
        }}
        brandId={template.brand_id}
        kit={kit}
        issues={template.issues}
        readOnly={readOnly}
      />
    </>
  );
}
