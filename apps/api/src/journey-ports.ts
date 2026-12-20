import type { ContactService } from "./modules/audience/index.js";
import type { ConsentService, PreferenceService } from "./modules/consent/index.js";
import type { EmailRendering, TemplateService } from "./modules/content/index.js";
import type { JourneyPorts } from "./modules/journeys/index.js";
import type { MessagingService, PolicyService, SenderService } from "./modules/messaging/index.js";
import type { MemberService } from "./modules/organization/index.js";
import type { LifecycleStage } from "./shared/db-schema.js";

/**
 * How the journeys module reaches content, consent, messaging and audience. Shared by the API
 * (app.ts) and the worker's jobs (jobs.ts), so both follow the same rules.
 */
export function createJourneyPorts(d: {
  rendering: EmailRendering;
  consent: ConsentService;
  preferences: PreferenceService;
  policies: PolicyService;
  senders: SenderService;
  messaging: MessagingService;
  contacts: ContactService;
  members: Pick<MemberService, "recipientsInTx">;
  /** Only the API creates templates (playbooks); the worker does not need them. */
  templates?: Pick<TemplateService, "create">;
  urls: { web: string; api: string; tracking: string };
}): JourneyPorts {
  return {
    prepare: (tx, brandId, src) => d.rendering.prepare(tx, brandId, src),
    eligibility: (tx, orgId, contacts) => d.consent.emailEligibility(tx, orgId, contacts),
    cappedContacts: (tx, orgId, ids) => d.policies.cappedContacts(tx, orgId, ids),
    sendingPaused: (tx, orgId) => d.policies.pausedReason(tx, orgId),
    allowance: (tx, orgId) => d.policies.allowance(tx, orgId),
    usableSender: (tx, ctx, senderId, brandId) => d.senders.findUsable(tx, ctx, senderId, brandId),
    queue: (tx, orgId, email) => d.messaging.queueInTx(tx, orgId, email),
    links: (orgId, contactId, brandId, journeyId) =>
      d.preferences.emailLinks(orgId, contactId, brandId, `journey:${journeyId}`, d.urls),
    sendTest: (ctx, input) => d.messaging.sendPreparedTest(ctx, input),
    webUrl: d.urls.web,
    ownUrls: [d.urls.web, d.urls.api, d.urls.tracking],
    recipients: (tx, brandId, ids) => d.members.recipientsInTx(tx, brandId, ids),
    createTemplate: async (ctx, input) => {
      if (!d.templates) throw new Error("Templates are not available here");
      return (await d.templates.create(ctx, input)).id;
    },
    addTags: (tx, ctx, id, tags) => d.contacts.addTagsInTx(tx, ctx, [id], tags, "journey"),
    removeTags: (tx, ctx, id, tags) => d.contacts.removeTagsInTx(tx, ctx, [id], tags),
    addToLists: (tx, ctx, id, lists) => d.contacts.addToListsInTx(tx, ctx, [id], lists, "journey"),
    removeFromLists: (tx, ctx, id, lists) => d.contacts.removeFromListsInTx(tx, ctx, [id], lists),
    updateContact: (tx, ctx, id, change) =>
      d.contacts.updateInTxById(tx, ctx, id, {
        ...change,
        lifecycle_stage: change.lifecycle_stage as LifecycleStage | undefined,
      }),
  };
}
