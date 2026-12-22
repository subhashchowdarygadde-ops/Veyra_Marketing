"use client";

import { OrgForm, type OrgValues } from "@/components/org-form";
import { CloseOrganizationSection } from "@/components/organization-closure";
import { Notice, PageHeader } from "@/components/ui";
import { patch } from "@/lib/api";
import { useSession } from "@/lib/session";
import { useAction } from "@/lib/use-async";
import { useState } from "react";

export default function OrganizationSettingsPage() {
  const { organization, permissions, reload } = useSession();
  const { pending, error, run } = useAction();
  const [saved, setSaved] = useState(false);
  const canEdit = permissions.has("org.settings.manage");

  async function save(v: OrgValues) {
    setSaved(false);
    if (await run(() => patch("/organization", v))) {
      setSaved(true);
      await reload();
    }
  }

  return (
    <>
      <PageHeader title="Organization" description="Defaults used across brands, schedules and reports." />
      <div className="section">
        {saved && <Notice>Saved.</Notice>}
        {!canEdit && (
          <Notice kind="info">You can view these settings. Ask an owner or admin to change them.</Notice>
        )}
        <OrgForm
          initial={{
            display_name: organization.display_name,
            legal_name: organization.legal_name,
            country: organization.country,
            default_locale: organization.default_locale,
            time_zone: organization.time_zone,
            currency: organization.currency,
          }}
          submitLabel="Save changes"
          pending={pending}
          error={error}
          onSubmit={save}
          disabled={!canEdit}
        />
      </div>
      <div className="section">
        <h2>Data residency</h2>
        <p>
          Your data is stored in <code>{organization.data_region}</code>. Plan:{" "}
          <code>{organization.plan_code}</code>.
        </p>
      </div>
      <CloseOrganizationSection />
    </>
  );
}
