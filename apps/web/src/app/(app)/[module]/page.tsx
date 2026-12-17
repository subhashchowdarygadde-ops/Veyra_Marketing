"use client";

import Link from "next/link";
import { notFound, useParams } from "next/navigation";
import { Badge, EmptyState, PageHeader } from "@/components/ui";
import { MODULES } from "@/lib/modules";

/** Honest placeholder for modules on the roadmap: no fake data and no buttons that do nothing. */
export default function PlannedModulePage() {
  const { module } = useParams<{ module: string }>();
  const def = MODULES.find((m) => m.slug === module && m.phase);
  if (!def) notFound();
  return (
    <>
      <PageHeader title={def.label} />
      <div className="section">
        <EmptyState title={`${def.label} is planned`}>
          <Badge kind="accent">{def.phase}</Badge> {def.summary} It is not available yet. Meanwhile you can
          set up your organization, brands and team in <Link href="/settings/organization">Settings</Link>.
        </EmptyState>
      </div>
    </>
  );
}
