import { Badge } from "@/components/ui";
import type { LandingPageSummary } from "@/lib/api";

export function PageStatusBadge({ page }: { page: Pick<LandingPageSummary, "status" | "has_changes"> }) {
  if (page.status === "published")
    return page.has_changes ? (
      <Badge kind="warning">Live, with unpublished changes</Badge>
    ) : (
      <Badge kind="success">Live</Badge>
    );
  if (page.status === "unpublished") return <Badge>Offline</Badge>;
  if (page.status === "archived") return <Badge>Archived</Badge>;
  return <Badge>Draft</Badge>;
}
