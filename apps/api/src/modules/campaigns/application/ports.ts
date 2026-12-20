import type { EmailDocument } from "@veyra-marketing/content-model";
import type { TenantContext } from "../../../shared/context.js";
import type { Tx } from "../../../shared/db.js";
import type { PreparedEmail } from "../../content/index.js";
import type { QueuedEmail, SendAllowance, SourceMetrics } from "../../messaging/index.js";

/** A sender address that may send for the campaign's brand now (domain verified, not archived). */
export interface UsableSender {
  id: string;
  from_name: string;
  from_email: string;
  reply_to: string | null;
}

/** The links one email carries (consent module): unsubscribe page, one-click address, preferences. */
export interface EmailLinks {
  unsubscribe_url: string;
  one_click_url: string;
  preferences_url: string;
}

/**
 * What the campaigns module needs from content, consent and messaging. Wired in app.ts and jobs.ts,
 * so campaigns never reads or writes those modules' tables.
 */
export interface CampaignPorts {
  /** content: a template's content (or the brand's starter document) to start a campaign with. */
  startingContent(
    ctx: TenantContext,
    brandId: string,
    templateId: string | null,
  ): Promise<{ template_id: string | null; subject: string; preheader: string; document: EmailDocument }>;
  /** content: compiles the email once, to validate it and render it for each recipient. */
  prepare(
    tx: Tx,
    brandId: string,
    src: { subject: string; preheader: string; document: EmailDocument },
  ): Promise<PreparedEmail>;
  /** consent: null when the contact may receive email marketing, else the reason. */
  eligibility(
    tx: Tx,
    orgId: string,
    contacts: { id: string; primary_email: string | null }[],
  ): Promise<Map<string, string | null>>;
  /** messaging: contacts that reached the organization's frequency cap. */
  cappedContacts(tx: Tx, orgId: string, contactIds: string[]): Promise<Set<string>>;
  /** messaging: why marketing sending is paused for the organization, or null. */
  sendingPaused(tx: Tx, orgId: string): Promise<string | null>;
  /** messaging: marketing emails the organization may still queue now (hourly limit and send tier). */
  allowance(tx: Tx, orgId: string): Promise<SendAllowance>;
  /** messaging: the sender, if it may send for the brand; throws a validation error otherwise. */
  usableSender(tx: Tx, ctx: TenantContext, senderId: string, brandId: string): Promise<UsableSender>;
  /** messaging: the report rollup of the campaign's messages (recomputed when out of date). */
  metrics(tx: Tx, orgId: string, campaignId: string): Promise<SourceMetrics>;
  /** consent: contacts who unsubscribed through the campaign's links. */
  unsubscribes(tx: Tx, orgId: string, campaignId: string): Promise<number>;
  /** messaging: queues one rendered email in the transaction. */
  queue(tx: Tx, orgId: string, email: QueuedEmail): Promise<{ id: string; created: boolean }>;
  /** messaging: test emails of rendered content. */
  sendTest(
    ctx: TenantContext,
    input: {
      brand_id: string;
      source_id: string;
      sender_identity_id: string;
      to: string[];
      content: { subject: string; html: string; text: string };
    },
  ): Promise<{ mode: string; messages: { id: string; to_address: string; status: "queued" }[] }>;
  /** consent: signed links for one recipient. */
  links(orgId: string, contactId: string, brandId: string, campaignId: string): EmailLinks;
  /** Our own addresses (web, API, tracking), whose links are never tagged or tracked. */
  ownUrls: string[];
}
