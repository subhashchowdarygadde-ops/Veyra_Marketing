"use client";

import { useRouter } from "next/navigation";
import { SegmentEditor } from "@/components/segment-editor";
import { PageHeader } from "@/components/ui";

export default function NewSegmentPage() {
  const router = useRouter();
  return (
    <>
      <PageHeader
        title="New segment"
        description="Combine conditions with all (every one must match) or any (at least one). Count the matching contacts before saving."
      />
      <SegmentEditor
        onSaved={(s) => router.push(`/audience/segments/${s.id}`)}
        onCancel={() => router.push("/audience/segments")}
      />
    </>
  );
}
