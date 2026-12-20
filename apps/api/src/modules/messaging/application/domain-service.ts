import { generateKeyPairSync, randomBytes } from "node:crypto";
import { sql } from "kysely";
import { audit } from "../../../shared/audit.js";
import type { Clock } from "../../../shared/clock.js";
import {
  requireAllBrands,
  requirePermission,
  systemContext,
  type TenantContext,
} from "../../../shared/context.js";
import type { SecretBox } from "../../../shared/crypto.js";
import { isUniqueViolation, withTenant, type Db, type Tx } from "../../../shared/db.js";
import { AppError, conflict, notFound, validation } from "../../../shared/errors.js";
import { newId } from "../../../shared/ids.js";
import {
  checkRecords,
  expectedRecords,
  isFreeMailDomain,
  isTestDomain,
  normaliseDomain,
  type DnsLookup,
} from "../domain/domains.js";
import type { EmailProvider } from "./providers.js";

const MAX_DOMAINS = 50;

const COLUMNS = [
  "id",
  "domain",
  "status",
  "dkim_selector",
  "dkim_public_key",
  "mail_from_domain",
  "dkim_status",
  "mail_from_status",
  "dmarc_status",
  "check_details",
  "provider_status",
  "last_checked_at",
  "verified_at",
  "created_at",
  "updated_at",
] as const;

export interface DomainSettings {
  /** Region of the email provider (the hosting cell's region): the MAIL FROM MX points there. */
  region: string;
  /** DNS_TEST_DOMAINS: `.test` domains verify without DNS (never in production). */
  testDomains: boolean;
}

/**
 * Sending domains (messaging module, EML-05). Adding a domain creates its DKIM key pair and the
 * records to publish; checks look the records up in DNS (on request and hourly) and register the
 * domain with the email provider. A domain is verified when DKIM and the return path (MAIL FROM MX
 * and SPF) are published; DMARC is reported and needed for bulk campaigns.
 */
export class DomainService {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    /** Null in the worker: it only re-checks DNS; registration with the provider is done by the API. */
    private readonly keys: SecretBox | null,
    private readonly dns: DnsLookup,
    private readonly provider: EmailProvider,
    private readonly settings: DomainSettings,
  ) {}

  async list(ctx: TenantContext) {
    requirePermission(ctx, "content.read");
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const rows = await tx.selectFrom("sending_domains").select(COLUMNS).orderBy("domain").execute();
      return rows.map((d) => this.view(d));
    });
  }

  async get(ctx: TenantContext, id: string) {
    requirePermission(ctx, "content.read");
    return withTenant(this.db, ctx.orgId, async (tx) => this.view(await this.find(tx, id)));
  }

  async create(ctx: TenantContext, input: { domain: string }) {
    requirePermission(ctx, "channels.manage");
    requireAllBrands(ctx);
    const domain = normaliseDomain(input.domain);
    if (!domain)
      throw validation("Check the highlighted fields", [
        { field: "domain", code: "invalid", message: "Enter a domain name such as example.com" },
      ]);
    if (isFreeMailDomain(domain))
      throw validation("Check the highlighted fields", [
        {
          field: "domain",
          code: "free_mail",
          message:
            "Marketing email cannot be sent as a free mailbox provider: use a domain your organization owns",
        },
      ]);
    const { publicKey, privateKey } = generateKeyPairSync("rsa", {
      modulusLength: 2048,
      publicKeyEncoding: { type: "spki", format: "der" },
      privateKeyEncoding: { type: "pkcs8", format: "pem" },
    });
    const id = newId();
    try {
      await withTenant(this.db, ctx.orgId, async (tx) => {
        const { n } = await tx
          .selectFrom("sending_domains")
          .select((eb) => eb.fn.countAll<string>().as("n"))
          .executeTakeFirstOrThrow();
        if (Number(n) >= MAX_DOMAINS)
          throw new AppError("limit_exceeded", `An organization can have ${MAX_DOMAINS} sending domains`);
        await tx
          .insertInto("sending_domains")
          .values({
            id,
            organization_id: ctx.orgId,
            domain,
            // A selector of our own per domain, so keys can be rotated and never clash with others.
            dkim_selector: `vm${randomBytes(4).toString("hex")}`,
            dkim_public_key: publicKey.toString("base64"),
            dkim_private_key: this.requireKeys().seal(privateKey),
            mail_from_domain: `bounce.${domain}`,
            check_details: "{}",
            created_by: ctx.userId,
          })
          .execute();
        await audit(tx, ctx, {
          action: "sending_domain.created",
          subjectType: "sending_domain",
          subjectId: id,
          changes: { domain },
        });
      });
    } catch (err) {
      if (isUniqueViolation(err))
        throw conflict("This domain has already been added", [
          { field: "domain", code: "duplicate", message: "Already added" },
        ]);
      throw err;
    }
    return this.check(ctx, id);
  }

  /** Looks the records up now and registers the domain with the provider. */
  async check(ctx: TenantContext, id: string) {
    requirePermission(ctx, "channels.manage");
    const d = await withTenant(this.db, ctx.orgId, (tx) =>
      tx.selectFrom("sending_domains").selectAll().where("id", "=", id).executeTakeFirst(),
    );
    if (!d) throw notFound("Sending domain");
    await this.runCheck(ctx, d);
    return this.get(ctx, id);
  }

  async remove(ctx: TenantContext, id: string) {
    requirePermission(ctx, "channels.manage");
    requireAllBrands(ctx);
    await withTenant(this.db, ctx.orgId, async (tx) => {
      const d = await this.find(tx, id);
      const used = await tx
        .selectFrom("sender_identities")
        .select("id")
        .where("sending_domain_id", "=", id)
        .where("archived_at", "is", null)
        .executeTakeFirst();
      if (used)
        throw conflict("Archive the sender addresses that use this domain first", [
          { code: "in_use", message: "In use by sender addresses" },
        ]);
      await tx.deleteFrom("sending_domains").where("id", "=", id).execute();
      await audit(tx, ctx, {
        action: "sending_domain.deleted",
        subjectType: "sending_domain",
        subjectId: id,
        changes: { domain: d.domain },
      });
    });
  }

  /** Hourly job: re-checks pending domains (first 7 days) and verified ones (daily). */
  async checkDue(limit = 100): Promise<number> {
    const due = await sql<{
      id: string;
      organization_id: string;
    }>`SELECT * FROM app_sending_domains_due(${limit})`.execute(this.db);
    for (const row of due.rows) {
      const ctx = systemContext(row.organization_id, newId());
      const d = await withTenant(this.db, row.organization_id, (tx) =>
        tx.selectFrom("sending_domains").selectAll().where("id", "=", row.id).executeTakeFirst(),
      );
      if (d) await this.runCheck(ctx, d);
    }
    return due.rows.length;
  }

  private async runCheck(
    ctx: TenantContext,
    d: {
      id: string;
      domain: string;
      status: string;
      dkim_selector: string;
      dkim_public_key: string;
      dkim_private_key: string;
      mail_from_domain: string;
      provider_status: string | null;
    },
  ) {
    const records = expectedRecords(d, this.settings.region);
    const test = this.settings.testDomains && isTestDomain(d.domain);
    const result = test
      ? { dkim: true, mail_from: true, dmarc: true, found: { note: ["Test domain: DNS not looked up"] } }
      : await checkRecords(records, this.dns);
    let providerStatus = d.provider_status;
    let providerError: string | null = null;
    if (this.keys)
      try {
        providerStatus = await this.provider.registerDomain({
          domain: d.domain,
          selector: d.dkim_selector,
          privateKey: this.keys.open(d.dkim_private_key),
          mailFromDomain: d.mail_from_domain,
        });
      } catch (err) {
        providerError = (err as Error).message.slice(0, 300);
      }
    const s = (ok: boolean) => (ok ? "verified" : "pending") as "verified" | "pending";
    const verified = result.dkim && result.mail_from;
    const now = this.clock.now();
    // Records that were verified and are gone again turn the domain to failed, so sending stops.
    const status = verified ? "verified" : d.status === "verified" ? "failed" : "pending";
    await withTenant(this.db, ctx.orgId, async (tx) => {
      await tx
        .updateTable("sending_domains")
        .set({
          status,
          dkim_status: s(result.dkim),
          mail_from_status: s(result.mail_from),
          dmarc_status: s(result.dmarc),
          check_details: JSON.stringify({ found: result.found, provider_error: providerError }),
          provider_status: providerStatus,
          last_checked_at: now,
          ...(verified && d.status !== "verified" ? { verified_at: now } : {}),
        })
        .where("id", "=", d.id)
        .execute();
      if (status !== d.status)
        await audit(tx, ctx, {
          action: `sending_domain.${status}`,
          subjectType: "sending_domain",
          subjectId: d.id,
          changes: { domain: d.domain, from: d.status, to: status },
        });
    });
  }

  private requireKeys(): SecretBox {
    if (!this.keys) throw new Error("DomainService without keys cannot create domains");
    return this.keys;
  }

  private async find(tx: Tx, id: string) {
    const d = await tx.selectFrom("sending_domains").select(COLUMNS).where("id", "=", id).executeTakeFirst();
    if (!d) throw notFound("Sending domain");
    return d;
  }

  private view(d: Awaited<ReturnType<DomainService["find"]>>) {
    const { dkim_public_key: _key, ...rest } = d;
    return {
      ...rest,
      records: expectedRecords(d, this.settings.region),
      test_domain: this.settings.testDomains && isTestDomain(d.domain),
    };
  }
}
