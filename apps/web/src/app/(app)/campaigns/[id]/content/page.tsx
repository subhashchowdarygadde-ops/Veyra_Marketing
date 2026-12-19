"use client";

import { resolveBrandKit } from "@veyra-marketing/content-model";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useEffect, useState } from "react";
import { EmailEditor, type EditorValue } from "@/components/email-editor";
import { ErrorAlert, Notice, PageHeader } from "@/components/ui";
import { ApiError, get, patch, type Brand, type Campaign } from "@/lib/api";
import { useSession } from "@/lib/session";
import { useAction, useLoad } from "@/lib/use-async";

/** The campaign's own copy of the email, in the block editor used for templates. */
export default function CampaignContentPage() {
  const { id } = useParams<{ id: string }>();
  const { permissions } = useSession();
  const loaded = useLoad(() => get<Campaign>(`/campaigns/${id}`), [id]);
  const [campaign, setCampaign] = useState<Campaign | null>(null);
  const [value, setValue] = useState<EditorValue | null>(null);
  const [dirty, setDirty] = useState(false);
  const [savedAt, setSavedAt] = useState<number | null>(null);
  const brand = useLoad(
    async () => (campaign ? get<Brand>(`/brands/${campaign.brand_id}`) : null),
    [campaign?.brand_id],
  );
  const save = useAction();

  useEffect(() => {
    if (!loaded.data) return;
    setCampaign(loaded.data);
    setValue({
      subject: loaded.data.subject,
      preheader: loaded.data.preheader,
      document: loaded.data.document,
    });
    setDirty(false);
  }, [loaded.data]);

  useEffect(() => {
    if (!dirty) return;
    const h = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", h);
    return () => window.removeEventListener("beforeunload", h);
  }, [dirty]);

  if (loaded.error) return <ErrorAlert error={loaded.error} />;
  if (!campaign || !value) return <p className="small">Loading…</p>;
  const readOnly =
    !permissions.has("campaigns.write") ||
    !!campaign.archived_at ||
    !(campaign.status === "draft" || campaign.status === "in_review");
  const stale = save.error instanceof ApiError && save.error.status === 409 && save.error.code === "conflict";

  async function onSave() {
    if (!campaign || !value) return;
    const c = await save.run(() =>
      patch<Campaign>(`/campaigns/${campaign.id}`, { ...value, version: campaign.version }),
    );
    if (c) {
      setCampaign(c);
      setDirty(false);
      setSavedAt(Date.now());
    }
  }

  return (
    <>
      <PageHeader
        title={`Content: ${campaign.name}`}
        description={brand.data ? `Brand: ${brand.data.name}` : undefined}
        actions={
          !readOnly && (
            <button
              className="btn btn-primary"
              onClick={() => void onSave()}
              disabled={save.pending || !dirty}
            >
              {save.pending ? "Saving…" : dirty ? "Save" : "Saved"}
            </button>
          )
        }
      />
      <p className="small">
        <Link href={`/campaigns/${campaign.id}`}>← Back to the checklist</Link>
      </p>
      {readOnly && campaign.status !== "draft" && (
        <Notice kind="info">
          This campaign is {campaign.status.replace("_", " ")}: its content can no longer change.
        </Notice>
      )}
      {campaign.status === "in_review" && !readOnly && (
        <Notice kind="info">Saving a change returns the campaign to draft: it needs approval again.</Notice>
      )}
      {stale ? (
        <div className="alert alert-error" role="alert">
          Someone else changed this campaign.{" "}
          <button className="link-button" onClick={() => void loaded.reload()}>
            Reload their version
          </button>
        </div>
      ) : (
        <ErrorAlert error={save.error ?? brand.error} />
      )}
      {savedAt && !dirty && <Notice>Saved.</Notice>}
      <EmailEditor
        value={value}
        onChange={(v) => {
          setValue(v);
          setDirty(true);
        }}
        brandId={campaign.brand_id}
        kit={resolveBrandKit(brand.data?.kit)}
        issues={campaign.issues}
        readOnly={readOnly}
      />
    </>
  );
}
