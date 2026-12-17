import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { ok } from "../../../shared/http.js";
import { PageQuery } from "../../../shared/pagination.js";
import { LIFECYCLE_STAGES, type ContactService } from "../application/contact-service.js";
import type { CustomFieldService } from "../application/custom-field-service.js";
import type { ListService } from "../application/list-service.js";
import type { TagService } from "../application/tag-service.js";
import type { ViewService } from "../application/view-service.js";

export interface AudienceServices {
  contacts: ContactService;
  tags: TagService;
  lists: ListService;
  customFields: CustomFieldService;
  views: ViewService;
}

const IdParam = z.object({ id: z.uuid() });
const Lifecycle = z.enum(LIFECYCLE_STAGES as [string, ...string[]]) as z.ZodType<
  (typeof LIFECYCLE_STAGES)[number]
>;
const optText = (max: number) => z.string().max(max).nullable().optional();

const ContactBody = z
  .object({
    email: optText(254),
    phone: optText(32),
    external_id: optText(200),
    first_name: optText(100),
    last_name: optText(100),
    company_name: optText(200),
    job_title: optText(200),
    country: optText(2),
    region: optText(120),
    city: optText(120),
    locale: optText(35),
    time_zone: optText(64),
    audience_type: z.enum(["b2b", "b2c"]).nullable().optional(),
    lifecycle_stage: Lifecycle.optional(),
    attributes: z.record(z.string().max(50), z.unknown()).optional(),
  })
  .strict();

/** Filters of the contacts list; also what a saved view stores. */
const ContactFilters = z
  .object({
    q: z.string().trim().max(200).optional(),
    tag_id: z.uuid().optional(),
    list_id: z.uuid().optional(),
    lifecycle_stage: Lifecycle.optional(),
    source: z.enum(["manual", "import", "api", "form", "integration"]).optional(),
    created_from: z.coerce.date().optional(),
    created_to: z.coerce.date().optional(),
  })
  .strict();

const ManyIds = z.array(z.uuid()).max(100).optional();
const FieldOption = z
  .object({ value: z.string().trim().min(1).max(100), label: z.string().trim().min(1).max(100) })
  .strict();
const Color = z
  .string()
  .regex(/^#[0-9a-fA-F]{6}$/)
  .nullable()
  .optional();

export function audienceRoutes(app: FastifyInstance, s: AudienceServices) {
  const r = app.withTypeProvider<ZodTypeProvider>();

  // ----- contacts -----
  r.get("/contacts", { schema: { querystring: PageQuery.extend(ContactFilters.shape) } }, async (req) => {
    const page = await s.contacts.list(await req.tenant(), req.query);
    return ok(req, page.items, {
      next_cursor: page.next_cursor,
      total: page.total,
      total_capped: page.total_capped,
    });
  });

  r.post("/contacts", { schema: { body: ContactBody } }, async (req, reply) => {
    reply.code(201);
    return ok(req, await s.contacts.create(await req.tenant(), req.body));
  });

  // Create or update by identifier (email, then phone, then external id).
  r.post("/contacts/upsert", { schema: { body: ContactBody } }, async (req, reply) => {
    const result = await s.contacts.upsert(await req.tenant(), req.body);
    reply.code(result.created ? 201 : 200);
    return ok(req, result.contact, { created: result.created });
  });

  r.post(
    "/contacts/bulk",
    {
      schema: {
        body: z
          .object({
            contact_ids: z.array(z.uuid()).min(1).max(1000),
            add_tag_ids: ManyIds,
            remove_tag_ids: ManyIds,
            add_list_ids: ManyIds,
            remove_list_ids: ManyIds,
          })
          .strict(),
      },
    },
    async (req) => ok(req, await s.contacts.bulk(await req.tenant(), req.body)),
  );

  r.get("/contacts/:id", { schema: { params: IdParam } }, async (req) =>
    ok(req, await s.contacts.get(await req.tenant(), req.params.id)),
  );

  r.patch(
    "/contacts/:id",
    {
      schema: {
        params: IdParam,
        body: ContactBody.extend({ version: z.number().int().positive().optional() }),
      },
    },
    async (req) => ok(req, await s.contacts.update(await req.tenant(), req.params.id, req.body)),
  );

  r.delete("/contacts/:id", { schema: { params: IdParam } }, async (req, reply) => {
    await s.contacts.erase(await req.tenant(), req.params.id);
    reply.code(204);
  });

  r.post(
    "/contacts/:id/tags",
    {
      schema: {
        params: IdParam,
        body: z
          .object({
            add: ManyIds,
            // Creates tags that do not exist yet (needs tags.write).
            add_names: z.array(z.string().trim().min(1).max(80)).max(50).optional(),
            remove: ManyIds,
          })
          .strict(),
      },
    },
    async (req) => ok(req, await s.contacts.changeTags(await req.tenant(), req.params.id, req.body)),
  );

  r.post(
    "/contacts/:id/lists",
    { schema: { params: IdParam, body: z.object({ add: ManyIds, remove: ManyIds }).strict() } },
    async (req) => ok(req, await s.contacts.changeLists(await req.tenant(), req.params.id, req.body)),
  );

  // ----- tags -----
  r.get("/tags", async (req) => ok(req, await s.tags.list(await req.tenant())));

  r.post(
    "/tags",
    { schema: { body: z.object({ name: z.string().trim().min(1).max(80), color: Color }).strict() } },
    async (req, reply) => {
      reply.code(201);
      return ok(req, await s.tags.create(await req.tenant(), req.body));
    },
  );

  r.patch(
    "/tags/:id",
    {
      schema: {
        params: IdParam,
        body: z.object({ name: z.string().trim().min(1).max(80).optional(), color: Color }).strict(),
      },
    },
    async (req) => ok(req, await s.tags.update(await req.tenant(), req.params.id, req.body)),
  );

  r.delete("/tags/:id", { schema: { params: IdParam } }, async (req, reply) => {
    await s.tags.remove(await req.tenant(), req.params.id);
    reply.code(204);
  });

  // ----- lists -----
  r.get(
    "/lists",
    {
      schema: {
        querystring: z.object({
          brand_id: z.uuid().optional(),
          include_archived: z.stringbool().default(false),
        }),
      },
    },
    async (req) => ok(req, await s.lists.list(await req.tenant(), req.query)),
  );

  r.post(
    "/lists",
    {
      schema: {
        body: z
          .object({
            name: z.string().trim().min(1).max(120),
            description: z.string().trim().max(1000).nullable().optional(),
            brand_id: z.uuid().nullable(),
          })
          .strict(),
      },
    },
    async (req, reply) => {
      reply.code(201);
      return ok(req, await s.lists.create(await req.tenant(), req.body));
    },
  );

  r.get("/lists/:id", { schema: { params: IdParam } }, async (req) =>
    ok(req, await s.lists.get(await req.tenant(), req.params.id)),
  );

  r.patch(
    "/lists/:id",
    {
      schema: {
        params: IdParam,
        body: z
          .object({
            name: z.string().trim().min(1).max(120).optional(),
            description: z.string().trim().max(1000).nullable().optional(),
          })
          .strict(),
      },
    },
    async (req) => ok(req, await s.lists.update(await req.tenant(), req.params.id, req.body)),
  );

  r.post("/lists/:id/archive", { schema: { params: IdParam } }, async (req) =>
    ok(req, await s.lists.setArchived(await req.tenant(), req.params.id, true)),
  );
  r.post("/lists/:id/restore", { schema: { params: IdParam } }, async (req) =>
    ok(req, await s.lists.setArchived(await req.tenant(), req.params.id, false)),
  );

  r.get("/lists/:id/members", { schema: { params: IdParam, querystring: PageQuery } }, async (req) => {
    const page = await s.lists.members(await req.tenant(), req.params.id, req.query);
    return ok(req, page.items, { next_cursor: page.next_cursor });
  });

  r.post(
    "/lists/:id/members",
    {
      schema: {
        params: IdParam,
        body: z
          .object({
            add: z.array(z.uuid()).max(1000).optional(),
            remove: z.array(z.uuid()).max(1000).optional(),
          })
          .strict(),
      },
    },
    async (req) => ok(req, await s.lists.changeMembers(await req.tenant(), req.params.id, req.body)),
  );

  // ----- custom fields -----
  r.get(
    "/custom-fields",
    { schema: { querystring: z.object({ include_archived: z.stringbool().default(false) }) } },
    async (req) => ok(req, await s.customFields.list(await req.tenant(), req.query)),
  );

  r.post(
    "/custom-fields",
    {
      schema: {
        body: z
          .object({
            key: z.string().regex(/^[a-z][a-z0-9_]{0,49}$/, "Use lowercase letters, digits and underscores"),
            label: z.string().trim().min(1).max(100),
            description: z.string().trim().max(500).nullable().optional(),
            data_type: z.enum([
              "text",
              "number",
              "date",
              "datetime",
              "boolean",
              "url",
              "single_select",
              "multi_select",
            ]),
            options: z.array(FieldOption).max(200).optional(),
            segmentable: z.boolean().optional(),
          })
          .strict(),
      },
    },
    async (req, reply) => {
      reply.code(201);
      return ok(req, await s.customFields.create(await req.tenant(), req.body));
    },
  );

  r.patch(
    "/custom-fields/:id",
    {
      schema: {
        params: IdParam,
        body: z
          .object({
            label: z.string().trim().min(1).max(100).optional(),
            description: z.string().trim().max(500).nullable().optional(),
            options: z.array(FieldOption).max(200).optional(),
            segmentable: z.boolean().optional(),
          })
          .strict(),
      },
    },
    async (req) => ok(req, await s.customFields.update(await req.tenant(), req.params.id, req.body)),
  );

  r.post("/custom-fields/:id/archive", { schema: { params: IdParam } }, async (req) =>
    ok(req, await s.customFields.setArchived(await req.tenant(), req.params.id, true)),
  );
  r.post("/custom-fields/:id/restore", { schema: { params: IdParam } }, async (req) =>
    ok(req, await s.customFields.setArchived(await req.tenant(), req.params.id, false)),
  );

  // ----- saved contact views -----
  r.get("/contact-views", async (req) => ok(req, await s.views.list(await req.tenant())));

  r.post(
    "/contact-views",
    {
      schema: {
        body: z
          .object({
            name: z.string().trim().min(1).max(80),
            filters: ContactFilters,
            shared: z.boolean().optional(),
          })
          .strict(),
      },
    },
    async (req, reply) => {
      reply.code(201);
      return ok(req, await s.views.create(await req.tenant(), req.body));
    },
  );

  r.patch(
    "/contact-views/:id",
    {
      schema: {
        params: IdParam,
        body: z
          .object({
            name: z.string().trim().min(1).max(80).optional(),
            filters: ContactFilters.optional(),
            shared: z.boolean().optional(),
          })
          .strict(),
      },
    },
    async (req) => ok(req, await s.views.update(await req.tenant(), req.params.id, req.body)),
  );

  r.delete("/contact-views/:id", { schema: { params: IdParam } }, async (req, reply) => {
    await s.views.remove(await req.tenant(), req.params.id);
    reply.code(204);
  });
}
