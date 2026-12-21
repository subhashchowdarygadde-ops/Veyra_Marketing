/**
 * messaging module: sending domains, sender identities and the messaging pipeline with its email
 * providers (ADR-0007, ADR-0010). Public interface for the composition root and the worker's jobs.
 * See README.md.
 */
export { DomainService, type DomainSettings } from "./application/domain-service.js";
export { SenderService, type SenderInput } from "./application/sender-service.js";
export {
  MESSAGE_SEND_TASK,
  MESSAGING_MAINTENANCE_TASK,
  MessagingService,
  type MessagingPorts,
  type QueuedEmail,
  type SendingPolicy,
  type TestContent,
} from "./application/messaging-service.js";
export type { EmailProvider, OutgoingEmail, SendResult } from "./application/providers.js";
export {
  PolicyService,
  SEND_TIERS_REVIEW_TASK,
  type PolicyInput,
  type SendAllowance,
  type SendingStatus,
} from "./application/policy-service.js";
export { EngagementService, type TrackingOptions } from "./application/engagement-service.js";
export {
  RollupService,
  SOURCE_ROLLUP_TASK,
  type SourceMetrics,
  type SourceType,
} from "./application/rollup-service.js";
export {
  DeliveryService,
  WEBHOOK_PROCESS_TASK,
  type DeliverySettings,
  type SuppressPort,
} from "./application/delivery-service.js";
export { SnsVerifier, fetchCert, type CertFetcher, type SnsMessage } from "./infrastructure/sns.js";
export {
  AUTO_MAX_TIER,
  SEND_TIERS,
  parseSesEvent,
  pauseReason,
  quietUntil,
  nextStatus,
  reviewTier,
} from "./domain/delivery.js";
export { CaptureProvider } from "./infrastructure/capture.js";
export { SesProvider, type SesClientLike, type SesSettings } from "./infrastructure/ses.js";
export { nodeDns } from "./infrastructure/node-dns.js";
export {
  checkRecords,
  expectedRecords,
  isAllowListed,
  isFreeMailDomain,
  normaliseDomain,
  type DnsLookup,
  type SendingMode,
} from "./domain/domains.js";
export { messagingRoutes, type MessagingServices } from "./presentation/routes.js";
export { TextService, type TextTemplateInput } from "./application/text-service.js";
export { textRoutes } from "./presentation/text-routes.js";
export {
  textChannelStatus,
  type TextConnection,
  type TextDeliveryResult,
  type TextProvider,
} from "./domain/text-providers.js";
export { checkText, isE164, smsLength, type SmsLength, type TextChannel } from "./domain/texts.js";

import type { SendingMode } from "./domain/domains.js";
import type { EmailProvider } from "./application/providers.js";
import { CaptureProvider } from "./infrastructure/capture.js";
import { SesProvider } from "./infrastructure/ses.js";

/**
 * Sending configuration, shared by the API and the worker (validated by each one's config). `live` is
 * refused until the product owner approves live sending (ADR-0010).
 */
export function sendingSettingsFrom(env: {
  SENDING_MODE: SendingMode;
  SENDING_ALLOWLIST: string;
  SES_CONFIGURATION_SET?: string;
  SES_EVENTS_TOPIC_ARN?: string;
  AWS_REGION?: string;
}): SendingSettings & { allowlist: string[] } {
  if (env.SENDING_MODE === "live")
    throw new Error("SENDING_MODE=live is not available: live sending needs the product owner's approval");
  const allowlist = env.SENDING_ALLOWLIST.split(",")
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
  if (env.SENDING_MODE === "allowlist") {
    if (!env.AWS_REGION) throw new Error("AWS_REGION is required when SENDING_MODE=allowlist");
    if (allowlist.length === 0) throw new Error("SENDING_ALLOWLIST is required when SENDING_MODE=allowlist");
  }
  for (const e of allowlist)
    if (!/^(@[a-z0-9.-]+\.[a-z]{2,}|[^\s@]+@[a-z0-9.-]+\.[a-z]{2,})$/.test(e))
      throw new Error(`SENDING_ALLOWLIST: "${e}" is not an address or @domain`);
  return {
    mode: env.SENDING_MODE,
    region: env.AWS_REGION ?? "",
    sesConfigurationSet: env.SES_CONFIGURATION_SET || undefined,
    sesEventsTopicArn: env.SES_EVENTS_TOPIC_ARN || undefined,
    allowlist,
  };
}

export interface SendingSettings {
  mode: SendingMode;
  region: string;
  sesConfigurationSet?: string;
  sesEventsTopicArn?: string;
}

/** Capture mode stores emails in the test inbox; the other modes send through Amazon SES. */
export function createEmailProvider(s: SendingSettings): EmailProvider {
  return s.mode === "capture"
    ? new CaptureProvider()
    : new SesProvider({ region: s.region, configurationSet: s.sesConfigurationSet });
}
