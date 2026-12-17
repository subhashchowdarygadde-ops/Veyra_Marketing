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
