import type { Clock } from "./shared/clock.js";
import { SecretBox, deriveKey } from "./shared/crypto.js";
import {
  WEBHOOK_DELIVER_TASK,
  WEBHOOK_FANOUT_TASK,
  WEBHOOKS_MAINTENANCE_TASK,
  WebhookService,
  createWebhookSender,
  type WebhookSender,
} from "./modules/integrations/index.js";
import type { Db } from "./shared/db.js";
import { ConsentService } from "./modules/consent/index.js";
import {
  ContactService,
  EXPORT_TASK,
  ExportService,
  IMPORT_TASK,
  ImportService,
  MergeService,
} from "./modules/audience/index.js";
import {
  EntitlementService,
  FileService,
  LocalStorage,
  S3Storage,
  type ObjectStorage,
} from "./modules/platform/index.js";
import {
  SEGMENT_REFRESH_TASK,
  SEGMENTS_SCHEDULE_TASK,
  SegmentService,
} from "./modules/segmentation/index.js";
import {
  TIMELINE_PROJECT_TASK,
  TRACKING_MAINTENANCE_TASK,
  TrackingService,
} from "./modules/tracking/index.js";

import {
  DeliveryService,
  EngagementService,
  RollupService,
  SOURCE_ROLLUP_TASK,
  DomainService,
  MESSAGE_SEND_TASK,
  PolicyService,
  SEND_TIERS_REVIEW_TASK,
  SnsVerifier,
  WEBHOOK_PROCESS_TASK,
  MESSAGING_MAINTENANCE_TASK,
  MessagingService,
  SenderService,
  createEmailProvider,
  nodeDns,
  type DnsLookup,
  type EmailProvider,
  type SendingSettings,
} from "./modules/messaging/index.js";
import { PreferenceService, SuppressionService } from "./modules/consent/index.js";
import { EmailRendering } from "./modules/content/index.js";
import { CAMPAIGN_DISPATCH_TASK, DispatchService } from "./modules/campaigns/index.js";
import { PublishService, SOCIAL_PUBLISH_TASK, type SocialPublisher } from "./modules/social/index.js";

const ORGANIZATION_CLOSURES_TASK = "organization:closures";
import { createCampaignPorts } from "./campaign-ports.js";
import {
  JOURNEY_DATES_TASK,
  JOURNEY_ROUTE_TASK,
  JOURNEY_STEP_TASK,
  JourneyEngine,
} from "./modules/journeys/index.js";
import { createJourneyPorts } from "./journey-ports.js";
import { BrandService, ClosureService, MemberService } from "./modules/organization/index.js";

export { createDb } from "./shared/db.js";
export { createErrorReporter, noErrorReporter, type ErrorReporter } from "./shared/error-reporting.js";
export { sendingSettingsFrom } from "./modules/messaging/index.js";
export { systemClock } from "./shared/clock.js";
export {
  IMPORT_TASK,
  EXPORT_TASK,
  SEGMENT_REFRESH_TASK,
  SEGMENTS_SCHEDULE_TASK,
  TIMELINE_PROJECT_TASK,
  TRACKING_MAINTENANCE_TASK,
  MESSAGE_SEND_TASK,
  MESSAGING_MAINTENANCE_TASK,
  SEND_TIERS_REVIEW_TASK,
  WEBHOOK_PROCESS_TASK,
  CAMPAIGN_DISPATCH_TASK,
  SOURCE_ROLLUP_TASK,
  WEBHOOK_FANOUT_TASK,
  WEBHOOK_DELIVER_TASK,
  WEBHOOKS_MAINTENANCE_TASK,
  JOURNEY_DATES_TASK,
  JOURNEY_ROUTE_TASK,
  JOURNEY_STEP_TASK,
  SOCIAL_PUBLISH_TASK,
  ORGANIZATION_CLOSURES_TASK,
};
export type { SocialPublisher };

/** Hourly: DNS re-checks of sending domains. */
export const SENDING_DOMAINS_CHECK_TASK = "messaging:check_domains";

/** Hourly clean-up of audience data that expires: export files and merge snapshots. */
export const AUDIENCE_CLEANUP_TASK = "audience:cleanup";

export interface JobDeps {
  db: Db;
  clock: Clock;
  storage: ObjectStorage;
  sending: SendingSettings & { allowlist: string[] };
  /** DNS_TEST_DOMAINS (development and tests): .test domains stay verified without lookups. */
  dnsTestDomains?: boolean;
  /** Tests replace DNS lookups and the email provider. */
  dns?: DnsLookup;
  emailProvider?: EmailProvider;
  /**
   * Campaign emails: links to the unsubscribe page and preference centre, signed images, and the
   * tracking address (tracked links and the open pixel; empty: the API's address).
   */
  urls: { web: string; api: string; tracking?: string };
  /** SESSION_SECRET: signs unsubscribe and preference links, and public image links; seals webhook secrets. */
  secret: string;
  /** Earlier SESSION_SECRET values after a rotation: open webhook secrets sealed before it (R-05). */
  previousSecrets?: string[];
  /** Development and tests: webhooks may go to http:// and private addresses. */
  webhooksAllowPrivate?: boolean;
  /** Tests replace the outbound webhook client. */
  webhookSender?: WebhookSender;
  /** Social provider adapters (none ship yet), the same as the API's. */
  socialPublishers?: SocialPublisher[];
}

export interface StorageSettings {
  driver: "local" | "s3";
  localDir: string;
  bucket?: string;
  region?: string;
  endpoint?: string;
}

export function createStorage(s: StorageSettings): ObjectStorage {
  if (s.driver === "s3") {
    if (!s.bucket || !s.region)
      throw new Error("S3_BUCKET and AWS_REGION are required when STORAGE_DRIVER=s3");
    return new S3Storage(s.bucket, s.region, s.endpoint);
  }
  return new LocalStorage(s.localDir);
}

/**
 * Background work of the API's modules, for apps/worker (which owns the job runner and schedules).
 * Handlers are built from the same services the HTTP API uses, so a job follows the same rules
 * (tenant isolation, consent, audit) as a request. Payloads are validated here.
 */
export function createJobHandlers({
  db,
  clock,
  storage,
  sending,
  dnsTestDomains = false,
  dns,
  emailProvider,
  urls,
  secret,
  previousSecrets = [],
  webhooksAllowPrivate = false,
  webhookSender,
  socialPublishers = [],
}: JobDeps) {
  const entitlements = new EntitlementService(db, clock);
  // Jobs only store and read files; upload limits and public URLs do not apply.
  const files = new FileService(db, clock, storage, entitlements, {
    maxUploadBytes: 0,
    maxImportUploadBytes: 0,
    apiPublicUrl: urls.api,
    imageSigningKey: deriveKey(secret, "public-images"),
  });
  const consent = new ConsentService(db, clock);
  const contacts = new ContactService(db, consent);
  const tracking = new TrackingService(db, clock, contacts);
  const imports = new ImportService(db, clock, contacts, consent, files);
  const exports = new ExportService(db, clock, contacts, consent, files, tracking);
  const merges = new MergeService(db, clock, consent, tracking);
  const segments = new SegmentService(db, clock);
  const provider = emailProvider ?? createEmailProvider(sending);
  const suppressions = new SuppressionService(db, clock);
  const domains = new DomainService(db, clock, null, dns ?? nodeDns(), provider, {
    region: sending.region,
    testDomains: dnsTestDomains,
  });
  const policies = new PolicyService(db, clock);
  // Processes stored webhooks only: receiving and verifying them is the API's job.
  const delivery = new DeliveryService(
    db,
    clock,
    policies,
    (tx, ctx, address, reason, ref) => suppressions.suppressInTx(tx, ctx, address, reason, ref),
    new SnsVerifier(() => Promise.reject(new Error("The worker does not verify webhooks"))),
    { mode: sending.mode },
  );
  const messaging = new MessagingService(
    db,
    clock,
    provider,
    sending,
    new SenderService(db),
    {
      renderTest: () => Promise.reject(new Error("Test sends are queued by the API")),
      memberEmails: () => Promise.reject(new Error("Test sends are queued by the API")),
      isSuppressed: (tx, orgId, address) => suppressions.isSuppressedInTx(tx, orgId, "email", address),
    },
    policies,
    new EngagementService(db, clock, secret, urls.tracking || urls.api),
  );

  const dispatcher = new DispatchService(
    db,
    clock,
    createCampaignPorts({
      templates: null,
      rendering: new EmailRendering((id) => files.publicImageUrl(id)),
      consent,
      preferences: new PreferenceService(db, clock, consent, secret, urls.web),
      policies,
      senders: new SenderService(db),
      messaging,
      rollups: new RollupService(db, clock),
      urls: { ...urls, tracking: urls.tracking || urls.api },
    }),
  );

  const journeys = new JourneyEngine(
    db,
    clock,
    createJourneyPorts({
      rendering: new EmailRendering((id) => files.publicImageUrl(id)),
      consent,
      preferences: new PreferenceService(db, clock, consent, secret, urls.web),
      policies,
      senders: new SenderService(db),
      messaging,
      contacts,
      members: new MemberService(db, new BrandService(db, entitlements)),
      urls: { ...urls, tracking: urls.tracking || urls.api },
    }),
  );

  const rollups = new RollupService(db, clock);
  const socialPublishing = new PublishService(db, clock, socialPublishers, (id) => files.publicImageUrl(id));
  const closures = new ClosureService(db, clock);
  const webhooks = new WebhookService(
    db,
    clock,
    new SecretBox(
      deriveKey(secret, "webhook-secrets"),
      previousSecrets.map((s) => deriveKey(s, "webhook-secrets")),
    ),
    webhookSender ?? createWebhookSender({ allowPrivate: webhooksAllowPrivate }),
    { allowHttp: webhooksAllowPrivate },
  );

  const ids = (payload: unknown, key: string): { org: string; id: string } | null => {
    const p = payload as Record<string, unknown> | null;
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (!p || typeof p.organization_id !== "string" || typeof p[key] !== "string") return null;
    if (!uuid.test(p.organization_id) || !uuid.test(p[key] as string)) return null;
    return { org: p.organization_id, id: p[key] as string };
  };

  return {
    /** Returns false for a malformed payload (dropped, not retried). */
    [IMPORT_TASK]: async (payload: unknown): Promise<boolean> => {
      const p = ids(payload, "import_id");
      if (!p) return false;
      await imports.run(p.org, p.id);
      return true;
    },
    [EXPORT_TASK]: async (payload: unknown): Promise<boolean> => {
      const p = ids(payload, "export_id");
      if (!p) return false;
      await exports.run(p.org, p.id);
      return true;
    },
    [SEGMENT_REFRESH_TASK]: async (payload: unknown): Promise<boolean> => {
      const p = ids(payload, "segment_id");
      const trigger = (payload as { trigger?: unknown }).trigger;
      if (!p || (trigger !== "saved" && trigger !== "manual" && trigger !== "scheduled")) return false;
      await segments.refresh(p.org, p.id, trigger);
      return true;
    },
    /** Queues refreshes of segments that are due; returns how many. */
    [SEGMENTS_SCHEDULE_TASK]: async (): Promise<number> => segments.scheduleDue(),
    /** Projects pending domain events onto contact timelines; returns how many entries were added. */
    [TIMELINE_PROJECT_TASK]: async (): Promise<number> => tracking.projectTimeline(),
    [TRACKING_MAINTENANCE_TASK]: async (): Promise<{ created: number; dropped: number }> =>
      tracking.maintain(),
    /** Sends one queued message; throws to retry when the provider asks for it. */
    [MESSAGE_SEND_TASK]: async (
      payload: unknown,
      opts: { lastAttempt: boolean },
    ): Promise<string | false> => {
      const p = ids(payload, "message_id");
      if (!p) return false;
      return messaging.deliver(p.org, p.id, opts.lastAttempt);
    },
    [SENDING_DOMAINS_CHECK_TASK]: async (): Promise<number> => domains.checkDue(),
    /** Daily: send tiers go up after a clean week at volume and down after warning-level rates. */
    [SEND_TIERS_REVIEW_TASK]: async (): Promise<{ reviewed: number; changed: number }> =>
      policies.reviewTiers(),
    /** Every minute: new outbox events become webhook deliveries. Returns how many. */
    [WEBHOOK_FANOUT_TASK]: async (): Promise<number> => webhooks.fanOut(),
    /** One attempt at a webhook delivery; schedules its own retries. */
    [WEBHOOK_DELIVER_TASK]: async (payload: unknown): Promise<string | false> => {
      const p = ids(payload, "delivery_id");
      if (!p) return false;
      return webhooks.deliver(p.org, p.id);
    },
    /** Hourly: delivery log retention (30 days). */
    [WEBHOOKS_MAINTENANCE_TASK]: async (): Promise<number> => webhooks.maintain(),
    /** Report rollup of one campaign's (or journey's) messages. */
    [SOURCE_ROLLUP_TASK]: async (payload: unknown): Promise<string | false> => {
      const p = ids(payload, "source_id");
      const type = (payload as { source_type?: unknown } | null)?.source_type;
      if (!p || (type !== "campaign" && type !== "journey")) return false;
      return rollups.rollup(p.org, type, p.id);
    },
    /** Applies one stored provider webhook (delivery, bounce, complaint). */
    [WEBHOOK_PROCESS_TASK]: async (payload: unknown): Promise<string | false> => {
      const id = (payload as { webhook_id?: unknown } | null)?.webhook_id;
      if (typeof id !== "string" || !/^[0-9a-f-]{36}$/i.test(id)) return false;
      return delivery.process(id);
    },
    /** A scheduled social post is due: publish it through each network's provider adapter. */
    [SOCIAL_PUBLISH_TASK]: async (payload: unknown): Promise<string | false> => {
      const p = ids(payload, "post_id");
      if (!p) return false;
      return socialPublishing.run(p.org, p.id);
    },
    /** Hourly: organizations closed more than the grace period ago lose their files, then all rows. */
    [ORGANIZATION_CLOSURES_TASK]: async (): Promise<{ deleted: string[] }> => ({
      deleted: await closures.purgeDue((orgId) => files.purgeOrganization(orgId)),
    }),
    /** One step of sending a campaign (start, snapshot or a batch); throws to retry. */
    [CAMPAIGN_DISPATCH_TASK]: async (
      payload: unknown,
      opts: { lastAttempt: boolean },
    ): Promise<string | false> => {
      const p = ids(payload, "campaign_id");
      if (!p) return false;
      return dispatcher.dispatch(p.org, p.id, opts.lastAttempt);
    },
    /** Every minute: domain events start journey runs and resolve event waits. */
    [JOURNEY_ROUTE_TASK]: async (): Promise<{ events: number; entered: number; resumed: number }> =>
      journeys.route(),
    /** Every five minutes: contacts whose date starts a journey enter it. */
    [JOURNEY_DATES_TASK]: async (): Promise<{ journeys: number; entered: number }> => journeys.dates(),
    /** Moves one journey run forward until it waits or ends; throws to retry. */
    [JOURNEY_STEP_TASK]: async (
      payload: unknown,
      opts: { lastAttempt: boolean },
    ): Promise<string | false> => {
      const p = ids(payload, "run_id");
      if (!p) return false;
      return journeys.step(p.org, p.id, { lastAttempt: opts.lastAttempt });
    },
    [MESSAGING_MAINTENANCE_TASK]: async (): Promise<{ captured: number; payloads: number }> =>
      messaging.maintain(),
    [AUDIENCE_CLEANUP_TASK]: async (): Promise<{
      exports_expired: number;
      merge_snapshots_cleared: number;
    }> => ({
      exports_expired: await exports.expire(),
      merge_snapshots_cleared: await merges.clearExpiredSnapshots(),
    }),
  };
}

export type JobHandlers = ReturnType<typeof createJobHandlers>;
