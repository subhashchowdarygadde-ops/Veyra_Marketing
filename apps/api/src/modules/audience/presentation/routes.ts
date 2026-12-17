import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { contentDisposition, ok } from "../../../shared/http.js";
import { PageQuery } from "../../../shared/pagination.js";
import { LIFECYCLE_STAGES, type ContactService } from "../application/contact-service.js";
import type { CustomFieldService } from "../application/custom-field-service.js";
import type { ListService } from "../application/list-service.js";
import type { TagService } from "../application/tag-service.js";
import type { ViewService } from "../application/view-service.js";
import type { ImportService } from "../application/import-service.js";
import type { MergeService } from "../application/merge-service.js";
import type { ExportService } from "../application/export-service.js";

export interface AudienceServices {
  contacts: ContactService;
  tags: TagService;
  lists: ListService;
  customFields: CustomFieldService;
  views: ViewService;
  imports: ImportService;
  merges: MergeService;
  exports: ExportService;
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
    segment_id: z.uuid().optional(),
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

  // ----- imports -----
  const Channel = z.enum(["email", "sms", "whatsapp"]);
  const ImportOptions = z
    .object({
      mode: z.enum(["upsert", "create_only", "update_only"]).optional(),
      blank_values: z.enum(["ignore", "clear"]).optional(),
      tag_names: z.array(z.string().trim().min(1).max(80)).max(20).optional(),
      list_id: z.uuid().nullable().optional(),
      consent: z
        .object({
          channel: Channel,
          status: z.enum(["opted_in", "opted_out"]),
          basis: z.enum(["consent", "legitimate_interest", "contract", "legal_obligation"]).nullable(),
        })
        .strict()
        .nullable()
        .optional(),
    })
    .strict();

  r.get("/imports", { schema: { querystring: PageQuery } }, async (req) => {
    const page = await s.imports.list(await req.tenant(), req.query);
    return ok(req, page.items, { next_cursor: page.next_cursor });
  });

  r.post(
    "/imports",
    {
      schema: {
        body: z.object({ file_id: z.uuid(), delimiter: z.enum([",", ";", "\t", "|"]).optional() }).strict(),
      },
    },
    async (req, reply) => {
      reply.code(201);
      return ok(req, await s.imports.create(await req.tenant(), req.body));
    },
  );

  r.get("/imports/:id", { schema: { params: IdParam } }, async (req) =>
    ok(req, await s.imports.get(await req.tenant(), req.params.id)),
  );

  r.patch(
    "/imports/:id",
    {
      schema: {
        params: IdParam,
        body: z
          .object({
            mapping: z.record(z.string().regex(/^\d{1,3}$/), z.string().min(1).max(80)).optional(),
            options: ImportOptions.optional(),
          })
          .strict(),
      },
    },
    async (req) =>
      ok(
        req,
        await s.imports.configure(
          await req.tenant(),
          req.params.id,
          req.body as Parameters<ImportService["configure"]>[2],
        ),
      ),
  );

  r.post(
    "/imports/:id/start",
    {
      schema: {
        params: IdParam,
        body: z
          .object({
            attestation: z
              .object({
                wording: z.string().trim().min(10).max(2000),
                collected_via: z.string().trim().min(3).max(500),
                collected_on: z.iso.date().nullable().optional(),
              })
              .strict()
              .nullable()
              .optional(),
          })
          .strict(),
      },
    },
    async (req) => ok(req, await s.imports.start(await req.tenant(), req.params.id, req.body)),
  );

  r.post("/imports/:id/cancel", { schema: { params: IdParam } }, async (req) =>
    ok(req, await s.imports.cancel(await req.tenant(), req.params.id)),
  );

  r.get(
    "/imports/:id/errors",
    {
      schema: {
        params: IdParam,
        querystring: z.object({
          limit: z.coerce.number().int().min(1).max(100).default(25),
          after: z.coerce.number().int().min(0).optional(),
        }),
      },
    },
    async (req) => {
      const page = await s.imports.errors(await req.tenant(), req.params.id, req.query);
      return ok(req, page.items, { next_after: page.next_after });
    },
  );

  r.get("/imports/:id/error-report", { schema: { params: IdParam } }, async (req, reply) => {
    const report = await s.imports.errorReport(await req.tenant(), req.params.id);
    reply
      .header("content-type", "text/csv; charset=utf-8")
      .header("content-disposition", contentDisposition(report.filename))
      .header("cache-control", "private, no-store");
    return reply.send(report.body);
  });

  // ----- merge -----
  r.post(
    "/contacts/:id/merge",
    {
      schema: { params: IdParam, body: z.object({ contact_ids: z.array(z.uuid()).min(1).max(10) }).strict() },
    },
    async (req) => ok(req, await s.merges.merge(await req.tenant(), req.params.id, req.body)),
  );

  r.get("/contacts/:id/merges", { schema: { params: IdParam } }, async (req) =>
    ok(req, await s.merges.history(await req.tenant(), req.params.id)),
  );

  r.post("/merges/:id/undo", { schema: { params: IdParam } }, async (req) =>
    ok(req, await s.merges.undo(await req.tenant(), req.params.id)),
  );

  // ----- exports -----
  r.get("/exports", { schema: { querystring: PageQuery } }, async (req) => {
    const page = await s.exports.list(await req.tenant(), req.query);
    return ok(req, page.items, { next_cursor: page.next_cursor });
  });

  r.post(
    "/exports",
    {
      schema: {
        body: z
          .object({
            filters: ContactFilters.default({}),
            fields: z.array(z.string().min(1).max(80)).max(250).optional(),
          })
          .strict(),
      },
    },
    async (req, reply) => {
      reply.code(202);
      return ok(req, await s.exports.createContactsExport(await req.tenant(), req.body));
    },
  );

  r.post("/contacts/:id/data-export", { schema: { params: IdParam } }, async (req, reply) => {
    reply.code(202);
    return ok(req, await s.exports.createDataSubjectExport(await req.tenant(), req.params.id));
  });

  r.get("/exports/:id", { schema: { params: IdParam } }, async (req) =>
    ok(req, await s.exports.get(await req.tenant(), req.params.id)),
  );

  // A redirect to a short-lived presigned URL (S3) or, with local storage, the file itself; either
  // way a plain link in the browser downloads it.
  r.get("/exports/:id/download", { schema: { params: IdParam } }, async (req, reply) => {
    const d = await s.exports.download(await req.tenant(), req.params.id);
    if ("url" in d) return reply.header("cache-control", "no-store").redirect(d.url, 303);
    reply
      .header("content-type", d.mimeType)
      .header("content-length", String(d.size))
      .header("content-disposition", contentDisposition(d.filename))
      .header("cache-control", "private, no-store");
    return reply.send(d.stream);
  });
}
