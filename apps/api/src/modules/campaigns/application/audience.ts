import type { TenantContext } from "../../../shared/context.js";
import { canAccessBrand } from "../../../shared/context.js";
import type { Tx } from "../../../shared/db.js";
import type { CampaignAudience } from "../../../shared/db-schema.js";
import type { ReadinessItem } from "../domain/campaign.js";
import type { CampaignPorts } from "./ports.js";

const CHUNK = 1_000;

export interface ResolvedAudience {
  /** Contacts in the included lists and segments, each counted once. */
  included: number;
  recipients: { contact_id: string; email: string }[];
  excluded: { contact_id: string; email: string | null; reason: string }[];
  exclusions: Record<string, number>;
}

/**
 * Checks the lists and segments a campaign names: they must exist, be visible to the caller, belong
 * to the campaign's brand or be shared, and not be archived. Segments still refreshing are a warning.
 */
export async function checkSources(
  tx: Tx,
  ctx: TenantContext,
  brandId: string,
  a: CampaignAudience,
): Promise<{ blocking: ReadinessItem[]; warnings: ReadinessItem[]; names: Record<string, string> }> {
  const blocking: ReadinessItem[] = [];
  const warnings: ReadinessItem[] = [];
  const names: Record<string, string> = {};
  const listIds = [...a.include_lists, ...a.exclude_lists];
  const segmentIds = [...a.include_segments, ...a.exclude_segments];
  const lists = listIds.length
    ? await tx
        .selectFrom("lists")
        .select(["id", "name", "brand_id", "archived_at"])
        .where("id", "in", listIds)
        .execute()
    : [];
  const segments = segmentIds.length
    ? await tx
        .selectFrom("segments")
        .select(["id", "name", "brand_id", "archived_at", "refresh_status"])
        .where("id", "in", segmentIds)
        .execute()
    : [];
  const usable = (s: { brand_id: string | null; archived_at: Date | null } | undefined) =>
    s && canAccessBrand(ctx, s.brand_id) && (s.brand_id === null || s.brand_id === brandId) && !s.archived_at;
  for (const id of listIds) {
    const l = lists.find((x) => x.id === id);
    if (l && canAccessBrand(ctx, l.brand_id)) names[id] = l.name;
    if (!usable(l))
      blocking.push({
        code: "audience_unavailable",
        message: l?.archived_at
          ? `The list "${l.name}" is archived`
          : "A list in the audience no longer exists or belongs to another brand",
        step: "audience",
      });
  }
  for (const id of segmentIds) {
    const s = segments.find((x) => x.id === id);
    if (s && canAccessBrand(ctx, s.brand_id)) names[id] = s.name;
    if (!usable(s))
      blocking.push({
        code: "audience_unavailable",
        message: s?.archived_at
          ? `The segment "${s.name}" is archived`
          : "A segment in the audience no longer exists or belongs to another brand",
        step: "audience",
      });
    else if (s!.refresh_status !== "ready")
      warnings.push({
        code: "segment_refreshing",
        message: `The segment "${s!.name}" is being refreshed: its members may still change`,
        step: "audience",
      });
  }
  return { blocking, warnings, names };
}

async function members(tx: Tx, lists: string[], segments: string[]): Promise<Set<string>> {
  const ids = new Set<string>();
  if (lists.length)
    for (const r of await tx
      .selectFrom("list_memberships")
      .select("contact_id")
      .where("list_id", "in", lists)
      .execute())
      ids.add(r.contact_id);
  if (segments.length)
    for (const r of await tx
      .selectFrom("segment_memberships")
      .select("contact_id")
      .where("segment_id", "in", segments)
      .execute())
      ids.add(r.contact_id);
  return ids;
}

/**
 * Who would receive the campaign now (CMP-03): contacts of the included lists and segments, once
 * each, minus those in an excluded one, without email consent or an address, suppressed, at the
 * frequency cap, or sharing an address with a contact already chosen. Excluded contacts keep their
 * reason. The same function gives the estimate before launch and the snapshot when sending starts.
 */
export async function resolveAudience(
  tx: Tx,
  orgId: string,
  a: CampaignAudience,
  ports: Pick<CampaignPorts, "eligibility" | "cappedContacts">,
): Promise<ResolvedAudience> {
  const included = await members(tx, a.include_lists, a.include_segments);
  const excludedIds = await members(tx, a.exclude_lists, a.exclude_segments);
  const ids = [...included].sort();
  const recipients: ResolvedAudience["recipients"] = [];
  const excluded: ResolvedAudience["excluded"] = [];
  const seen = new Set<string>();
  let count = 0;
  for (let i = 0; i < ids.length; i += CHUNK) {
    const contacts = await tx
      .selectFrom("contacts")
      .select(["id", "primary_email"])
      .where("id", "in", ids.slice(i, i + CHUNK))
      .orderBy("id")
      .execute();
    count += contacts.length;
    const eligibility = await ports.eligibility(tx, orgId, contacts);
    const candidates = contacts.filter((c) => !excludedIds.has(c.id) && !eligibility.get(c.id));
    const capped = await ports.cappedContacts(
      tx,
      orgId,
      candidates.map((c) => c.id),
    );
    for (const c of contacts) {
      const email = c.primary_email?.toLowerCase() ?? null;
      const reason = excludedIds.has(c.id)
        ? "excluded_audience"
        : (eligibility.get(c.id) ??
          (capped.has(c.id) ? "frequency_cap" : seen.has(email!) ? "duplicate_address" : null));
      if (reason) excluded.push({ contact_id: c.id, email, reason });
      else {
        seen.add(email!);
        recipients.push({ contact_id: c.id, email: email! });
      }
    }
  }
  const exclusions: Record<string, number> = {};
  for (const e of excluded) exclusions[e.reason] = (exclusions[e.reason] ?? 0) + 1;
  return { included: count, recipients, excluded, exclusions };
}

/** The organization's time zone (contact-local sending reads the chosen time in it). */
export async function organizationTimeZone(tx: Tx, orgId: string): Promise<string> {
  const o = await tx
    .selectFrom("organizations")
    .select("time_zone")
    .where("id", "=", orgId)
    .executeTakeFirst();
  return o?.time_zone ?? "UTC";
}

/** Recipients' time zones (contact-local sending). */
export async function contactTimeZones(tx: Tx, contactIds: string[]): Promise<Map<string, string | null>> {
  const out = new Map<string, string | null>();
  for (let i = 0; i < contactIds.length; i += CHUNK) {
    const rows = await tx
      .selectFrom("contacts")
      .select(["id", "time_zone"])
      .where("id", "in", contactIds.slice(i, i + CHUNK))
      .execute();
    for (const r of rows) out.set(r.id, r.time_zone);
  }
  return out;
}
