import type { ErrorDetail } from "../../../shared/errors.js";

/**
 * Tracked events (tracking module): names, properties and time limits for events sent through the
 * tracking API, and which domain events of other modules appear on the contact timeline. Pure.
 */
export const EVENT_NAME = /^[a-z][a-z0-9_.]{0,63}$/;
const PROPERTY_KEY = /^[A-Za-z_][A-Za-z0-9_.-]{0,63}$/;

/** Prefixes kept for events that VEYRA Marketing records itself. */
export const RESERVED_PREFIXES = [
  "contact.",
  "list.",
  "segment.",
  "form.",
  "consent.",
  "message.",
  "journey.",
  "campaign.",
  "import.",
  "veyra.",
  "web.",
];

export const LIMITS = {
  batch: 100,
  properties: 50,
  propertiesBytes: 8 * 1024,
  /** How far back an event may be dated (older months may already be dropped by retention). */
  pastDays: 30,
  /** Clock skew allowed for events dated in the future. */
  futureMinutes: 5,
  eventNames: 500,
  timelinePage: 100,
};

export function checkEventName(name: unknown, path: string, errors: ErrorDetail[]) {
  if (typeof name !== "string" || !EVENT_NAME.test(name))
    errors.push({
      field: path,
      code: "invalid",
      message: "Use lower case letters, digits, dots and underscores, starting with a letter (at most 64)",
    });
  else if (RESERVED_PREFIXES.some((p) => name.startsWith(p)))
    errors.push({
      field: path,
      code: "reserved",
      message: `Names starting with ${name.split(".")[0]}. are reserved`,
    });
}

export function checkProperties(props: Record<string, unknown>, path: string, errors: ErrorDetail[]) {
  const keys = Object.keys(props);
  if (keys.length > LIMITS.properties)
    errors.push({ field: path, code: "too_many", message: `At most ${LIMITS.properties} properties` });
  const bad = keys.find((k) => !PROPERTY_KEY.test(k));
  if (bad)
    errors.push({ field: path, code: "invalid", message: `Invalid property name ${bad.slice(0, 64)}` });
  if (Buffer.byteLength(JSON.stringify(props)) > LIMITS.propertiesBytes)
    errors.push({ field: path, code: "too_large", message: "Properties can be at most 8 KB" });
}

export function checkOccurredAt(at: Date, now: Date, path: string, errors: ErrorDetail[]) {
  if (at.getTime() < now.getTime() - LIMITS.pastDays * 86_400_000)
    errors.push({
      field: path,
      code: "too_old",
      message: `Events can be at most ${LIMITS.pastDays} days old`,
    });
  if (at.getTime() > now.getTime() + LIMITS.futureMinutes * 60_000)
    errors.push({ field: path, code: "in_future", message: "The event is dated in the future" });
}

/**
 * Domain events of other modules that belong on a contact's timeline. Each has `contact_id` in its
 * payload; the rest of the payload becomes the timeline entry's properties.
 */
export const TIMELINE_EVENTS = new Set([
  "contact.created",
  "contact.updated",
  "contact.lifecycle_stage_changed",
  "contact.merged",
  "contact.merge_undone",
  "list.member_added",
  "contact.tag_added",
  "journey.entered",
  "journey.exited",
  "journey.goal_reached",
  "journey.step_failed",
  "list.member_removed",
  "contact.consent_changed",
  "contact.unsubscribed",
  "contact.suppressed",
  "segment.entered",
  "segment.exited",
  "form.submitted",
  "form.confirmed",
  "message.opened",
  "message.clicked",
]);

/** The timeline entry for a domain event, or null when it is not about one contact. */
export function timelineEntry(event: {
  event_type: string;
  payload: Record<string, unknown>;
}): { contactId: string; properties: Record<string, unknown> } | null {
  if (!TIMELINE_EVENTS.has(event.event_type)) return null;
  const { contact_id, ...properties } = event.payload;
  if (typeof contact_id !== "string") return null;
  return { contactId: contact_id, properties };
}
