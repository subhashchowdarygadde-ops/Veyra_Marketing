import cookie from "@fastify/cookie";
import helmet from "@fastify/helmet";
import rateLimit from "@fastify/rate-limit";
import Fastify, { type FastifyError, type FastifyRequest } from "fastify";
import {
  hasZodFastifySchemaValidationErrors,
  serializerCompiler,
  validatorCompiler,
} from "fastify-type-provider-zod";
import { sql } from "kysely";
import { previousSecrets, type AppConfig } from "./config/env.js";
import type { Clock } from "./shared/clock.js";
import type { Principal, TenantContext } from "./shared/context.js";
import { SecretBox, deriveKey } from "./shared/crypto.js";
import type { Db } from "./shared/db.js";
import { AppError } from "./shared/errors.js";
import { CSRF_HEADER, SESSION_COOKIE, clientInfo } from "./shared/http.js";
import { newId } from "./shared/ids.js";
import {
  IdentityService,
  identityRoutes,
  noBreachCheck,
  type BreachedPasswordCheck,
} from "./modules/identity/index.js";
import {
  AccessService,
  BrandService,
  InvitationService,
  MemberService,
  OrganizationService,
  ClosureService,
  PERMISSIONS,
  RoleService,
  organizationRoutes,
} from "./modules/organization/index.js";
import {
  ApiKeyService,
  AuditService,
  EntitlementService,
  FileService,
  LocalStorage,
  S3Storage,
  isApiKeyToken,
  platformRoutes,
  type ObjectStorage,
} from "./modules/platform/index.js";
import {
  ConsentService,
  PreferenceService,
  SuppressionService,
  TopicService,
  consentRoutes,
} from "./modules/consent/index.js";
import {
  ContactService,
  CustomFieldService,
  ExportService,
  ImportService,
  ListService,
  MergeService,
  TagService,
  ViewService,
  audienceRoutes,
} from "./modules/audience/index.js";
import { SegmentService, segmentationRoutes } from "./modules/segmentation/index.js";
import { SiteService, TrackingService, siteRoutes, trackingRoutes } from "./modules/tracking/index.js";
import { FormService, PublicFormService, formsRoutes } from "./modules/forms/index.js";
import {
  EmailRendering,
  AssetService,
  AssistService,
  ClaudeWriter,
  assistRoutes,
  type WritingModel,
  PageDomainService,
  PageService,
  assetRoutes,
  TemplateService,
  contentRoutes,
  publicPageRoutes,
} from "./modules/content/index.js";
import {
  CampaignService,
  campaignRoutes,
  createLinkChecker,
  type LinkChecker,
} from "./modules/campaigns/index.js";
import { createCampaignPorts } from "./campaign-ports.js";
import {
  DeliveryService,
  DomainService,
  MessagingService,
  PolicyService,
  SnsVerifier,
  SenderService,
  createEmailProvider,
  EngagementService,
  RollupService,
  messagingRoutes,
  TextService,
  textRoutes,
  nodeDns,
  sendingSettingsFrom,
  type DnsLookup,
  type EmailProvider,
} from "./modules/messaging/index.js";
import {
  WebhookService,
  createWebhookSender,
  integrationRoutes,
  type WebhookSender,
} from "./modules/integrations/index.js";
import { HomeService, homeRoutes } from "./modules/home/index.js";
import { JourneyEngine, JourneyService, journeyRoutes } from "./modules/journeys/index.js";
import { PostService, PublishService, socialRoutes, type SocialPublisher } from "./modules/social/index.js";
import type { TextProvider } from "./modules/messaging/index.js";
import { channelRoutes } from "./channels.js";
import { noErrorReporter, type ErrorReporter } from "./shared/error-reporting.js";
import { AnalyticsService, ConversionService, analyticsRoutes } from "./modules/analytics/index.js";
import { createJourneyPorts } from "./journey-ports.js";

export interface AppDeps {
  config: AppConfig;
  db: Db;
  clock: Clock;
  breachCheck?: BreachedPasswordCheck;
  storage?: ObjectStorage;
  /** Tests replace DNS lookups, the email provider and SNS's certificates. */
  dns?: DnsLookup;
  emailProvider?: EmailProvider;
  snsVerifier?: SnsVerifier;
  /** Tests replace the outbound webhook client. */
  webhookSender?: WebhookSender;
  linkChecker?: LinkChecker;
  /** Tests replace the writing assist's language model. */
  writingModel?: WritingModel | null;
  /** Social provider adapters, one per network (none ship yet: every network is "not configured"). */
  socialPublishers?: SocialPublisher[];
  /** SMS and WhatsApp provider adapters (none ship yet: both are "not configured"). */
  textProviders?: TextProvider[];
  /** Error monitoring (Sentry when SENTRY_DSN is set); tests pass a fake. */
  errorReporter?: ErrorReporter;
}

declare module "fastify" {
  interface FastifyContextConfig {
    /** The route works without a session or API key. */
    public?: boolean;
    /**
     * Credentials are ignored, not just optional: public forms and the preference centre are used
     * from other sites and by signed-out people, so a session cookie must neither help nor trip CSRF.
     */
    anonymous?: boolean;
  }
}

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * Composition root: the only place that knows every module. Modules receive their collaborators here
 * (ports such as PlanLimits are satisfied by another module's service), so no module imports another
 * module's internals and each can later be extracted without rewiring the others.
 */
export async function buildApp({
  config,
  db,
  clock,
  breachCheck = noBreachCheck,
  storage,
  dns,
  emailProvider,
  snsVerifier,
  webhookSender,
  linkChecker,
  writingModel,
  socialPublishers = [],
  textProviders = [],
  errorReporter = noErrorReporter,
}: AppDeps) {
  // After a key rotation (R-05): earlier secrets verify old links and open secrets not yet resealed.
  const previousSessionSecrets = previousSecrets(config.SESSION_SECRET_PREVIOUS);
  const previousMfaKeys = previousSecrets(config.MFA_ENCRYPTION_KEY_PREVIOUS);
  const app = Fastify({
    logger:
      config.LOG_LEVEL === "silent"
        ? false
        : {
            level: config.LOG_LEVEL,
            redact: ["req.headers.authorization", "req.headers.cookie", 'res.headers["set-cookie"]'],
          },
    trustProxy: config.TRUST_PROXY,
    genReqId: () => newId(),
    bodyLimit: 1024 * 1024,
  });
  // Route table, kept for tests that check every route (authentication and tenant isolation).
  const routes: { method: string; url: string }[] = [];
  app.addHook("onRoute", (r) => {
    for (const method of [r.method].flat()) if (method !== "HEAD") routes.push({ method, url: r.url });
  });
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  // ----- services (wiring) -----
  const secure = config.API_PUBLIC_URL.startsWith("https://");
  const identity = new IdentityService(
    db,
    clock,
    {
      sessionSecret: config.SESSION_SECRET,
      sessionTtlHours: config.SESSION_TTL_HOURS,
      sessionIdleMinutes: config.SESSION_IDLE_MINUTES,
      lockoutThreshold: config.LOGIN_LOCKOUT_THRESHOLD,
      lockoutMinutes: config.LOGIN_LOCKOUT_MINUTES,
      emailTokenTtlHours: config.EMAIL_TOKEN_TTL_HOURS,
      passwordResetTtlMinutes: config.PASSWORD_RESET_TTL_MINUTES,
      webPublicUrl: config.WEB_PUBLIC_URL,
    },
    new SecretBox(config.MFA_ENCRYPTION_KEY, previousMfaKeys),
    breachCheck,
  );
  const entitlements = new EntitlementService(db, clock);
  const access = new AccessService(db);
  const brands = new BrandService(db, entitlements);
  const organizations = new OrganizationService(db, entitlements, {
    dataRegion: config.AWS_REGION,
    defaultPlan: config.DEFAULT_PLAN,
  });
  const members = new MemberService(db, brands);
  const invitations = new InvitationService(db, clock, brands, entitlements, {
    ttlHours: config.INVITATION_TTL_HOURS,
    webPublicUrl: config.WEB_PUBLIC_URL,
  });
  const roles = new RoleService(db);
  const closures = new ClosureService(db, clock);
  const available = new Set(PERMISSIONS.filter((p) => p.available).map((p) => p.code));
  const apiKeys = new ApiKeyService(db, clock, entitlements, { isAvailable: (c) => available.has(c) });
  const objectStorage =
    storage ??
    (config.STORAGE_DRIVER === "s3"
      ? new S3Storage(config.S3_BUCKET!, config.AWS_REGION, config.S3_ENDPOINT)
      : new LocalStorage(config.STORAGE_LOCAL_DIR));
  const files = new FileService(db, clock, objectStorage, entitlements, {
    maxUploadBytes: config.MAX_UPLOAD_BYTES,
    maxImportUploadBytes: config.MAX_IMPORT_UPLOAD_BYTES,
    apiPublicUrl: config.API_PUBLIC_URL,
    imageSigningKey: deriveKey(config.SESSION_SECRET, "public-images"),
    previousImageSigningKeys: previousSessionSecrets.map((s) => deriveKey(s, "public-images")),
  });
  const auditLog = new AuditService(db);
  const consent = new ConsentService(db, clock);
  const topics = new TopicService(db);
  const suppressions = new SuppressionService(db, clock);
  entitlements.registerGauge("marketable_contacts", (tx, orgId) => consent.countMarketable(tx, orgId));
  const contacts = new ContactService(db, consent);
  const tracking = new TrackingService(db, clock, contacts);
  const tags = new TagService(db);
  const lists = new ListService(db, contacts);
  const customFields = new CustomFieldService(db);
  const views = new ViewService(db);
  const imports = new ImportService(db, clock, contacts, consent, files);
  const merges = new MergeService(db, clock, consent, tracking);
  const exportsService = new ExportService(db, clock, contacts, consent, files, tracking);
  const segments = new SegmentService(db, clock);
  const preferences = new PreferenceService(
    db,
    clock,
    consent,
    config.SESSION_SECRET,
    config.WEB_PUBLIC_URL,
    previousSessionSecrets,
  );
  const forms = new FormService(db, clock);
  const sites = new SiteService(db, clock);
  const publicForms = new PublicFormService(db, clock, contacts, consent, preferences, {
    webPublicUrl: config.WEB_PUBLIC_URL,
    linkVisitor: (tx, orgId, anonymousId, contactId) => sites.linkVisitor(tx, orgId, anonymousId, contactId),
    pagesOrigin: new URL(config.PAGES_PUBLIC_URL || config.WEB_PUBLIC_URL).origin,
    // pageDomains is created below with the other content services; called only at request time.
    isPageDomain: (orgId, host) => pageDomains.isVerifiedHost(orgId, host),
  });
  const rendering = new EmailRendering((id) => files.publicImageUrl(id));
  const templates = new TemplateService(db, rendering, (ctx, id) => contacts.get(ctx, id));
  const pagesBase = (config.PAGES_PUBLIC_URL || `${config.WEB_PUBLIC_URL}/p`).replace(/\/+$/, "");
  const pagesScheme = new URL(pagesBase).protocol;
  const pages = new PageService(db, rendering, {
    pageUrl: (org, slug) => `${pagesBase}/${org}/${slug}`,
    domainUrl: (host, slug) => `${pagesScheme}//${host}/${slug}`,
    visitorKey: deriveKey(config.SESSION_SECRET, "page-visitors"),
  });

  const pageDns = dns ?? nodeDns();
  const pageDomains = new PageDomainService(db, clock, (name) => pageDns.txt(name), {
    cnameTarget: new URL(pagesBase).hostname,
    reservedHosts: [new URL(config.WEB_PUBLIC_URL).hostname, new URL(pagesBase).hostname],
    testDomains: config.DNS_TEST_DOMAINS,
  });

  const sending = sendingSettingsFrom(config);
  const provider = emailProvider ?? createEmailProvider(sending);
  const domains = new DomainService(
    db,
    clock,
    new SecretBox(
      deriveKey(config.MFA_ENCRYPTION_KEY, "dkim-keys"),
      previousMfaKeys.map((k) => deriveKey(k, "dkim-keys")),
    ),
    dns ?? nodeDns(),
    provider,
    { region: config.AWS_REGION, testDomains: config.DNS_TEST_DOMAINS },
  );
  const senders = new SenderService(db);
  const policies = new PolicyService(db, clock);
  const delivery = new DeliveryService(
    db,
    clock,
    policies,
    (tx, ctx, address, reason, sourceRef) => suppressions.suppressInTx(tx, ctx, address, reason, sourceRef),
    snsVerifier ?? new SnsVerifier(),
    { mode: sending.mode, sesEventsTopicArn: sending.sesEventsTopicArn },
  );
  const trackingUrl = config.TRACKING_PUBLIC_URL || config.API_PUBLIC_URL;
  const engagement = new EngagementService(
    db,
    clock,
    config.SESSION_SECRET,
    trackingUrl,
    previousSessionSecrets,
  );
  const messaging = new MessagingService(
    db,
    clock,
    provider,
    sending,
    senders,
    {
      renderTest: async (ctx, templateId) => {
        const t = await templates.get(ctx, templateId);
        const p = await templates.preview(ctx, { template_id: templateId });
        return { brand_id: t.brand_id, name: t.name, ...p };
      },
      memberEmails: async (ctx) =>
        (await members.list(ctx)).filter((m) => m.status === "active").map((m) => m.email),
      isSuppressed: (tx, orgId, address) => suppressions.isSuppressedInTx(tx, orgId, "email", address),
    },
    policies,
    engagement,
  );

  const campaignPorts = createCampaignPorts({
    templates,
    rendering,
    consent,
    preferences,
    policies,
    senders,
    messaging,
    rollups: new RollupService(db, clock),
    urls: { web: config.WEB_PUBLIC_URL, api: config.API_PUBLIC_URL, tracking: trackingUrl },
  });
  const campaigns = new CampaignService(
    db,
    clock,
    campaignPorts,
    linkChecker ?? createLinkChecker({ allowPrivate: config.WEBHOOKS_ALLOW_PRIVATE }),
  );
  const texts = new TextService(db, clock);
  const assist = new AssistService(
    db,
    writingModel !== undefined
      ? writingModel
      : config.AI_PROVIDER === "anthropic"
        ? new ClaudeWriter({ apiKey: config.ANTHROPIC_API_KEY!, model: config.AI_MODEL })
        : null,
  );
  const assets = new AssetService(db, {
    head: async (orgId, fileId) => {
      // The first 64 KB: enough for the headers that give an image's size.
      const stream = await (await files.openInternal(orgId, fileId)).stream();
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of stream as AsyncIterable<Buffer>) {
        chunks.push(chunk);
        size += chunk.length;
        if (size >= 65_536) break;
      }
      if ("destroy" in stream && typeof stream.destroy === "function") stream.destroy();
      return Buffer.concat(chunks).subarray(0, 65_536);
    },
    removeFile: (ctx, fileId) => files.remove(ctx, fileId),
    usages: [(tx, fileId) => campaigns.usingFile(tx, fileId)],
  });
  const webhooks = new WebhookService(
    db,
    clock,
    new SecretBox(
      deriveKey(config.SESSION_SECRET, "webhook-secrets"),
      previousSessionSecrets.map((s) => deriveKey(s, "webhook-secrets")),
    ),
    webhookSender ?? createWebhookSender({ allowPrivate: config.WEBHOOKS_ALLOW_PRIVATE }),
    { allowHttp: config.WEBHOOKS_ALLOW_PRIVATE },
  );
  const journeyPorts = createJourneyPorts({
    rendering,
    consent,
    preferences,
    policies,
    senders,
    messaging,
    contacts,
    members,
    templates,
    urls: { web: config.WEB_PUBLIC_URL, api: config.API_PUBLIC_URL, tracking: trackingUrl },
  });
  const journeys = new JourneyService(db, clock, journeyPorts);
  const socialPosts = new PostService(db, clock);
  const socialPublishing = new PublishService(db, clock, socialPublishers, (id) => files.publicImageUrl(id));
  const analytics = new AnalyticsService(db, clock, {
    marketable: (tx, orgId) => consent.countMarketable(tx, orgId),
  });
  // The worker runs journeys; tests drive the same engine directly.
  const journeyEngine = new JourneyEngine(db, clock, journeyPorts);
  const home = new HomeService(db, clock, {
    sending: (tx, orgId) => policies.statusInTx(tx, orgId),
    marketable: (tx, orgId) => consent.countMarketable(tx, orgId),
  });

  // ----- HTTP plumbing -----
  await app.register(helmet, {
    // JSON API: no HTML is served, so the strictest policy applies.
    contentSecurityPolicy: { directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] } },
    crossOriginResourcePolicy: { policy: "same-site" },
  });
  await app.register(cookie, { secret: config.SESSION_SECRET });
  await app.register(rateLimit, {
    max: config.RATE_LIMIT_PER_MINUTE,
    timeWindow: "1 minute",
    errorResponseBuilder: (_req, ctx) =>
      new AppError("rate_limited", `Too many requests. Try again in ${ctx.after}.`),
  });
  app.decorate("authRateLimit", config.AUTH_RATE_LIMIT_PER_MINUTE);
  app.decorateRequest("principal", null);
  app.decorateRequest("tenant", undefined as unknown as () => Promise<TenantContext>);

  // Authentication: API key (Authorization: Bearer) or session cookie, then CSRF for cookie sessions.
  app.addHook("onRequest", async (req) => {
    if (req.routeOptions.config?.anonymous) {
      req.tenant = () => Promise.reject(new AppError("unauthenticated", "Sign in to continue"));
      return;
    }
    let apiKeyContext: TenantContext | null = null;
    const auth = req.headers.authorization;
    if (auth) {
      const [scheme, token] = auth.split(" ");
      if (scheme?.toLowerCase() !== "bearer" || !token || !isApiKeyToken(token))
        throw new AppError("unauthenticated", "Use Authorization: Bearer <API key>");
      apiKeyContext = await apiKeys.authenticate(token, { requestId: req.id, ...clientInfo(req) });
      if (!apiKeyContext) throw new AppError("unauthenticated", "The API key is invalid, expired or revoked");
      req.principal = {
        principalType: "api_key",
        apiKeyId: apiKeyContext.actor.id!,
        orgId: apiKeyContext.orgId,
      };
    } else {
      const raw = req.cookies[SESSION_COOKIE];
      if (raw) {
        const unsigned = req.unsignCookie(raw);
        if (unsigned.valid && unsigned.value) {
          req.principal = await identity.authenticate(unsigned.value);
          if (req.principal && !SAFE_METHODS.has(req.method)) {
            const header = req.headers[CSRF_HEADER];
            if (!identity.checkCsrf(unsigned.value, typeof header === "string" ? header : undefined))
              throw new AppError("csrf_failed", "Refresh the page and try again");
          }
        }
      }
    }
    // Secure by default: only routes marked { config: { public: true } } work without credentials.
    if (!req.principal && !req.routeOptions.config?.public)
      throw new AppError("unauthenticated", "Sign in to continue");
    let memo: Promise<TenantContext> | null = null;
    req.tenant = () => (memo ??= apiKeyContext ? Promise.resolve(apiKeyContext) : memberContext(req));
  });

  async function memberContext(req: FastifyRequest): Promise<TenantContext> {
    const p: Principal | null = req.principal;
    if (!p) throw new AppError("unauthenticated", "Sign in to continue");
    if (p.principalType !== "user") throw new AppError("forbidden", "This endpoint is for signed-in users");
    if (p.mfaPending) throw new AppError("mfa_required", "Enter the code from your authenticator app");
    if (!p.orgId) throw new AppError("forbidden", "Choose or create an organization first");
    return access.contextForMember(p.userId, p.orgId, { requestId: req.id, ...clientInfo(req) });
  }

  app.setErrorHandler((err: FastifyError | AppError, req, reply) => {
    let e: AppError;
    if (err instanceof AppError) e = err;
    else if (hasZodFastifySchemaValidationErrors(err))
      e = new AppError(
        "validation_failed",
        "Check the highlighted fields",
        err.validation.map((v) => ({
          field: v.instancePath.replace(/^\//, "").replace(/\//g, ".") || (err.validationContext ?? "body"),
          code: "invalid",
          message: v.message ?? "Invalid value",
        })),
      );
    else if (err.statusCode === 429) e = new AppError("rate_limited", err.message);
    else if (err.statusCode === 413) e = new AppError("validation_failed", "The request body is too large");
    else if (err.statusCode === 415) e = new AppError("validation_failed", "Unsupported content type");
    else if (err.statusCode && err.statusCode >= 400 && err.statusCode < 500)
      e = new AppError("validation_failed", err.message);
    else {
      req.log.error({ err }, "unhandled error");
      errorReporter.capture(err, {
        requestId: String(req.id),
        method: req.method,
        route: req.routeOptions.url ?? "unknown",
      });
      e = new AppError("internal_error", "Something went wrong. Try again.");
    }
    reply
      .status(e.status)
      .send({ error: { code: e.code, message: e.message, details: e.details, request_id: req.id } });
  });

  app.setNotFoundHandler((req, reply) => {
    reply
      .status(404)
      .send({ error: { code: "not_found", message: "Route not found", details: [], request_id: req.id } });
  });

  // ----- health -----
  app.get("/health/live", { config: { public: true, rateLimit: false } }, async () => ({ status: "ok" }));
  app.get("/health/ready", { config: { public: true, rateLimit: false } }, async (_req, reply) => {
    try {
      await sql`SELECT 1`.execute(db);
      return { status: "ok", cell: config.CELL_ID };
    } catch {
      reply.status(503);
      return { status: "unavailable" };
    }
  });

  // ----- API v1 -----
  const cookieOptions = { secure, ttlHours: config.SESSION_TTL_HOURS };
  await app.register(
    async (v1) => {
      identityRoutes(v1, identity, cookieOptions);
      organizationRoutes(v1, {
        access,
        organizations,
        brands,
        members,
        invitations,
        roles,
        closures,
        verifyPassword: (userId, password) => identity.confirmPassword(userId, password),
        setActiveOrganization: (sessionId, orgId) => identity.setActiveOrganization(sessionId, orgId),
      });
      platformRoutes(v1, { apiKeys, entitlements, files, audit: auditLog });
      audienceRoutes(v1, {
        contacts,
        tags,
        lists,
        customFields,
        views,
        imports,
        merges,
        exports: exportsService,
      });
      consentRoutes(v1, { consent, topics, suppressions });
      segmentationRoutes(v1, { segments });
      trackingRoutes(v1, { tracking });
      siteRoutes(v1, sites, config.PUBLIC_RATE_LIMIT_PER_MINUTE * 10);
      formsRoutes(v1, {
        forms,
        publicForms,
        preferences,
        webPublicUrl: config.WEB_PUBLIC_URL,
        publicRateLimit: config.PUBLIC_RATE_LIMIT_PER_MINUTE,
      });
      contentRoutes(v1, { templates, pages, pageDomains });
      assetRoutes(v1, assets);
      publicPageRoutes(v1, pages, config.PUBLIC_RATE_LIMIT_PER_MINUTE * 10);
      messagingRoutes(v1, { domains, senders, messaging, policies, delivery, engagement });
      campaignRoutes(v1, { campaigns });
      journeyRoutes(v1, { journeys });
      socialRoutes(v1, { posts: socialPosts, publishing: socialPublishing });
      channelRoutes(v1, { messaging, domains, social: socialPublishing, textProviders });
      analyticsRoutes(v1, { analytics, conversions: new ConversionService(db, clock) });
      textRoutes(v1, texts);
      assistRoutes(v1, assist);
      integrationRoutes(v1, { webhooks });
      homeRoutes(v1, { home });
    },
    { prefix: "/api/v1" },
  );

  return {
    app,
    routes,
    services: {
      identity,
      access,
      organizations,
      brands,
      members,
      invitations,
      roles,
      apiKeys,
      entitlements,
      files,
      audit: auditLog,
      consent,
      topics,
      suppressions,
      contacts,
      tags,
      lists,
      customFields,
      views,
      imports,
      segments,
      tracking,
      sites,
      forms,
      publicForms,
      preferences,
      merges,
      exports: exportsService,
      templates,
      pages,
      pageDomains,
      assets,
      socialPublishing,
      closures,
      domains,
      senders,
      messaging,
      policies,
      delivery,
      campaigns,
      campaignPorts,
      webhooks,
      home,
      journeys,
      journeyPorts,
      journeyEngine,
    },
  };
}
