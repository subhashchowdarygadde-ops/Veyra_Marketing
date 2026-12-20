import type { EmailDocument } from "@veyra-marketing/content-model";
import type { TenantContext } from "../../../shared/context.js";
import type { Tx } from "../../../shared/db.js";
import type { PreparedEmail } from "../../content/index.js";
import type { QueuedEmail, SendAllowance } from "../../messaging/index.js";

/** Contact fields a journey step may change, as the audience module takes them. */
export interface ContactChange {
  first_name?: string | null;
  last_name?: string | null;
  company_name?: string | null;
  job_title?: string | null;
  city?: string | null;
  region?: string | null;
  country?: string | null;
  locale?: string | null;
  lifecycle_stage?: string;
}

/**
 * What the journeys module needs from content, consent, messaging and audience. Wired in
 * journey-ports.ts for the API and the worker, so journeys never writes those modules' tables and
 * sends by the same rules as campaigns (consent, suppression, frequency cap, send limits).
 */
export interface JourneyPorts {
  /** content: compiles an email once, to validate it and render it for each contact. */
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
  /** messaging: marketing emails the organization may still queue now. */
  allowance(tx: Tx, orgId: string): Promise<SendAllowance>;
  /** messaging: the sender, if it may send for the brand; throws a validation error otherwise. */
  usableSender(
    tx: Tx,
    ctx: TenantContext,
    senderId: string,
    brandId: string,
  ): Promise<{ id: string; from_name: string; from_email: string; reply_to: string | null }>;
  /** messaging: queues one rendered email in the transaction. */
  queue(tx: Tx, orgId: string, email: QueuedEmail): Promise<{ id: string; created: boolean }>;
  /** consent: signed unsubscribe and preference links for one recipient of a journey. */
  links(
    orgId: string,
    contactId: string,
    brandId: string,
    journeyId: string,
  ): { unsubscribe_url: string; one_click_url: string; preferences_url: string };
  /** messaging: test emails of rendered content (test runs). */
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
  /** The web app's address, for links to a contact in notifications. */
  webUrl: string;
  /** Our own addresses, whose links are never tracked. */
  ownUrls: string[];
  /**
   * organization: the members among `memberIds` who may be notified about a contact of the brand
   * (active, with access to the brand and permission to read contacts), with their addresses.
   */
  recipients(
    tx: Tx,
    brandId: string,
    memberIds: string[],
  ): Promise<{ member_id: string; email: string; name: string }[]>;
  /** content: a new template of the brand with starter copy (journey playbooks); its id. */
  createTemplate(
    ctx: TenantContext,
    input: {
      brand_id: string;
      name: string;
      subject: string;
      preheader: string;
      copy: { heading: string; html: string };
    },
  ): Promise<string>;
  /** audience: tag and list changes and contact updates, in the step's transaction. */
  addTags(tx: Tx, ctx: TenantContext, contactId: string, tagIds: string[]): Promise<number>;
  removeTags(tx: Tx, ctx: TenantContext, contactId: string, tagIds: string[]): Promise<number>;
  addToLists(tx: Tx, ctx: TenantContext, contactId: string, listIds: string[]): Promise<number>;
  removeFromLists(tx: Tx, ctx: TenantContext, contactId: string, listIds: string[]): Promise<number>;
  updateContact(tx: Tx, ctx: TenantContext, contactId: string, change: ContactChange): Promise<void>;
}
