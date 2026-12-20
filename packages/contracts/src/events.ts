import { z } from "zod";

/**
 * Event catalogue (docs/integration-contracts/EVENT_CATALOG.md). Envelope and rules follow the VEYRA
 * ecosystem Event Standards v0.2: `source` is always "veyra-marketing", names are entity.verb_past,
 * payloads are closed objects (unknown keys are rejected) carrying ids and facts, not PII dumps.
 * The outbox writer calls assertEventContract before inserting, so a malformed event rolls back
 * the business change with it.
 */
export const EVENT_SOURCE = "veyra-marketing";

const uuid = z.uuid();

export const EVENT_CATALOGUE = {
  "organization.created": {
    version: 1,
    subject: "organization",
    module: "organization",
    description: "A new organization (tenant) was created with its default brand.",
    data: z.strictObject({
      organization_id: uuid,
      default_brand_id: uuid,
      country: z.string().length(2),
      data_region: z.string(),
    }),
  },
  "organization.member_added": {
    version: 1,
    subject: "member",
    module: "organization",
    description: "A person accepted an invitation and became a member of the organization.",
    data: z.strictObject({ member_id: uuid, user_id: uuid, role_id: uuid }),
  },
  "brand.created": {
    version: 1,
    subject: "brand",
    module: "organization",
    description: "A brand was created in an organization.",
    data: z.strictObject({ brand_id: uuid, is_default: z.boolean() }),
  },
  "brand.archived": {
    version: 1,
    subject: "brand",
    module: "organization",
    description: "A brand was archived; its objects stay but no new work can be created in it.",
    data: z.strictObject({ brand_id: uuid }),
  },
  "contact.created": {
    version: 1,
    subject: "contact",
    module: "audience",
    description: "A contact was created by any path (manual, import, API, form, integration).",
    data: z.strictObject({
      contact_id: uuid,
      source: z.enum(["manual", "import", "api", "form", "integration"]),
      audience_type: z.enum(["b2b", "b2c"]).nullable(),
      lifecycle_stage: z.string(),
      email_present: z.boolean(),
      phone_present: z.boolean(),
      country: z.string().length(2).nullable(),
    }),
  },
  "contact.updated": {
    version: 1,
    subject: "contact",
    module: "audience",
    description: "Standard or custom attributes of a contact changed (names of the fields only).",
    data: z.strictObject({ contact_id: uuid, changed_fields: z.array(z.string()).min(1) }),
  },
  "contact.lifecycle_stage_changed": {
    version: 1,
    subject: "contact",
    module: "audience",
    description: "A contact's lifecycle stage changed.",
    data: z.strictObject({ contact_id: uuid, from: z.string(), to: z.string() }),
  },
  "contact.deleted": {
    version: 1,
    subject: "contact",
    module: "audience",
    description: "A contact was erased. Personal data is gone; the consent ledger keeps hashed proof.",
    data: z.strictObject({
      contact_id: uuid,
      reason: z.enum(["user_request", "data_subject_request", "retention"]),
    }),
  },
  "contact.merged": {
    version: 1,
    subject: "contact",
    module: "audience",
    description:
      "Duplicate contacts were merged into one. The merged contacts no longer exist; their identifiers, tags, lists and consent now belong to the surviving contact.",
    data: z.strictObject({ contact_id: uuid, merged_ids: z.array(uuid).min(1).max(10) }),
  },
  "contact.merge_undone": {
    version: 1,
    subject: "contact",
    module: "audience",
    description: "A merge was undone: the merged contacts exist again with the ids they had before.",
    data: z.strictObject({ contact_id: uuid, restored_ids: z.array(uuid).min(1).max(10) }),
  },
  "import.finished": {
    version: 1,
    subject: "import",
    module: "audience",
    description: "A contact import finished (completed, failed or cancelled), with its counts.",
    data: z.strictObject({
      import_id: uuid,
      status: z.enum(["completed", "failed", "cancelled"]),
      created: z.number().int().min(0),
      updated: z.number().int().min(0),
      skipped: z.number().int().min(0),
      failed: z.number().int().min(0),
    }),
  },
  "contact.tag_added": {
    version: 1,
    subject: "contact",
    module: "audience",
    description: "A tag was added to a contact (by hand, import, form or journey).",
    data: z.strictObject({ contact_id: uuid, tag_id: uuid }),
  },
  "contact.event_tracked": {
    version: 1,
    subject: "contact",
    module: "tracking",
    description:
      "An event sent to the tracking API was recorded for a known contact (not for anonymous visitors, and not again for a duplicate). Carries the event's name, not its properties.",
    data: z.strictObject({
      contact_id: uuid,
      event: z.string().regex(/^[a-z][a-z0-9_.]{0,63}$/),
      contact_event_id: uuid,
    }),
  },
  "list.member_added": {
    version: 1,
    subject: "list",
    module: "audience",
    description: "A contact was added to a static list.",
    data: z.strictObject({ list_id: uuid, contact_id: uuid }),
  },
  "list.member_removed": {
    version: 1,
    subject: "list",
    module: "audience",
    description: "A contact was removed from a static list.",
    data: z.strictObject({ list_id: uuid, contact_id: uuid }),
  },
  "segment.entered": {
    version: 1,
    subject: "segment",
    module: "segmentation",
    description:
      "A contact started matching a segment (recorded when the segment's membership is refreshed).",
    data: z.strictObject({ segment_id: uuid, contact_id: uuid }),
  },
  "segment.exited": {
    version: 1,
    subject: "segment",
    module: "segmentation",
    description:
      "A contact stopped matching a segment (recorded when the segment's membership is refreshed).",
    data: z.strictObject({ segment_id: uuid, contact_id: uuid }),
  },
  "form.submitted": {
    version: 1,
    subject: "form",
    module: "forms",
    description:
      "Someone submitted a published form and the contact was created or updated (spam is not reported). `pending_confirmation` means a double opt-in email was sent.",
    data: z.strictObject({
      form_id: uuid,
      submission_id: uuid,
      contact_id: uuid,
      form_version: z.number().int().positive(),
      status: z.enum(["accepted", "pending_confirmation"]),
      created: z.boolean(),
    }),
  },
  "form.confirmed": {
    version: 1,
    subject: "form",
    module: "forms",
    description:
      "A contact confirmed a form submission with the double opt-in link; their consent is now recorded.",
    data: z.strictObject({ form_id: uuid, submission_id: uuid, contact_id: uuid }),
  },
  "contact.consent_changed": {
    version: 1,
    subject: "contact",
    module: "consent",
    description: "Consent for a channel (topic_id null) or a subscription topic was granted or withdrawn.",
    data: z.strictObject({
      contact_id: uuid,
      channel: z.enum(["email", "sms", "whatsapp"]),
      topic_id: uuid.nullable(),
      status: z.enum(["opted_in", "opted_out"]),
      basis: z.enum(["consent", "legitimate_interest", "contract", "legal_obligation"]).nullable(),
      source: z.string(),
    }),
  },
  "contact.unsubscribed": {
    version: 1,
    subject: "contact",
    module: "consent",
    description: "A contact unsubscribed from all marketing on a channel.",
    data: z.strictObject({
      contact_id: uuid,
      channel: z.enum(["email", "sms", "whatsapp"]),
      via: z.enum(["link", "one_click", "preference_centre", "api", "manual"]),
    }),
  },
  "contact.suppressed": {
    version: 1,
    subject: "contact",
    module: "consent",
    description: "A contact's address was added to the suppression list of a channel.",
    data: z.strictObject({
      contact_id: uuid,
      channel: z.enum(["email", "sms", "whatsapp"]),
      reason: z.enum(["hard_bounce", "complaint", "unsubscribe_all", "manual", "legal", "imported"]),
    }),
  },
  "message.opened": {
    version: 1,
    subject: "message",
    module: "messaging",
    description:
      "A contact's email was opened for the first time (open tracking was on). Privacy proxies load images without a person, so treat opens as a hint.",
    data: z.strictObject({
      message_id: uuid,
      contact_id: uuid,
      source_type: z.enum(["campaign", "journey"]),
      source_id: uuid,
    }),
  },
  "message.clicked": {
    version: 1,
    subject: "message",
    module: "messaging",
    description:
      "A contact clicked a tracked link in an email for the first time (each link once). Clicks that look like link scanners are not reported.",
    data: z.strictObject({
      message_id: uuid,
      contact_id: uuid,
      source_type: z.enum(["campaign", "journey"]),
      source_id: uuid,
      link_id: uuid,
      url: z.string().max(2048),
    }),
  },
  "journey.published": {
    version: 1,
    subject: "journey",
    module: "journeys",
    description: "A new version of a journey was published; new entrants start on it.",
    data: z.strictObject({ journey_id: uuid, version: z.number().int().positive() }),
  },
  "journey.entered": {
    version: 1,
    subject: "journey_run",
    module: "journeys",
    description: "A contact entered a journey.",
    data: z.strictObject({
      journey_id: uuid,
      version: z.number().int().positive(),
      run_id: uuid,
      contact_id: uuid,
    }),
  },
  "journey.exited": {
    version: 1,
    subject: "journey_run",
    module: "journeys",
    description:
      "A contact left a journey: it reached the end (`completed`), an exit step or condition (`exited`), or was cancelled.",
    data: z.strictObject({
      journey_id: uuid,
      version: z.number().int().positive(),
      run_id: uuid,
      contact_id: uuid,
      outcome: z.enum(["completed", "exited", "cancelled"]),
      reason: z.string().max(500).nullable(),
    }),
  },
  "journey.goal_reached": {
    version: 1,
    subject: "journey_run",
    module: "journeys",
    description: "A contact met the journey's goal and left it.",
    data: z.strictObject({
      journey_id: uuid,
      version: z.number().int().positive(),
      run_id: uuid,
      contact_id: uuid,
    }),
  },
  "journey.step_failed": {
    version: 1,
    subject: "journey_run",
    module: "journeys",
    description: "A step failed after its retries; the run stopped as failed.",
    data: z.strictObject({
      journey_id: uuid,
      run_id: uuid,
      contact_id: uuid,
      node_id: z.string().max(64),
      error: z.string().max(500),
    }),
  },
} as const;

export type EventType = keyof typeof EVENT_CATALOGUE;
export type EventData<T extends EventType> = z.infer<(typeof EVENT_CATALOGUE)[T]["data"]>;

export class EventContractError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EventContractError";
  }
}

export function assertEventContract(type: string, version: number, subjectType: string, data: unknown): void {
  const entry = (EVENT_CATALOGUE as Record<string, (typeof EVENT_CATALOGUE)[EventType]>)[type];
  if (!entry) throw new EventContractError(`Unknown event type ${type}`);
  if (entry.version !== version) throw new EventContractError(`${type} has no version ${version}`);
  if (entry.subject !== subjectType)
    throw new EventContractError(`${type} subject must be ${entry.subject}, got ${subjectType}`);
  const parsed = entry.data.safeParse(data);
  if (!parsed.success)
    throw new EventContractError(`${type} payload breaks its contract: ${parsed.error.issues[0]?.message}`);
}

/** Envelope as delivered to consumers (Event Standards v0.2). */
export interface EventEnvelope<T = unknown> {
  event_id: string;
  event_type: string;
  event_version: number;
  source: typeof EVENT_SOURCE;
  org_id: string;
  occurred_at: string;
  actor: { type: string; id: string | null };
  subject: { type: string; id: string };
  correlation_id: string | null;
  data: T;
}
