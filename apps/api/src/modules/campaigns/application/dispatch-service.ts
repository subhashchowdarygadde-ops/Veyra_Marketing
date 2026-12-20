import { EmailDocument } from "@veyra-marketing/content-model";
import { sql } from "kysely";
import { personalizationContext } from "@veyra-marketing/content-model/render";
import { audit } from "../../../shared/audit.js";
import type { Clock } from "../../../shared/clock.js";
import { systemContext } from "../../../shared/context.js";
import { withTenant, type Db, type Tx } from "../../../shared/db.js";
import type { AbTest, CampaignAudience, CampaignUtm } from "../../../shared/db-schema.js";
import { AppError } from "../../../shared/errors.js";
import { newId } from "../../../shared/ids.js";
import { enqueueJob } from "../../../shared/jobs.js";
import { AB_MIN_RECIPIENTS, pickWinner, variantFor } from "../domain/ab-test.js";
import { addUtm, ownHosts } from "../domain/campaign.js";
import { contactSendAt, earliestStart, wallTime } from "../domain/local-time.js";
import { abVariantStats } from "./ab-stats.js";
import { contactTimeZones, organizationTimeZone, resolveAudience } from "./audience.js";
import { CAMPAIGN_DISPATCH_TASK } from "./campaign-service.js";
import type { CampaignPorts } from "./ports.js";

/** Messages queued per job run; the next batch is a new job (and a new transaction). */
export const DISPATCH_BATCH = 500;
/** When the hourly send limit is reached, the next batch is tried this much later. */
const RATE_LIMIT_WAIT_MS = 5 * 60_000;
const DAILY_LIMIT_WAIT_MS = 15 * 60_000;

/**
 * Sends a launched campaign (worker, campaigns:dispatch). Each run does one step in one transaction:
 * start a scheduled campaign when it is due, take the audience snapshot (CMP-03), or render and queue
 * the next batch of recipients through the messaging pipeline. Pausing or cancelling takes effect at
 * the next step. Every marketing email carries the unsubscribe link and the RFC 8058 one-click
 * List-Unsubscribe headers (EML-03).
 */
export class DispatchService {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly ports: CampaignPorts,
  ) {}

  async dispatch(orgId: string, campaignId: string, lastAttempt = false): Promise<string> {
    try {
      return await withTenant(this.db, orgId, (tx) => this.step(tx, orgId, campaignId));
    } catch (err) {
      if (!lastAttempt) throw err;
      // Out of retries: the campaign stops as failed instead of staying "sending" for ever.
      await withTenant(this.db, orgId, async (tx) => {
        await this.fail(
          tx,
          orgId,
          campaignId,
          "Sending stopped because of an internal error. Contact support.",
        );
      });
      return `failed (${(err as Error).message})`;
    }
  }

  private async step(tx: Tx, orgId: string, id: string): Promise<string> {
    const c = await tx
      .selectFrom("campaigns")
      .selectAll()
      .where("id", "=", id)
      .forUpdate()
      .executeTakeFirst();
    if (!c) return "skipped (not found)";
    const now = this.clock.now();
    if (c.status === "scheduled") {
      // A job left over from an earlier schedule: the current one runs at the new time.
      const start =
        c.scheduled_at && c.send_time === "contact_local"
          ? earliestStart(wallTime(c.scheduled_at, await organizationTimeZone(tx, orgId)))
          : c.scheduled_at;
      if (start && start.getTime() > now.getTime()) return "skipped (not due)";
      await tx
        .updateTable("campaigns")
        .set({ status: "sending", sending_started_at: now, version: c.version + 1 })
        .where("id", "=", id)
        .execute();
      c.status = "sending";
      c.version += 1;
    }
    if (c.status !== "sending") return `skipped (${c.status})`;

    const paused = await this.ports.sendingPaused(tx, orgId);
    if (paused) {
      await tx
        .updateTable("campaigns")
        .set({
          status: "paused",
          status_reason: `Sending is paused for your organization: ${paused}`,
          version: c.version + 1,
        })
        .where("id", "=", id)
        .execute();
      await audit(tx, systemContext(orgId, newId()), {
        action: "campaign.paused",
        subjectType: "campaign",
        subjectId: id,
        brandId: c.brand_id,
        changes: { reason: paused },
      });
      return "paused (organization sending paused)";
    }

    if (c.recipient_count === null) return this.snapshot(tx, orgId, c);
    return this.batch(tx, orgId, c);
  }

  /** The audience as it is when sending starts: eligible recipients and exclusions with reasons. */
  private async snapshot(tx: Tx, orgId: string, c: Campaign): Promise<string> {
    const r = await resolveAudience(tx, orgId, c.audience, this.ports);
    // Contact-local sending: each recipient is due at the chosen clock time in their time zone.
    let sendAt: (contactId: string) => Date | null = () => null;
    if (c.send_time === "contact_local" && c.scheduled_at) {
      const orgZone = await organizationTimeZone(tx, orgId);
      const wall = wallTime(c.scheduled_at, orgZone);
      const zones = await contactTimeZones(
        tx,
        r.recipients.map((x) => x.contact_id),
      );
      sendAt = (id) => contactSendAt(wall, zones.get(id), orgZone);
    }
    // A/B test (CMP-09): a stable share gets each subject now; the rest wait for the winner.
    const ab = c.ab_test && r.recipients.length >= AB_MIN_RECIPIENTS ? c.ab_test : null;
    const rows = [
      ...r.recipients.map((x) => {
        const variant = ab ? variantFor(c.id, x.contact_id, ab.test_percent) : null;
        return {
          contact_id: x.contact_id,
          email: x.email,
          status: variant === "rest" ? ("held" as const) : ("pending" as const),
          reason: null,
          send_at: sendAt(x.contact_id),
          variant,
        };
      }),
      ...r.excluded.map((x) => ({
        contact_id: x.contact_id,
        email: x.email,
        status: "excluded" as const,
        reason: x.reason,
        send_at: null,
        variant: null,
      })),
    ];
    for (let i = 0; i < rows.length; i += 1000)
      await tx
        .insertInto("campaign_recipients")
        .values(rows.slice(i, i + 1000).map((x) => ({ ...x, organization_id: orgId, campaign_id: c.id })))
        .onConflict((oc) => oc.columns(["campaign_id", "contact_id"]).doNothing())
        .execute();
    const empty = r.recipients.length === 0;
    await tx
      .updateTable("campaigns")
      .set({
        recipient_count: r.recipients.length,
        excluded_count: r.excluded.length,
        exclusions: JSON.stringify(r.exclusions),
        ...(c.ab_test && !ab
          ? {
              ab_result: JSON.stringify({
                reason: `Fewer than ${AB_MIN_RECIPIENTS} recipients: everyone got subject A`,
              }),
            }
          : {}),
        ...(empty
          ? {
              status: "completed",
              status_reason: "Nobody in the audience could receive it",
              finished_at: this.clock.now(),
            }
          : {}),
        version: c.version + 1,
      })
      .where("id", "=", c.id)
      .execute();
    await audit(tx, systemContext(orgId, newId()), {
      action: "campaign.snapshot_taken",
      subjectType: "campaign",
      subjectId: c.id,
      brandId: c.brand_id,
      changes: { recipients: r.recipients.length, excluded: r.excluded.length, exclusions: r.exclusions },
    });
    if (!empty) await this.next(tx, orgId, c.id);
    return `snapshot: ${r.recipients.length} recipients, ${r.excluded.length} excluded`;
  }

  private async batch(tx: Tx, orgId: string, c: Campaign): Promise<string> {
    const ctx = systemContext(orgId, newId());
    let sender;
    try {
      sender = await this.ports.usableSender(tx, ctx, c.sender_identity_id ?? "", c.brand_id);
    } catch (err) {
      if (!(err instanceof AppError)) throw err;
      return this.fail(tx, orgId, c.id, `The sender address cannot send: ${err.message}`);
    }
    // Waiting for the A/B result: nothing is pending and the rest are held until the winner is known.
    if (c.ab_test && !c.ab_winner) {
      const decided = await this.decideAbTest(tx, orgId, c);
      if (decided) return decided;
    }
    const document = EmailDocument.parse(c.document);
    const prepared = await this.ports.prepare(tx, c.brand_id, {
      subject: c.subject,
      preheader: c.preheader,
      document,
    });
    if (!prepared.render)
      return this.fail(tx, orgId, c.id, "The content can no longer be rendered: fix it in a copy");
    const preparedB = c.ab_test
      ? await this.ports.prepare(tx, c.brand_id, {
          subject: c.ab_test.subject_b,
          preheader: c.ab_test.preheader_b ?? c.preheader,
          document,
        })
      : null;
    if (preparedB && !preparedB.render)
      return this.fail(tx, orgId, c.id, "Subject B can no longer be rendered: fix it in a copy");
    const versionFor = (variant: string | null) =>
      variant === "b" || (variant === "rest" && c.ab_winner === "b") ? preparedB! : prepared;

    // The organization's hourly limit, if it has one, and its send tier's daily limit (MSG-06): wait
    // and try again when one is reached.
    const { remaining: allowance, limitedBy } = await this.ports.allowance(tx, orgId);
    if (allowance === 0) {
      const wait = limitedBy === "daily" ? DAILY_LIMIT_WAIT_MS : RATE_LIMIT_WAIT_MS;
      await this.next(tx, orgId, c.id, new Date(this.clock.now().getTime() + wait));
      return `waiting (${limitedBy} limit reached)`;
    }
    const now = this.clock.now();
    const pending = await tx
      .selectFrom("campaign_recipients")
      .select(["contact_id", "email", "variant"])
      .where("campaign_id", "=", c.id)
      .where("status", "=", "pending")
      .where((eb) => eb.or([eb("send_at", "is", null), eb("send_at", "<=", now)]))
      .orderBy("send_at")
      .orderBy("contact_id")
      .limit(Math.min(DISPATCH_BATCH, allowance))
      .execute();
    const contacts = pending.length
      ? await tx
          .selectFrom("contacts")
          .select([
            "id",
            "primary_email",
            "first_name",
            "last_name",
            "primary_phone",
            "company_name",
            "job_title",
            "city",
            "region",
            "country",
            "attributes",
          ])
          .where(
            "id",
            "in",
            pending.map((p) => p.contact_id),
          )
          .execute()
      : [];
    const byId = new Map(contacts.map((x) => [x.id, x]));
    // Consent and suppression are checked again: contact-local emails can go a day after the snapshot.
    const eligibility = await this.ports.eligibility(tx, orgId, contacts);
    const hosts = ownHosts(this.ports.ownUrls);
    const tracking =
      c.track_clicks || c.track_opens
        ? { clicks: c.track_clicks, opens: c.track_opens, skip_hosts: [...hosts] }
        : undefined;
    let queued = 0;
    for (const p of pending) {
      const contact = byId.get(p.contact_id);
      const done = (status: "queued" | "skipped", reason: string | null, messageId: string | null = null) =>
        tx
          .updateTable("campaign_recipients")
          .set({ status, reason, message_id: messageId })
          .where("campaign_id", "=", c.id)
          .where("contact_id", "=", p.contact_id)
          .execute();
      // The address was checked for consent and suppression when the snapshot was taken.
      if (!contact || contact.primary_email?.toLowerCase() !== p.email) {
        await done("skipped", "address_changed");
        continue;
      }
      const ineligible = eligibility.get(contact.id);
      if (ineligible) {
        await done("skipped", ineligible);
        continue;
      }
      const links = this.ports.links(orgId, contact.id, c.brand_id, c.id);
      let rendered;
      try {
        rendered = await versionFor(p.variant).render!(
          personalizationContext({
            contact: {
              first_name: contact.first_name,
              last_name: contact.last_name,
              email: contact.primary_email,
              phone: contact.primary_phone,
              company_name: contact.company_name,
              job_title: contact.job_title,
              city: contact.city,
              region: contact.region,
              country: contact.country,
              attributes: contact.attributes ?? {},
            },
            organization_name: versionFor(p.variant).names.organization,
            brand_name: versionFor(p.variant).names.brand,
            unsubscribe_url: links.unsubscribe_url,
            preferences_url: links.preferences_url,
          }),
        );
      } catch {
        await done("skipped", "render_failed");
        continue;
      }
      const message = await this.ports.queue(tx, orgId, {
        brand_id: c.brand_id,
        category: "marketing",
        source_type: "campaign",
        source_id: c.id,
        contact_id: contact.id,
        to: p.email!,
        sender,
        subject: rendered.subject || c.name,
        html: addUtm(rendered.html, c.utm, hosts),
        text: rendered.text,
        headers: {
          "List-Unsubscribe": `<${links.one_click_url}>`,
          "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
        },
        idempotency_key: `campaign:${c.id}:${contact.id}`,
        created_by: c.launched_by,
        tracking,
      });
      await done("queued", null, message.id);
      queued++;
    }
    const left = await tx
      .selectFrom("campaign_recipients")
      .select([
        sql<string>`count(*) FILTER (WHERE status = 'pending')`.as("pending"),
        sql<string>`count(*) FILTER (WHERE status = 'held')`.as("held"),
      ])
      .where("campaign_id", "=", c.id)
      .where("status", "in", ["pending", "held"])
      .executeTakeFirstOrThrow();
    const remaining = Number(left.pending) + Number(left.held);
    await tx
      .updateTable("campaigns")
      .set({
        queued_count: c.queued_count + queued,
        ...(remaining === 0 ? { status: "completed", finished_at: this.clock.now() } : {}),
        version: c.version + 1,
      })
      .where("id", "=", c.id)
      .execute();
    if (Number(left.pending) === 0 && Number(left.held) > 0 && c.ab_test && !c.ab_winner) {
      // Both test groups are queued: wait, then choose the winner and send it to the rest.
      const decideAt =
        c.ab_decide_at ??
        new Date((c.sending_started_at ?? this.clock.now()).getTime() + c.ab_test.wait_hours * 3_600_000);
      await tx
        .updateTable("campaigns")
        .set({
          ab_decide_at: decideAt,
          status_reason: `Testing subject lines: the winner goes to everyone else after ${decideAt.toISOString()}`,
        })
        .where("id", "=", c.id)
        .execute();
      await this.next(tx, orgId, c.id, decideAt);
      return `queued ${queued}, testing until ${decideAt.toISOString()}`;
    }
    if (remaining > 0) {
      // Nothing more is due yet (contact-local sending): wake up when the next recipient is.
      const next = await tx
        .selectFrom("campaign_recipients")
        .select("send_at")
        .where("campaign_id", "=", c.id)
        .where("status", "=", "pending")
        .orderBy(sql`send_at NULLS FIRST`)
        .limit(1)
        .executeTakeFirst();
      const runAt = next?.send_at && next.send_at > this.clock.now() ? next.send_at : undefined;
      await this.next(tx, orgId, c.id, runAt);
    } else
      await audit(tx, ctx, {
        action: "campaign.completed",
        subjectType: "campaign",
        subjectId: c.id,
        brandId: c.brand_id,
        changes: { queued: c.queued_count + queued },
      });
    return `queued ${queued}, ${remaining} left`;
  }

  /**
   * When the waiting time is over and both test groups are queued: compare them, record the winner and
   * release the held recipients with the winning subject. Returns a result while still waiting.
   */
  private async decideAbTest(tx: Tx, orgId: string, c: Campaign): Promise<string | null> {
    const pending = await tx
      .selectFrom("campaign_recipients")
      .select((eb) => eb.fn.countAll<string>().as("n"))
      .where("campaign_id", "=", c.id)
      .where("status", "=", "pending")
      .executeTakeFirstOrThrow();
    if (Number(pending.n) > 0 || !c.ab_test) return null;
    const held = await tx
      .selectFrom("campaign_recipients")
      .select((eb) => eb.fn.countAll<string>().as("n"))
      .where("campaign_id", "=", c.id)
      .where("status", "=", "held")
      .executeTakeFirstOrThrow();
    if (Number(held.n) === 0) return null;
    const now = this.clock.now();
    if (!c.ab_decide_at || c.ab_decide_at.getTime() > now.getTime()) {
      if (c.ab_decide_at) await this.next(tx, orgId, c.id, c.ab_decide_at);
      return c.ab_decide_at ? `testing until ${c.ab_decide_at.toISOString()}` : null;
    }
    const stats = await abVariantStats(tx, c.id, c.ab_test.metric);
    const { winner, result } = pickWinner(stats.raw.a, stats.raw.b, c.ab_test.metric);
    await tx
      .updateTable("campaigns")
      .set({
        ab_winner: winner,
        ab_decided_at: now,
        ab_result: JSON.stringify(result),
        status_reason: null,
      })
      .where("id", "=", c.id)
      .execute();
    await tx
      .updateTable("campaign_recipients")
      .set({ status: "pending" })
      .where("campaign_id", "=", c.id)
      .where("status", "=", "held")
      .execute();
    await audit(tx, systemContext(orgId, newId()), {
      action: "campaign.ab_decided",
      subjectType: "campaign",
      subjectId: c.id,
      brandId: c.brand_id,
      changes: { winner, reason: result.reason, a: result.a, b: result.b },
    });
    c.ab_winner = winner;
    return null;
  }

  private async next(tx: Tx, orgId: string, id: string, runAt?: Date) {
    await enqueueJob(
      tx,
      CAMPAIGN_DISPATCH_TASK,
      { organization_id: orgId, campaign_id: id },
      { jobKey: `campaign:${id}`, maxAttempts: 5, ...(runAt ? { runAt } : {}) },
    );
  }

  private async fail(tx: Tx, orgId: string, id: string, reason: string): Promise<string> {
    const c = await tx
      .selectFrom("campaigns")
      .select(["brand_id", "status", "version"])
      .where("id", "=", id)
      .forUpdate()
      .executeTakeFirst();
    if (!c || !["scheduled", "sending"].includes(c.status)) return "skipped";
    await tx
      .updateTable("campaign_recipients")
      .set({ status: "skipped", reason: "campaign_failed" })
      .where("campaign_id", "=", id)
      .where("status", "=", "pending")
      .execute();
    await tx
      .updateTable("campaigns")
      .set({ status: "failed", status_reason: reason, finished_at: this.clock.now(), version: c.version + 1 })
      .where("id", "=", id)
      .execute();
    await audit(tx, systemContext(orgId, newId()), {
      action: "campaign.failed",
      subjectType: "campaign",
      subjectId: id,
      brandId: c.brand_id,
      changes: { reason },
    });
    return `failed (${reason})`;
  }
}

interface Campaign {
  id: string;
  brand_id: string;
  name: string;
  status: string;
  subject: string;
  preheader: string;
  document: unknown;
  audience: CampaignAudience;
  utm: CampaignUtm | null;
  track_clicks: boolean;
  track_opens: boolean;
  send_time: "organization" | "contact_local";
  scheduled_at: Date | null;
  sender_identity_id: string | null;
  queued_count: number;
  launched_by: string | null;
  sending_started_at: Date | null;
  ab_test: AbTest | null;
  ab_decide_at: Date | null;
  ab_winner: "a" | "b" | null;
  version: number;
}
