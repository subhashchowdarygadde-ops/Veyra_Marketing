import { createHmac } from "node:crypto";
import type { Clock } from "../../../shared/clock.js";
import { signatureMatches } from "../../../shared/crypto.js";
import { contactContext, requirePermission, type TenantContext } from "../../../shared/context.js";
import type { Channel } from "../../../shared/db-schema.js";
import { withTenant, type Db } from "../../../shared/db.js";
import { AppError, notFound, validation } from "../../../shared/errors.js";
import { audit } from "../../../shared/audit.js";
import { hashIp, identifierHint } from "../../../shared/identifiers.js";
import type { ConsentService } from "./consent-service.js";

const CHANNELS: Channel[] = ["email", "sms", "whatsapp"];
const LINK_DAYS = 30;

interface LinkClaims {
  /** organization, contact, brand (null = every brand's topics), expiry (unix seconds) */
  o: string;
  c: string;
  b: string | null;
  e: number;
}

interface UnsubscribeClaims {
  /** organization, contact, brand, and what sent the email (e.g. "campaign:<id>") */
  o: string;
  c: string;
  b: string | null;
  s: string;
}

export interface PublicRequest {
  requestId: string;
  ip: string | null;
  userAgent: string | null;
}

/**
 * Hosted preference centre (consent module). A contact opens it with a signed link (no account):
 * the link names the organization, the contact, optionally a brand whose topics are shown, and an
 * expiry. Every change goes into the consent ledger with source preference_centre.
 */
export class PreferenceService {
  private readonly keys: Buffer[];
  private readonly unsubscribeKeys: Buffer[];

  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly consent: ConsentService,
    secret: string,
    private readonly webPublicUrl = "",
    previousSecrets: readonly string[] = [],
  ) {
    const secrets = [secret, ...previousSecrets];
    // A key of its own, derived from the server secret, so links cannot be mistaken for sessions.
    this.keys = secrets.map((s) =>
      createHmac("sha256", s).update("veyra-marketing:preference-links:v1").digest(),
    );
    // Unsubscribe links have their own key: they never open the preference centre, and do not expire.
    // Links signed before a SESSION_SECRET rotation keep working through the previous secrets.
    this.unsubscribeKeys = secrets.map((s) =>
      createHmac("sha256", s).update("veyra-marketing:unsubscribe-links:v1").digest(),
    );
  }

  private get key(): Buffer {
    return this.keys[0]!;
  }

  private get unsubscribeKey(): Buffer {
    return this.unsubscribeKeys[0]!;
  }

  /** A link to the preference centre for one contact (valid 30 days). */
  link(
    orgId: string,
    contactId: string,
    brandId: string | null,
    webPublicUrl: string,
  ): { url: string; token: string; expires_at: Date } {
    const exp = Math.floor(this.clock.now().getTime() / 1000) + LINK_DAYS * 86_400;
    const payload = Buffer.from(
      JSON.stringify({ o: orgId, c: contactId, b: brandId, e: exp } satisfies LinkClaims),
    ).toString("base64url");
    const token = `${payload}.${this.sign(payload)}`;
    return {
      token,
      url: `${webPublicUrl.replace(/\/$/, "")}/preferences?token=${token}`,
      expires_at: new Date(exp * 1000),
    };
  }

  /**
   * The links every marketing email carries (EML-03): the unsubscribe page (in the footer), the
   * one-click address for the List-Unsubscribe header (RFC 8058) and the preference centre. The
   * unsubscribe token names the organization, contact, brand and what sent the email; it does not
   * expire, because people unsubscribe from old emails too.
   */
  emailLinks(
    orgId: string,
    contactId: string,
    brandId: string | null,
    sourceRef: string,
    urls: { web: string; api: string },
  ) {
    const payload = Buffer.from(
      JSON.stringify({ o: orgId, c: contactId, b: brandId, s: sourceRef } satisfies UnsubscribeClaims),
    ).toString("base64url");
    const token = `${payload}.${createHmac("sha256", this.unsubscribeKey).update(payload).digest("base64url")}`;
    return {
      unsubscribe_url: `${urls.web.replace(/\/$/, "")}/unsubscribe?token=${token}`,
      one_click_url: `${urls.api.replace(/\/$/, "")}/api/v1/public/unsubscribe/one-click?token=${token}`,
      preferences_url: this.link(orgId, contactId, brandId, urls.web).url,
    };
  }

  /** What the unsubscribe page shows before the person confirms. */
  async unsubscribeView(token: string) {
    const claims = this.verifyUnsubscribe(token);
    return withTenant(this.db, claims.o, async (tx) => {
      const contact = await tx
        .selectFrom("contacts")
        .select(["id", "primary_email"])
        .where("id", "=", claims.c)
        .executeTakeFirst();
      if (!contact?.primary_email) throw new AppError("not_found", "This link is no longer valid");
      const org = await tx
        .selectFrom("organizations")
        .select(["display_name"])
        .where("id", "=", claims.o)
        .executeTakeFirstOrThrow();
      const brand = claims.b
        ? await tx.selectFrom("brands").select(["name"]).where("id", "=", claims.b).executeTakeFirst()
        : null;
      const sub = await tx
        .selectFrom("contact_subscriptions")
        .select("status")
        .where("contact_id", "=", contact.id)
        .where("channel", "=", "email")
        .where("topic_id", "is", null)
        .executeTakeFirst();
      return {
        organization: org.display_name,
        brand: brand?.name ?? null,
        email: identifierHint("email", contact.primary_email.toLowerCase()),
        unsubscribed: sub?.status === "opted_out",
        preferences_url: this.link(claims.o, contact.id, claims.b, this.webPublicUrl).url,
      };
    });
  }

  /**
   * Unsubscribes the contact from email marketing: opted out in the consent ledger, with the email
   * that carried the link as the source. "one_click" is the mail client's POST (RFC 8058), "link" the
   * person confirming on the unsubscribe page. Doing it again changes nothing.
   */
  async unsubscribe(token: string, via: "one_click" | "link", req: PublicRequest) {
    const claims = this.verifyUnsubscribe(token);
    const ctx = contactContext(claims.o, claims.c, req);
    await withTenant(this.db, claims.o, async (tx) => {
      const contact = await tx
        .selectFrom("contacts")
        .select(["id", "primary_email", "primary_phone"])
        .where("id", "=", claims.c)
        .executeTakeFirst();
      if (!contact) throw new AppError("not_found", "This link is no longer valid");
      await this.consent.recordInTx(tx, ctx, contact, {
        channel: "email",
        status: "opted_out",
        source: "unsubscribe_link",
        source_ref: claims.s.slice(0, 200),
        evidence: {
          via,
          ip_hash: req.ip ? hashIp(claims.o, req.ip) : null,
          user_agent: req.userAgent?.slice(0, 300) ?? null,
        },
      });
    });
    return { unsubscribed: true };
  }

  /** Support: a member with compliance.manage gets a link to send to the contact. */
  async linkForMember(ctx: TenantContext, contactId: string, brandId: string | null, webPublicUrl: string) {
    requirePermission(ctx, "compliance.manage");
    await withTenant(this.db, ctx.orgId, async (tx) => {
      const c = await tx.selectFrom("contacts").select("id").where("id", "=", contactId).executeTakeFirst();
      if (!c) throw notFound("Contact");
      if (brandId) {
        const b = await tx.selectFrom("brands").select("id").where("id", "=", brandId).executeTakeFirst();
        if (!b || (!ctx.brands.all && !ctx.brands.brandIds.includes(brandId))) throw notFound("Brand");
      }
      await audit(tx, ctx, {
        action: "contact.preference_link_created",
        subjectType: "contact",
        subjectId: contactId,
      });
    });
    return this.link(ctx.orgId, contactId, brandId, webPublicUrl);
  }

  /** What the person sees: their channels and the topics they can choose. */
  async view(token: string) {
    const claims = this.verify(token);
    return withTenant(this.db, claims.o, async (tx) => {
      const contact = await tx
        .selectFrom("contacts")
        .select(["id", "first_name", "primary_email", "primary_phone"])
        .where("id", "=", claims.c)
        .executeTakeFirst();
      if (!contact) throw new AppError("not_found", "This link is no longer valid");
      const org = await tx
        .selectFrom("organizations")
        .select(["display_name"])
        .where("id", "=", claims.o)
        .executeTakeFirstOrThrow();
      const brand = claims.b
        ? await tx.selectFrom("brands").select(["name"]).where("id", "=", claims.b).executeTakeFirst()
        : null;
      const summary = (await this.consent.summaries(tx, claims.o, [contact])).get(contact.id)!;
      let topicsQuery = tx
        .selectFrom("subscription_topics")
        .select(["id", "name", "description", "channel", "brand_id"])
        .where("archived_at", "is", null);
      if (claims.b) topicsQuery = topicsQuery.where("brand_id", "=", claims.b);
      const topics = await topicsQuery.orderBy("name").execute();
      const subs = await tx
        .selectFrom("contact_subscriptions")
        .select(["topic_id", "status"])
        .where("contact_id", "=", contact.id)
        .where("topic_id", "is not", null)
        .execute();
      return {
        organization: org.display_name,
        brand: brand?.name ?? null,
        first_name: contact.first_name,
        email: contact.primary_email ? identifierHint("email", contact.primary_email.toLowerCase()) : null,
        phone: contact.primary_phone ? identifierHint("sms", contact.primary_phone) : null,
        channels: Object.fromEntries(
          CHANNELS.filter((ch) => summary[ch].reachable).map((ch) => [
            ch,
            { status: summary[ch].status, suppressed: summary[ch].suppressed },
          ]),
        ),
        topics: topics
          .filter((t) => summary[t.channel].reachable)
          .map((t) => ({
            id: t.id,
            name: t.name,
            description: t.description,
            channel: t.channel,
            status: subs.find((s) => s.topic_id === t.id)?.status ?? "not_set",
          })),
      };
    });
  }

  /**
   * Applies the person's choices. Unsubscribing from a channel opts out of it as a whole;
   * subscribing records consent with the preference centre as proof.
   */
  async update(
    token: string,
    input: {
      channels?: Partial<Record<Channel, "opted_in" | "opted_out">>;
      topics?: Record<string, "opted_in" | "opted_out">;
    },
    req: PublicRequest,
  ) {
    const claims = this.verify(token);
    const ctx = contactContext(claims.o, claims.c, req);
    await withTenant(this.db, claims.o, async (tx) => {
      const contact = await tx
        .selectFrom("contacts")
        .select(["id", "primary_email", "primary_phone"])
        .where("id", "=", claims.c)
        .executeTakeFirst();
      if (!contact) throw new AppError("not_found", "This link is no longer valid");
      const evidence = {
        via: "preference_centre",
        ip_hash: req.ip ? hashIp(claims.o, req.ip) : null,
        user_agent: req.userAgent?.slice(0, 300) ?? null,
      };
      if (input.topics) {
        const ids = Object.keys(input.topics);
        if (ids.length) {
          let q = tx
            .selectFrom("subscription_topics")
            .select(["id", "channel"])
            .where("id", "in", ids)
            .where("archived_at", "is", null);
          if (claims.b) q = q.where("brand_id", "=", claims.b);
          const found = await q.execute();
          if (found.length !== ids.length)
            throw validation("Check your choices", [
              { field: "topics", code: "not_found", message: "A topic is no longer available" },
            ]);
        }
      }
      for (const [channel, status] of Object.entries(input.channels ?? {}) as [
        Channel,
        "opted_in" | "opted_out",
      ][])
        await this.consent.recordInTx(tx, ctx, contact, {
          channel,
          status,
          basis: status === "opted_in" ? "consent" : null,
          source: "preference_centre",
          evidence,
        });
      for (const [topicId, status] of Object.entries(input.topics ?? {})) {
        const t = await tx
          .selectFrom("subscription_topics")
          .select("channel")
          .where("id", "=", topicId)
          .executeTakeFirstOrThrow();
        await this.consent.recordInTx(tx, ctx, contact, {
          channel: t.channel,
          topic_id: topicId,
          status,
          basis: status === "opted_in" ? "consent" : null,
          source: "preference_centre",
          evidence,
        });
      }
    });
    return this.view(token);
  }

  private verifyUnsubscribe(token: string): UnsubscribeClaims {
    const invalid = () =>
      new AppError("not_found", "This link is not valid. Open the link from the email again.");
    const [payload, sig] = token.split(".");
    if (!payload || !sig) throw invalid();
    const sign = (key: Buffer) => createHmac("sha256", key).update(payload).digest("base64url");
    if (!signatureMatches(this.unsubscribeKeys, sign, sig)) throw invalid();
    try {
      const c = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as UnsubscribeClaims;
      if (typeof c.o !== "string" || typeof c.c !== "string" || typeof c.s !== "string") throw invalid();
      return c;
    } catch {
      throw invalid();
    }
  }

  private sign(payload: string) {
    return createHmac("sha256", this.key).update(payload).digest("base64url");
  }

  private verify(token: string): LinkClaims {
    const invalid = () =>
      new AppError("not_found", "This link is not valid. Use the newest link you received.");
    const [payload, sig] = token.split(".");
    if (!payload || !sig) throw invalid();
    const sign = (key: Buffer) => createHmac("sha256", key).update(payload).digest("base64url");
    if (!signatureMatches(this.keys, sign, sig)) throw invalid();
    let claims: LinkClaims;
    try {
      claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as LinkClaims;
    } catch {
      throw invalid();
    }
    if (claims.e * 1000 < this.clock.now().getTime())
      throw new AppError("not_found", "This link has expired. Use the link in a newer email.");
    return claims;
  }
}
