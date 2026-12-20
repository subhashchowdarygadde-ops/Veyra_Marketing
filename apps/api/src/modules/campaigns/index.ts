/**
 * campaigns module: email campaigns (checklist, readiness, approvals, launch, scheduling, pause and
 * cancel) and their dispatch through the messaging pipeline. Public interface for the composition
 * root and the worker's jobs. See README.md.
 */
export {
  CAMPAIGN_DISPATCH_TASK,
  CampaignService,
  type CampaignInput,
} from "./application/campaign-service.js";
export { DispatchService, DISPATCH_BATCH } from "./application/dispatch-service.js";
export type { CampaignPorts, EmailLinks, UsableSender } from "./application/ports.js";
export { addUtm, canTransition, EXCLUSION_REASONS } from "./domain/campaign.js";
export { campaignRoutes, type CampaignServices } from "./presentation/routes.js";
export { createLinkChecker, type LinkChecker } from "./infrastructure/link-checker.js";
export { classify, contentLinks, type LinkCheck } from "./domain/links.js";
