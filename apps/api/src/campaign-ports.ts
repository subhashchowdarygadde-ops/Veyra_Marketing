import type { CampaignPorts } from "./modules/campaigns/index.js";
import type { ConsentService, PreferenceService } from "./modules/consent/index.js";
import type { EmailRendering, TemplateService } from "./modules/content/index.js";
import type {
  MessagingService,
  PolicyService,
  RollupService,
  SenderService,
} from "./modules/messaging/index.js";

/**
 * How the campaigns module reaches content, consent and messaging. Shared by the API (app.ts) and
 * the worker's jobs (jobs.ts), so both send campaigns by the same rules.
 */
export function createCampaignPorts(d: {
  templates: TemplateService | null;
  rendering: EmailRendering;
  consent: ConsentService;
  preferences: PreferenceService;
  policies: PolicyService;
  senders: SenderService;
  messaging: MessagingService;
  rollups: RollupService;
  urls: { web: string; api: string; tracking: string };
}): CampaignPorts {
  return {
    startingContent: (ctx, brandId, templateId) => {
      if (!d.templates) throw new Error("Campaigns are created by the API");
      return d.templates.startingContent(ctx, brandId, templateId);
    },
    prepare: (tx, brandId, src) => d.rendering.prepare(tx, brandId, src),
    eligibility: (tx, orgId, contacts) => d.consent.emailEligibility(tx, orgId, contacts),
    cappedContacts: (tx, orgId, ids) => d.policies.cappedContacts(tx, orgId, ids),
    sendingPaused: (tx, orgId) => d.policies.pausedReason(tx, orgId),
    hourlyAllowance: (tx, orgId) => d.policies.hourlyAllowance(tx, orgId),
    usableSender: (tx, ctx, senderId, brandId) => d.senders.findUsable(tx, ctx, senderId, brandId),
    queue: (tx, orgId, email) => d.messaging.queueInTx(tx, orgId, email),
    metrics: (tx, orgId, id) => d.rollups.metrics(tx, orgId, "campaign", id),
    unsubscribes: (tx, orgId, id) => d.consent.unsubscribeCount(tx, orgId, `campaign:${id}`),
    sendTest: (ctx, input) => d.messaging.sendPreparedTest(ctx, input),
    links: (orgId, contactId, brandId, campaignId) =>
      d.preferences.emailLinks(orgId, contactId, brandId, `campaign:${campaignId}`, d.urls),
    ownUrls: [d.urls.web, d.urls.api, d.urls.tracking],
  };
}
