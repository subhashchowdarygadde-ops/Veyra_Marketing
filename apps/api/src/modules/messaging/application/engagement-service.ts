import { createHmac } from "node:crypto";
import { sql } from "kysely";
import type { Clock } from "../../../shared/clock.js";
import { systemContext } from "../../../shared/context.js";
import { withTenant, type Db, type Tx } from "../../../shared/db.js";
import { newId } from "../../../shared/ids.js";
import { enqueueEvent } from "../../../shared/outbox.js";
import { scheduleRollup } from "./rollup-service.js";
import {
  NO_LINK,
  addPixel,
  looksAutomated,
  rewriteLinks,
  signTracking,
  trackableLinks,
  verifyTracking,
} from "../domain/engagement.js";

/** What to track in one email (QueuedEmail.tracking). */
export interface TrackingOptions {
  clicks: boolean;
  opens: boolean;
  /** Hosts whose links are left alone (our own: unsubscribe, preferences, images). */
  skip_hosts: string[];
}

/**
 * Click and open tracking (EML-04). When a message is queued its web links are replaced by signed
 * redirect links and, if asked, the open pixel is added. A click records the first click on each
 * link (`message.clicked`, once per link) and goes on to the address; an open records the first open
 * (`message.opened`). Clicks that look like link scanners are kept apart and not reported.
 */
export class EngagementService {
  private readonly key: Buffer;
  /** The current key, then keys from earlier SESSION_SECRET values: links in emails already sent. */
  private readonly keys: Buffer[];
  private readonly base: string;

  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    secret: string,
    trackingUrl: string,
    previousSecrets: readonly string[] = [],
  ) {
    this.keys = [secret, ...previousSecrets].map((s) =>
      createHmac("sha256", s).update("veyra-marketing:tracking-links:v1").digest(),
    );
    this.key = this.keys[0]!;
    this.base = trackingUrl.replace(/\/+$/, "");
  }

  /** The tracked HTML of one message, in the transaction that queues it. */
  async instrument(
    tx: Tx,
    orgId: string,
    messageId: string,
    source: { type: "campaign" | "journey"; id: string },
    html: string,
    o: TrackingOptions,
  ): Promise<string> {
    let out = html;
    if (o.clicks) {
      const urls = trackableLinks(html, new Set(o.skip_hosts.map((h) => h.toLowerCase())));
      const ids = await this.linkIds(tx, orgId, source, urls);
      out = rewriteLinks(out, (url) => {
        const linkId = ids.get(url);
        return linkId ? this.url("r", { orgId, messageId, linkId }) : null;
      });
    }
    if (o.opens) out = addPixel(out, this.url("o", { orgId, messageId, linkId: NO_LINK }));
    return out;
  }

  /**
   * A click on a tracked link: the address to go to, or null when the token is not valid. Scanner
   * clicks go to the address too, but are recorded apart and do not count.
   */
  async click(token: string, request: { method: string; userAgent?: string }): Promise<string | null> {
    const claims = this.verify(token);
    if (!claims || claims.linkId === NO_LINK) return null;
    return withTenant(this.db, claims.orgId, async (tx) => {
      const link = await tx
        .selectFrom("tracked_links")
        .select(["id", "url", "source_type", "source_id"])
        .where("id", "=", claims.linkId)
        .executeTakeFirst();
      if (!link) return null;
      const message = await this.message(tx, claims.messageId);
      // The message may have been deleted with its contact: the link still works.
      if (!message) return link.url;
      const now = this.clock.now();
      const automated = looksAutomated(
        { method: request.method, userAgent: request.userAgent, sentAt: message.sent_at },
        now,
      );
      const recorded = await this.recordEvent(tx, claims.orgId, message.id, "clicked", {
        dedupe: `${automated ? "automated-click" : "click"}:${link.id}`,
        data: { link_id: link.id, url: link.url, automated },
      });
      if (automated) return link.url;
      await scheduleRollup(tx, message.id);
      await sql`
        INSERT INTO link_clicks (organization_id, message_id, link_id, first_at, last_at)
        VALUES (${claims.orgId}, ${message.id}, ${link.id}, ${now}, ${now})
        ON CONFLICT (message_id, link_id) DO UPDATE SET clicks = link_clicks.clicks + 1, last_at = EXCLUDED.last_at`.execute(
        tx,
      );
      if (!message.first_clicked_at)
        await tx
          .updateTable("messages")
          .set({ first_clicked_at: now })
          .where("id", "=", message.id)
          .execute();
      if (recorded && message.contact_id && message.source_id && isSource(message.source_type))
        await enqueueEvent(tx, systemContext(claims.orgId, newId()), {
          type: "message.clicked",
          subjectType: "message",
          subjectId: message.id,
          data: {
            message_id: message.id,
            contact_id: message.contact_id,
            source_type: message.source_type,
            source_id: message.source_id,
            link_id: link.id,
            url: link.url,
          },
        });
      return link.url;
    });
  }

  /** The open pixel was loaded. Returns whether the token was valid; the pixel is served either way. */
  async open(token: string): Promise<boolean> {
    const claims = this.verify(token);
    if (!claims || claims.linkId !== NO_LINK) return false;
    return withTenant(this.db, claims.orgId, async (tx) => {
      const message = await this.message(tx, claims.messageId);
      if (!message) return true;
      const recorded = await this.recordEvent(tx, claims.orgId, message.id, "opened", {
        dedupe: "open",
        data: {},
      });
      if (!recorded) return true;
      await scheduleRollup(tx, message.id);
      await tx
        .updateTable("messages")
        .set({ first_opened_at: this.clock.now() })
        .where("id", "=", message.id)
        .execute();
      if (message.contact_id && message.source_id && isSource(message.source_type))
        await enqueueEvent(tx, systemContext(claims.orgId, newId()), {
          type: "message.opened",
          subjectType: "message",
          subjectId: message.id,
          data: {
            message_id: message.id,
            contact_id: message.contact_id,
            source_type: message.source_type,
            source_id: message.source_id,
          },
        });
      return true;
    });
  }

  private url(kind: "r" | "o", claims: { orgId: string; messageId: string; linkId: string }): string {
    return `${this.base}/api/v1/public/${kind}/${signTracking(this.key, claims)}`;
  }

  private async message(tx: Tx, id: string) {
    const m = await tx
      .selectFrom("messages")
      .select(["id", "contact_id", "source_type", "source_id", "status", "status_at", "first_clicked_at"])
      .where("id", "=", id)
      .executeTakeFirst();
    if (!m) return null;
    return { ...m, sent_at: ["accepted", "delivered"].includes(m.status) ? m.status_at : null };
  }

  /** One event per message and dedupe key; true when this one is the first. */
  private async recordEvent(
    tx: Tx,
    orgId: string,
    messageId: string,
    type: "opened" | "clicked",
    e: { dedupe: string; data: Record<string, unknown> },
  ): Promise<boolean> {
    const inserted = await tx
      .insertInto("message_events")
      .values({
        id: newId(),
        organization_id: orgId,
        message_id: messageId,
        type,
        data: JSON.stringify(e.data),
        dedupe_key: e.dedupe,
        occurred_at: this.clock.now(),
      })
      .onConflict((oc) =>
        oc.columns(["message_id", "dedupe_key"]).where("dedupe_key", "is not", null).doNothing(),
      )
      .returning("id")
      .executeTakeFirst();
    return !!inserted;
  }

  private async linkIds(
    tx: Tx,
    orgId: string,
    source: { type: "campaign" | "journey"; id: string },
    urls: string[],
  ): Promise<Map<string, string>> {
    const ids = new Map<string, string>();
    if (urls.length === 0) return ids;
    // One upsert per message (no cache across transactions: a rolled-back link must not be reused).
    // DO UPDATE (to the same value) so that existing rows are returned too.
    const rows = await tx
      .insertInto("tracked_links")
      .values(
        urls.map((url) => ({
          id: newId(),
          organization_id: orgId,
          source_type: source.type,
          source_id: source.id,
          url,
        })),
      )
      .onConflict((oc) =>
        oc
          .columns(["organization_id", "source_type", "source_id", "url"])
          .doUpdateSet({ url: (eb) => eb.ref("excluded.url") }),
      )
      .returning(["id", "url"])
      .execute();
    for (const r of rows) ids.set(r.url, r.id);
    return ids;
  }

  private verify(token: string) {
    for (const key of this.keys) {
      const claims = verifyTracking(key, token);
      if (claims) return claims;
    }
    return null;
  }
}

function isSource(t: string): t is "campaign" | "journey" {
  return t === "campaign" || t === "journey";
}
