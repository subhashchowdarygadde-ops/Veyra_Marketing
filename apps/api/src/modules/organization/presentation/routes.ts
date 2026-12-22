import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { AppError } from "../../../shared/errors.js";
import { clientInfo, ok, requireUser } from "../../../shared/http.js";
import type { AccessService } from "../application/access-service.js";
import type { BrandService } from "../application/brand-service.js";
import type { ClosureService } from "../application/closure-service.js";
import type { InvitationService } from "../application/invitation-service.js";
import type { MemberService } from "../application/member-service.js";
import type { OrganizationService } from "../application/organization-service.js";
import type { RoleService } from "../application/role-service.js";

export interface OrganizationServices {
  access: AccessService;
  organizations: OrganizationService;
  brands: BrandService;
  members: MemberService;
  invitations: InvitationService;
  roles: RoleService;
  closures: ClosureService;
  /** Provided by the identity module: throws a validation error when the password is wrong. */
  verifyPassword: (userId: string, password: string) => Promise<void>;
  /** Provided by the identity module through the composition root (no direct module import). */
  setActiveOrganization: (sessionId: string, orgId: string | null) => Promise<void>;
}

const PostalAddress = z
  .object({
    // Free-form lines: address formats differ by country (GLOBAL_READINESS.md).
    lines: z.array(z.string().trim().min(1).max(200)).min(1).max(5),
    city: z.string().trim().max(120).optional(),
    region: z.string().trim().max(120).optional(),
    postal_code: z.string().trim().max(32).optional(),
    country: z.string().length(2),
  })
  .strict();

const OrgBody = z
  .object({
    display_name: z.string().trim().min(1).max(200),
    legal_name: z.string().trim().min(1).max(200).optional(),
    country: z.string().length(2),
    default_locale: z.string().min(2).max(35),
    time_zone: z.string().min(1).max(64),
    currency: z.string().length(3),
    postal_address: PostalAddress.nullable().optional(),
  })
  .strict();

const BrandBody = z
  .object({
    name: z.string().trim().min(1).max(120),
    legal_footer_text: z.string().trim().max(2000).nullable().optional(),
    footer_address: PostalAddress.nullable().optional(),
  })
  .strict();

const BrandAccess = {
  brand_access: z.enum(["all", "selected"]),
  brand_ids: z.array(z.uuid()).max(500).optional(),
};

const IdParam = z.object({ id: z.uuid() });

export function organizationRoutes(app: FastifyInstance, s: OrganizationServices) {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const request = (req: { id: string; ip: string; headers: Record<string, unknown> }) => ({
    requestId: req.id,
    ...clientInfo(req as never),
  });

  // ----- organizations the user belongs to, onboarding, switching -----

  r.get("/me/organizations", async (req) => {
    const p = requireUser(req);
    const list = await s.access.memberships(p.userId);
    return ok(
      req,
      list.map((m) => ({ ...m, active: m.organization_id === p.orgId })),
    );
  });

  r.post(
    "/organizations",
    // Whoever creates the organization accepts the Data Processing Agreement for it (Legal C).
    { schema: { body: OrgBody.extend({ accept_dpa: z.literal(true) }).strict() } },
    async (req, reply) => {
      const p = requireUser(req);
      const { accept_dpa: _accepted, ...input } = req.body;
      const org = await s.organizations.create(p, input, request(req));
      await s.setActiveOrganization(p.sessionId, org.id);
      reply.code(201);
      return ok(req, org);
    },
  );

  r.post(
    "/session/organization",
    { schema: { body: z.object({ organization_id: z.uuid() }) } },
    async (req) => {
      const p = requireUser(req);
      const member = (await s.access.memberships(p.userId)).find(
        (m) => m.organization_id === req.body.organization_id,
      );
      // Not a member, or a disabled one: reported as not found, never as "exists but forbidden".
      if (!member || member.status !== "active") throw new AppError("not_found", "Organization not found");
      await s.setActiveOrganization(p.sessionId, member.organization_id);
      return ok(req, { organization_id: member.organization_id });
    },
  );

  // ----- the active organization -----

  r.get("/organization", async (req) => ok(req, await s.organizations.get(await req.tenant())));

  r.patch("/organization", { schema: { body: OrgBody.partial() } }, async (req) =>
    ok(req, await s.organizations.update(await req.tenant(), req.body)),
  );

  r.post(
    "/organization/agreements",
    { schema: { body: z.object({ document: z.literal("dpa") }).strict() } },
    async (req) => ok(req, await s.organizations.acceptDpa(await req.tenant())),
  );

  // ----- closing the organization (owner only; data deleted after the grace period) -----

  r.get("/organization/closure", async (req) => ok(req, await s.closures.get(await req.tenant())));

  r.post(
    "/organization/closure",
    {
      schema: {
        body: z.object({ confirm_slug: z.string().max(60), password: z.string().min(1).max(200) }).strict(),
      },
    },
    async (req) => {
      const p = requireUser(req);
      const ctx = await req.tenant();
      return ok(
        req,
        await s.closures.request(ctx, { confirm_slug: req.body.confirm_slug }, () =>
          s.verifyPassword(p.userId, req.body.password),
        ),
      );
    },
  );

  r.delete("/organization/closure", async (req) => ok(req, await s.closures.cancel(await req.tenant())));

  // ----- brands -----

  r.get(
    "/brands",
    { schema: { querystring: z.object({ include_archived: z.enum(["true", "false"]).optional() }) } },
    async (req) =>
      ok(
        req,
        await s.brands.list(await req.tenant(), { includeArchived: req.query.include_archived === "true" }),
      ),
  );

  r.post("/brands", { schema: { body: BrandBody } }, async (req, reply) => {
    const brand = await s.brands.create(await req.tenant(), req.body);
    reply.code(201);
    return ok(req, brand);
  });

  r.get("/brands/:id", { schema: { params: IdParam } }, async (req) =>
    ok(req, await s.brands.get(await req.tenant(), req.params.id)),
  );

  r.patch("/brands/:id", { schema: { params: IdParam, body: BrandBody.partial() } }, async (req) =>
    ok(req, await s.brands.update(await req.tenant(), req.params.id, req.body)),
  );

  r.put(
    "/brands/:id/kit",
    { schema: { params: IdParam, body: z.record(z.string(), z.unknown()) } },
    async (req) => ok(req, await s.brands.updateKit(await req.tenant(), req.params.id, req.body as never)),
  );

  r.post("/brands/:id/archive", { schema: { params: IdParam } }, async (req) =>
    ok(req, await s.brands.archive(await req.tenant(), req.params.id)),
  );
  r.post("/brands/:id/restore", { schema: { params: IdParam } }, async (req) =>
    ok(req, await s.brands.restore(await req.tenant(), req.params.id)),
  );
  r.post("/brands/:id/make-default", { schema: { params: IdParam } }, async (req) =>
    ok(req, await s.brands.makeDefault(await req.tenant(), req.params.id)),
  );

  // ----- members -----

  r.get("/members", async (req) => ok(req, await s.members.list(await req.tenant())));

  r.patch(
    "/members/:id",
    {
      schema: {
        params: IdParam,
        body: z
          .object({
            role_id: z.uuid().optional(),
            brand_access: BrandAccess.brand_access.optional(),
            brand_ids: BrandAccess.brand_ids,
          })
          .strict(),
      },
    },
    async (req) => ok(req, await s.members.update(await req.tenant(), req.params.id, req.body)),
  );

  r.post("/members/:id/disable", { schema: { params: IdParam } }, async (req, reply) => {
    await s.members.setStatus(await req.tenant(), req.params.id, "disabled");
    reply.code(204);
  });
  r.post("/members/:id/enable", { schema: { params: IdParam } }, async (req, reply) => {
    await s.members.setStatus(await req.tenant(), req.params.id, "active");
    reply.code(204);
  });

  // ----- invitations -----

  r.get("/invitations", async (req) => ok(req, await s.invitations.list(await req.tenant())));

  r.post(
    "/invitations",
    {
      schema: {
        body: z
          .object({ email: z.string().trim().email().max(254), role_id: z.uuid(), ...BrandAccess })
          .strict(),
      },
    },
    async (req, reply) => {
      const inv = await s.invitations.create(await req.tenant(), req.body);
      reply.code(201);
      return ok(req, inv);
    },
  );

  r.delete("/invitations/:id", { schema: { params: IdParam } }, async (req, reply) => {
    await s.invitations.revoke(await req.tenant(), req.params.id);
    reply.code(204);
  });

  // Public preview (organization name and inviter only) so the sign-up page can show it.
  r.get(
    "/invitations/preview/:token",
    { config: { public: true }, schema: { params: z.object({ token: z.string().min(10).max(200) }) } },
    async (req) => ok(req, await s.invitations.preview(req.params.token)),
  );

  r.post(
    "/invitations/accept",
    { schema: { body: z.object({ token: z.string().min(10).max(200) }) } },
    async (req) => {
      const p = requireUser(req);
      const result = await s.invitations.accept(p, req.body.token, request(req));
      await s.setActiveOrganization(p.sessionId, result.organization_id);
      return ok(req, result);
    },
  );

  // ----- roles and permissions -----

  r.get("/permissions", async (req) => ok(req, s.roles.catalogue()));

  r.get("/roles", async (req) => ok(req, await s.roles.list(await req.tenant())));

  const RoleBody = z
    .object({
      name: z.string().trim().min(1).max(80),
      description: z.string().trim().max(500).nullable().optional(),
      permissions: z.array(z.string().max(64)).max(200),
    })
    .strict();

  r.post("/roles", { schema: { body: RoleBody } }, async (req, reply) => {
    const role = await s.roles.create(await req.tenant(), req.body);
    reply.code(201);
    return ok(req, role);
  });

  r.patch("/roles/:id", { schema: { params: IdParam, body: RoleBody.partial() } }, async (req) =>
    ok(req, await s.roles.update(await req.tenant(), req.params.id, req.body)),
  );

  r.delete("/roles/:id", { schema: { params: IdParam } }, async (req, reply) => {
    await s.roles.remove(await req.tenant(), req.params.id);
    reply.code(204);
  });
}
