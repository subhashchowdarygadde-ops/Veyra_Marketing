import { randomBytes } from "node:crypto";
import { audit } from "../../../shared/audit.js";
import { requirePermission, type TenantContext } from "../../../shared/context.js";
import { isUniqueViolation, withTenant, type Db, type Tx } from "../../../shared/db.js";
import { AppError, conflict, notFound, validation } from "../../../shared/errors.js";
import { newId } from "../../../shared/ids.js";
import type { Clock } from "../../../shared/clock.js";

const HOST = /^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const MAX_DOMAINS = 10;
/** The TXT record that proves control of a host: `_veyra-pages.<host>`. */
export const VERIFY_PREFIX = "_veyra-pages";
const VERIFY_VALUE = "veyra-pages-verification=";

/** TXT lookup (the system resolver in production, faked in tests). */
export type TxtLookup = (name: string) => Promise<string[]>;

export interface PageDomainsConfig {
  /** Host customers point their CNAME at (the pages service), e.g. pages.veyra-marketing.com. */
  cnameTarget: string;
  /** Hosts that customers may never claim: the app's and the pages service's own. */
  reservedHosts: string[];
  /** DNS_TEST_DOMAINS (development and tests only): `.test` hosts verify without a lookup. */
  testDomains: boolean;
}

const COLUMNS = [
  "id",
  "hostname",
  "verification_token",
  "status",
  "verified_at",
  "last_checked_at",
  "last_error",
  "created_at",
] as const;

/** Lower case, no scheme, path, port or trailing dot. Null when it is not a host name. */
export function normalizeHost(input: string): string | null {
  let h = input.trim().toLowerCase();
  h = h
    .replace(/^https?:\/\//, "")
    .replace(/[/?#].*$/, "")
    .replace(/:\d+$/, "")
    .replace(/\.$/, "");
  return h.length <= 253 && HOST.test(h) ? h : null;
}

/**
 * Custom domains for landing pages (content module, 5c). An organization adds a host, publishes a
 * TXT record to prove it controls it, and points the host at the pages service with a CNAME. Once
 * verified, its pages can be served at https://<host>/<page address>. Certificates are the hosting
 * layer's job (managed TLS), which is outside this service.
 */
export class PageDomainService {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly txt: TxtLookup,
    private readonly config: PageDomainsConfig,
  ) {}

  async list(ctx: TenantContext) {
    requirePermission(ctx, "forms.read");
    return withTenant(this.db, ctx.orgId, async (tx) =>
      (await tx.selectFrom("page_domains").select(COLUMNS).orderBy("hostname").execute()).map((d) =>
        this.view(d),
      ),
    );
  }

  async create(ctx: TenantContext, input: { hostname: string }) {
    requirePermission(ctx, "channels.manage");
    const host = normalizeHost(input.hostname);
    const bad = (message: string) =>
      validation("Check the domain", [{ field: "hostname", code: "invalid", message }]);
    if (!host) throw bad("Enter a host name such as offers.example.com");
    if (host.split(".").length < 3)
      throw bad("Use a subdomain such as offers.example.com (a bare domain cannot point here with a CNAME)");
    const reserved = this.config.reservedHosts.map((h) => h.toLowerCase());
    if (reserved.some((r) => host === r || host.endsWith(`.${r}`)))
      throw bad("This host belongs to VEYRA Marketing");
    const id = newId();
    try {
      await withTenant(this.db, ctx.orgId, async (tx) => {
        const { n } = await tx
          .selectFrom("page_domains")
          .select((eb) => eb.fn.countAll<string>().as("n"))
          .executeTakeFirstOrThrow();
        if (Number(n) >= MAX_DOMAINS)
          throw new AppError("limit_exceeded", `An organization can have ${MAX_DOMAINS} page domains`);
        await tx
          .insertInto("page_domains")
          .values({
            id,
            organization_id: ctx.orgId,
            hostname: host,
            verification_token: randomBytes(24).toString("base64url"),
            created_by: ctx.userId,
          })
          .execute();
        await audit(tx, ctx, {
          action: "page_domain.created",
          subjectType: "page_domain",
          subjectId: id,
          changes: { hostname: host },
        });
      });
    } catch (err) {
      if (isUniqueViolation(err))
        throw conflict("This domain is already added", [
          { field: "hostname", code: "taken", message: "This domain is already added" },
        ]);
      throw err;
    }
    return this.get(ctx, id);
  }

  async get(ctx: TenantContext, id: string) {
    requirePermission(ctx, "forms.read");
    return withTenant(this.db, ctx.orgId, async (tx) => this.view(await this.find(tx, id)));
  }

  /** Looks up the TXT record and marks the domain verified when it matches. */
  async verify(ctx: TenantContext, id: string) {
    requirePermission(ctx, "channels.manage");
    const d = await withTenant(this.db, ctx.orgId, (tx) => this.find(tx, id));
    const name = `${VERIFY_PREFIX}.${d.hostname}`;
    let error: string | null = null;
    if (!(this.config.testDomains && d.hostname.endsWith(".test"))) {
      const found = await this.txt(name).catch(() => [] as string[]);
      if (!found.some((t) => t.trim() === `${VERIFY_VALUE}${d.verification_token}`))
        error = found.length
          ? `The TXT record at ${name} has a different value`
          : `No TXT record found at ${name} yet. DNS changes can take up to an hour.`;
    }
    const now = this.clock.now();
    try {
      await withTenant(this.db, ctx.orgId, async (tx) => {
        await tx
          .updateTable("page_domains")
          .set(
            error
              ? { last_checked_at: now, last_error: error }
              : {
                  last_checked_at: now,
                  last_error: null,
                  status: "verified",
                  verified_at: d.verified_at ?? now,
                },
          )
          .where("id", "=", id)
          .execute();
        if (!error && d.status !== "verified")
          await audit(tx, ctx, {
            action: "page_domain.verified",
            subjectType: "page_domain",
            subjectId: id,
            changes: { hostname: d.hostname },
          });
      });
    } catch (err) {
      if (isUniqueViolation(err))
        throw conflict("Another organization already uses this domain", [
          { field: "hostname", code: "taken", message: "Another organization already uses this domain" },
        ]);
      throw err;
    }
    return this.get(ctx, id);
  }

  /** Forms module port: whether the host is one of the organization's verified page domains. */
  async isVerifiedHost(orgId: string, host: string) {
    return withTenant(this.db, orgId, async (tx) =>
      Boolean(
        await tx
          .selectFrom("page_domains")
          .select("id")
          .where("hostname", "=", host.toLowerCase())
          .where("status", "=", "verified")
          .executeTakeFirst(),
      ),
    );
  }

  /** Pages on the domain go back to the platform address. */
  async remove(ctx: TenantContext, id: string) {
    requirePermission(ctx, "channels.manage");
    await withTenant(this.db, ctx.orgId, async (tx) => {
      const d = await this.find(tx, id);
      await tx.deleteFrom("page_domains").where("id", "=", id).execute();
      await audit(tx, ctx, {
        action: "page_domain.deleted",
        subjectType: "page_domain",
        subjectId: id,
        changes: { hostname: d.hostname },
      });
    });
  }

  private view(d: {
    id: string;
    hostname: string;
    verification_token: string;
    status: "pending" | "verified";
    verified_at: Date | null;
    last_checked_at: Date | null;
    last_error: string | null;
    created_at: Date;
  }) {
    const { verification_token, ...rest } = d;
    return {
      ...rest,
      records: [
        {
          type: "TXT",
          name: `${VERIFY_PREFIX}.${d.hostname}`,
          value: `${VERIFY_VALUE}${verification_token}`,
        },
        { type: "CNAME", name: d.hostname, value: this.config.cnameTarget },
      ],
    };
  }

  private async find(tx: Tx, id: string) {
    const d = await tx.selectFrom("page_domains").select(COLUMNS).where("id", "=", id).executeTakeFirst();
    if (!d) throw notFound("Domain");
    return d;
  }
}
