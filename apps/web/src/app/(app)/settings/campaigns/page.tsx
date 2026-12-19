"use client";

import { useEffect, useState, type FormEvent } from "react";
import { ErrorAlert, Field, Notice, PageHeader } from "@/components/ui";
import { ApiError, get, put, type CampaignSettings } from "@/lib/api";
import { useSession } from "@/lib/session";
import { useAction, useLoad } from "@/lib/use-async";

/** Organization-wide campaign rules: approvals (CMP-08) and the typed-count threshold (CMP-05). */
export default function CampaignSettingsPage() {
  const { permissions, allBrands } = useSession();
  const canManage = permissions.has("campaigns.approve") && allBrands;
  const settings = useLoad(() => get<CampaignSettings>("/campaign-settings"));
  const save = useAction();
  const [approval, setApproval] = useState(false);
  const [threshold, setThreshold] = useState(10000);
  const [saved, setSaved] = useState(false);
  const fields = save.error instanceof ApiError ? save.error.fieldErrors() : {};

  useEffect(() => {
    if (!settings.data) return;
    setApproval(settings.data.approval_required);
    setThreshold(settings.data.confirm_threshold);
  }, [settings.data]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setSaved(false);
    const r = await save.run(() =>
      put<CampaignSettings>("/campaign-settings", {
        approval_required: approval,
        confirm_threshold: threshold,
      }),
    );
    if (r) {
      setSaved(true);
      await settings.reload();
    }
  }

  return (
    <>
      <PageHeader
        title="Campaign approvals"
        description="Rules every campaign of the organization follows before it is sent."
      />
      <ErrorAlert error={settings.error ?? save.error} />
      {saved && <Notice>Saved.</Notice>}
      {!canManage && settings.data && (
        <Notice kind="info">
          Only members who can approve campaigns, with access to all brands, change these.
        </Notice>
      )}
      {settings.data && (
        <form className="section" onSubmit={(e) => void submit(e)} aria-label="Campaign rules">
          <label className="row">
            <input
              type="checkbox"
              checked={approval}
              disabled={!canManage}
              onChange={(e) => setApproval(e.target.checked)}
            />
            Campaigns need a reviewer&apos;s approval before they are sent
          </label>
          <p className="small muted">
            The reviewer must be someone other than the person who asked for review, with the “Approve
            campaigns” permission. Any change after approval needs a new approval.
          </p>
          <Field
            label="Ask to type the recipient count from"
            name="confirm-threshold"
            error={fields.confirm_threshold}
            hint="Launching a campaign with at least this many recipients asks the person to type the number."
          >
            <input
              id="confirm-threshold"
              type="number"
              min={1}
              value={threshold}
              disabled={!canManage}
              onChange={(e) => setThreshold(Number(e.target.value))}
            />
          </Field>
          {canManage && (
            <button className="btn btn-primary" disabled={save.pending}>
              {save.pending ? "Saving…" : "Save"}
            </button>
          )}
        </form>
      )}
    </>
  );
}
