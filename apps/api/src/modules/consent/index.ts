/**
 * consent module: subscription topics, the append-only consent ledger and current subscription
 * state, suppressions, and the marketability rule. Public interface for the composition root and for
 * modules that depend on consent (audience; messaging and forms later). See README.md.
 */
export {
  ConsentService,
  type ConsentChange,
  type ConsentSnapshot,
  type ConsentSummary,
  type EmailIneligibility,
} from "./application/consent-service.js";
export { consentCondition, type ConsentConditionState } from "./application/segment-conditions.js";
export { TopicService } from "./application/topic-service.js";
export { PreferenceService, type PublicRequest } from "./application/preference-service.js";
export { SuppressionService, type SuppressionInput } from "./application/suppression-service.js";
export { channelState, CHANNELS, type ChannelState } from "./domain/marketability.js";
export { consentRoutes, type ConsentServices } from "./presentation/routes.js";
