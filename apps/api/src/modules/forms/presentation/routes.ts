import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import type { PreferenceService } from "../../consent/index.js";
import { AppError } from "../../../shared/errors.js";
import { clientInfo, contentDisposition, ok } from "../../../shared/http.js";
import { PageQuery } from "../../../shared/pagination.js";
import type { FormDefinition, FormSettings } from "../domain/definition.js";
import type { FormService } from "../application/form-service.js";
import type { PublicFormService } from "../application/public-form-service.js";

export interface FormsServices {
  forms: FormService;
  publicForms: PublicFormService;
  preferences: PreferenceService;
  webPublicUrl: string;
  /** Per IP and minute, for anonymous writes. */
  publicRateLimit: number;
}

const IdParam = z.object({ id: z.uuid() });
const KeyParam = z.object({ key: z.string().min(1).max(60) });
const Name = z.string().trim().min(1).max(120);
// Shapes and sizes only: validateForm (domain/definition.ts) checks how the parts fit together and
// reports errors by path.
const Text = (max: number) => z.string().max(max);
const Field = z
  .object({
    id: Text(40),
    type: z.enum([
      "email",
      "phone",
      "text",
      "textarea",
      "select",
      "radio",
      "checkboxes",
      "checkbox",
      "hidden",
      "consent",
    ]),
    label: Text(200),
    required: z.boolean().optional(),
    placeholder: Text(200).nullable().optional(),
    help: Text(500).nullable().optional(),
    maps_to: Text(80).nullable().optional(),
    options: z
      .array(z.object({ value: Text(200), label: Text(200) }).strict())
      .max(100)
      .optional(),
    default_value: Text(500).nullable().optional(),
    consent: z
      .object({
        channel: z.enum(["email", "sms", "whatsapp"]),
        topic_id: z.uuid().nullable().optional(),
        text: Text(1000),
      })
      .strict()
      .optional(),
    step: z.number().int().min(0).max(20).optional(),
    show_if: z
      .object({ field: Text(40), values: z.array(Text(200)).max(100) })
      .strict()
      .nullable()
      .optional(),
  })
  .strict();
const Definition = z
  .object({
    title: Text(200).nullable().optional(),
    description: Text(1000).nullable().optional(),
    submit_label: Text(80),
    fields: z.array(Field).max(30),
    step_titles: z.array(Text(200)).max(20).nullable().optional(),
  })
  .strict() as unknown as z.ZodType<FormDefinition>;
const Settings = z
  .object({
    success_message: Text(500),
    redirect_url: Text(2000).nullable(),
    list_ids: z.array(z.uuid()).max(20),
    tag_ids: z.array(z.uuid()).max(20),
    double_opt_in: z.enum(["off", "on", "countries"]),
    double_opt_in_countries: z.array(Text(2)).max(250),
    allowed_origins: z.array(Text(200)).max(20),
  })
  .partial()
  .strict() as unknown as z.ZodType<Partial<FormSettings>>;
const Token = z.string().min(10).max(600);
const Choice = z.enum(["opted_in", "opted_out"]);

/** Public routes: no session, API key or CSRF; the form's key or a signed token says what is reached. */
const anonymous = (max?: number) => ({
  public: true,
  anonymous: true,
  ...(max ? { rateLimit: { max, timeWindow: "1 minute" } } : {}),
});

function publicRequest(req: FastifyRequest) {
  return { requestId: req.id, ...clientInfo(req) };
}

export function formsRoutes(app: FastifyInstance, s: FormsServices) {
  const r = app.withTypeProvider<ZodTypeProvider>();

  // ----- admin -----
  r.get(
    "/forms",
    { schema: { querystring: z.object({ include_archived: z.stringbool().default(false) }) } },
    async (req) => ok(req, await s.forms.list(await req.tenant(), req.query)),
  );

  r.post(
    "/forms",
    {
      schema: {
        body: z
          .object({
            name: Name,
            brand_id: z.uuid(),
            definition: Definition.optional(),
            settings: Settings.optional(),
          })
          .strict(),
      },
    },
    async (req, reply) => {
      reply.code(201);
      return ok(req, await s.forms.create(await req.tenant(), req.body));
    },
  );

  r.get("/forms/:id", { schema: { params: IdParam } }, async (req) =>
    ok(req, await s.forms.get(await req.tenant(), req.params.id)),
  );

  r.patch(
    "/forms/:id",
    {
      schema: {
        params: IdParam,
        body: z
          .object({
            name: Name.optional(),
            definition: Definition.optional(),
            settings: Settings.optional(),
            version: z.number().int().positive().optional(),
          })
          .strict(),
      },
    },
    async (req) => ok(req, await s.forms.update(await req.tenant(), req.params.id, req.body)),
  );

  r.post("/forms/:id/publish", { schema: { params: IdParam } }, async (req) =>
    ok(req, await s.forms.publish(await req.tenant(), req.params.id)),
  );
  r.post("/forms/:id/unpublish", { schema: { params: IdParam } }, async (req) =>
    ok(req, await s.forms.setStatus(await req.tenant(), req.params.id, "draft")),
  );
  r.post("/forms/:id/archive", { schema: { params: IdParam } }, async (req) =>
    ok(req, await s.forms.setStatus(await req.tenant(), req.params.id, "archived")),
  );
  r.post("/forms/:id/restore", { schema: { params: IdParam } }, async (req) =>
    ok(req, await s.forms.setStatus(await req.tenant(), req.params.id, "restore")),
  );

  r.get(
    "/forms/:id/submissions",
    {
      schema: {
        params: IdParam,
        querystring: PageQuery.extend({ include_spam: z.stringbool().default(false) }),
      },
    },
    async (req) => {
      const page = await s.forms.submissions(await req.tenant(), req.params.id, req.query);
      return ok(req, page.items, { next_cursor: page.next_cursor });
    },
  );

  r.get("/forms/:id/submissions/export", { schema: { params: IdParam } }, async (req, reply) => {
    const file = await s.forms.exportSubmissions(await req.tenant(), req.params.id);
    reply
      .header("content-type", "text/csv; charset=utf-8")
      .header("content-disposition", contentDisposition(file.filename))
      .header("cache-control", "private, no-store");
    return reply.send(file.body);
  });

  // A signed link to the contact's preference centre, e.g. to send them by hand.
  r.post(
    "/contacts/:id/preference-link",
    { schema: { params: IdParam, body: z.object({ brand_id: z.uuid().nullable() }).strict() } },
    async (req, reply) => {
      reply.code(201);
      return ok(
        req,
        await s.preferences.linkForMember(
          await req.tenant(),
          req.params.id,
          req.body.brand_id,
          s.webPublicUrl,
        ),
      );
    },
  );

  // ----- public: hosted page and embed script -----

  /**
   * CORS for embedded forms: only the form's allowed origins (and the hosted page's own origin) get
   * an Access-Control-Allow-Origin. A request from any other site is refused on the server too, since
   * browsers send Origin on cross-site requests.
   */
  async function cors(req: FastifyRequest<{ Params: { key: string } }>, reply: FastifyReply) {
    const origin = req.headers.origin;
    const allowed = await s.publicForms.originAllowed(req.params.key, origin);
    reply.header("vary", "Origin").header("cross-origin-resource-policy", "cross-origin");
    if (!allowed) throw new AppError("forbidden", "This form cannot be used from this site");
    if (origin)
      reply
        .header("access-control-allow-origin", origin)
        .header("access-control-allow-methods", "GET, POST")
        .header("access-control-allow-headers", "content-type")
        .header("access-control-max-age", "600");
  }

  for (const url of ["/public/forms/:key", "/public/forms/:key/submit"])
    r.options(url, { schema: { params: KeyParam }, config: anonymous() }, async (req, reply) => {
      await cors(req, reply);
      return reply.code(204).send();
    });

  r.get("/public/forms/:key", { schema: { params: KeyParam }, config: anonymous() }, async (req, reply) => {
    await cors(req, reply);
    reply.header("cache-control", "no-store");
    return ok(req, await s.publicForms.definition(req.params.key));
  });

  r.post(
    "/public/forms/:key/submit",
    {
      schema: {
        params: KeyParam,
        body: z
          .object({
            values: z.record(z.string().max(40), z.unknown()),
            utm: z.record(z.string().max(40), z.string().max(200)).optional(),
            page_url: z.string().max(2000).optional(),
            landing_page_id: z.uuid().optional(),
            anonymous_id: z.string().max(64).optional(),
            _hp: z.string().max(500).optional(),
            elapsed_ms: z.number().int().min(0).optional(),
          })
          .strict(),
      },
      config: anonymous(s.publicRateLimit),
    },
    async (req, reply) => {
      await cors(req, reply);
      return ok(req, await s.publicForms.submit(req.params.key, req.body, publicRequest(req)));
    },
  );

  // The link in the double opt-in email opens a page with a button that posts here, so mail scanners
  // that open links do not confirm on the person's behalf.
  r.post(
    "/public/double-opt-in",
    { schema: { body: z.object({ token: Token }).strict() }, config: anonymous(s.publicRateLimit) },
    async (req) => ok(req, await s.publicForms.confirm(req.body.token, publicRequest(req))),
  );

  // Preference centre. Tokens go in the body, never the URL, to keep them out of logs.
  r.post(
    "/public/preferences/view",
    { schema: { body: z.object({ token: Token }).strict() }, config: anonymous(s.publicRateLimit * 4) },
    async (req, reply) => {
      reply.header("cache-control", "no-store");
      return ok(req, await s.preferences.view(req.body.token));
    },
  );

  r.post(
    "/public/preferences",
    {
      schema: {
        body: z
          .object({
            token: Token,
            channels: z.partialRecord(z.enum(["email", "sms", "whatsapp"]), Choice).optional(),
            topics: z.record(z.uuid(), Choice).optional(),
          })
          .strict(),
      },
      config: anonymous(s.publicRateLimit),
    },
    async (req) => {
      await s.preferences.update(
        req.body.token,
        { channels: req.body.channels, topics: req.body.topics },
        publicRequest(req),
      );
      return ok(req, await s.preferences.view(req.body.token));
    },
  );

  // Unsubscribe page (EML-03): the link in the footer opens a page that shows who sends the emails
  // and a button that posts here, so link scanners cannot unsubscribe people.
  r.post(
    "/public/unsubscribe/view",
    { schema: { body: z.object({ token: Token }).strict() }, config: anonymous(s.publicRateLimit * 4) },
    async (req, reply) => {
      reply.header("cache-control", "no-store");
      return ok(req, await s.preferences.unsubscribeView(req.body.token));
    },
  );
  r.post(
    "/public/unsubscribe",
    { schema: { body: z.object({ token: Token }).strict() }, config: anonymous(s.publicRateLimit) },
    async (req) => ok(req, await s.preferences.unsubscribe(req.body.token, "link", publicRequest(req))),
  );

  // RFC 8058 one-click unsubscribe: mail clients POST "List-Unsubscribe=One-Click" (form-encoded) to
  // the address in the List-Unsubscribe header, with the token in the URL. Any body is accepted.
  app.register(async (scope) => {
    scope.removeAllContentTypeParsers();
    scope.addContentTypeParser("*", { parseAs: "string", bodyLimit: 4 * 1024 }, (_req, body, done) =>
      done(null, body),
    );
    scope.withTypeProvider<ZodTypeProvider>().post(
      "/public/unsubscribe/one-click",
      {
        schema: { querystring: z.object({ token: Token }) },
        config: anonymous(s.publicRateLimit * 4),
      },
      async (req, reply) => {
        reply.header("cache-control", "no-store");
        return ok(req, await s.preferences.unsubscribe(req.query.token, "one_click", publicRequest(req)));
      },
    );
  });
}
