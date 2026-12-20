import { EmailDocument } from "@veyra-marketing/content-model";
import { z } from "zod";

/**
 * A journey's definition (JRN-01 to JRN-05): its trigger, entry rule, goal and exit conditions, and
 * the steps as a graph of nodes. Stored as the draft and, once published, copied into an immutable
 * version with each email's content included (JRN-06).
 */

const id = z.string().regex(/^[a-z0-9_-]{1,64}$/i, "Use letters, digits, - and _ (at most 64)");
const uuid = z.uuid();
const next = id.nullable();

export const LIFECYCLE_STAGES = [
  "subscriber",
  "lead",
  "marketing_qualified",
  "sales_qualified",
  "opportunity",
  "customer",
  "evangelist",
  "other",
] as const;

/** Contact fields a journey may set (update field). */
export const UPDATABLE_FIELDS = [
  "first_name",
  "last_name",
  "company_name",
  "job_title",
  "city",
  "region",
  "country",
  "locale",
] as const;

export const Duration = z.strictObject({
  amount: z.number().int().min(1).max(525_600),
  unit: z.enum(["minutes", "hours", "days"]),
});
export type Duration = z.infer<typeof Duration>;

const UNIT_MS = { minutes: 60_000, hours: 3_600_000, days: 86_400_000 } as const;
export const durationMs = (d: Duration) => d.amount * UNIT_MS[d.unit];
export const durationText = (d: Duration) =>
  `${d.amount} ${d.amount === 1 ? d.unit.replace(/s$/, "") : d.unit}`;
/** Waits and timeouts: from 1 minute to 365 days. */
export const MAX_WAIT_MS = 365 * 86_400_000;

// ------------------------------------------------------------------ triggers

/** Event names as the tracking API accepts them. */
const eventName = z
  .string()
  .regex(/^[a-z][a-z0-9_.]{0,63}$/, "Use the event's name as sent to the tracking API");
const timeOfDay = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use a time like 09:00");
/** The contact's creation date, or a custom field of type date or datetime ("custom:<key>"). */
export const DateField = z.union([
  z.literal("created_at"),
  z.string().regex(/^custom:[a-z][a-z0-9_]{0,49}$/),
]);

export const Trigger = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("contact_created") }),
  z.strictObject({ type: z.literal("form_submitted"), form_id: uuid }),
  z.strictObject({ type: z.literal("list_joined"), list_id: uuid }),
  z.strictObject({ type: z.literal("tag_added"), tag_id: uuid }),
  z.strictObject({ type: z.literal("segment_entered"), segment_id: uuid }),
  z.strictObject({ type: z.literal("segment_exited"), segment_id: uuid }),
  z.strictObject({ type: z.literal("email_clicked"), campaign_id: uuid.nullable() }),
  z.strictObject({ type: z.literal("lifecycle_stage_changed"), to: z.enum(LIFECYCLE_STAGES).nullable() }),
  // An event sent to the tracking API for a known contact, by its name.
  z.strictObject({ type: z.literal("custom_event"), event: eventName }),
  // A date of the contact: when it comes round each year (anniversary) or once (on the date), with
  // an offset in days, at a time of day in the organization's time zone.
  z.strictObject({
    type: z.literal("date"),
    field: DateField,
    match: z.enum(["anniversary", "on_date"]),
    offset_days: z.number().int().min(-365).max(365).default(0),
    time: timeOfDay,
  }),
]);
export type Trigger = z.infer<typeof Trigger>;
export type DateTrigger = Extract<Trigger, { type: "date" }>;

/** The domain event each trigger listens to; date triggers are checked on a schedule instead. */
export const TRIGGER_EVENTS: Record<Exclude<Trigger["type"], "date">, string> = {
  contact_created: "contact.created",
  form_submitted: "form.submitted",
  list_joined: "list.member_added",
  tag_added: "contact.tag_added",
  segment_entered: "segment.entered",
  segment_exited: "segment.exited",
  email_clicked: "message.clicked",
  lifecycle_stage_changed: "contact.lifecycle_stage_changed",
  custom_event: "contact.event_tracked",
};

/** Trigger types per domain event, for the router. */
export const TRIGGERS_BY_EVENT = Object.entries(TRIGGER_EVENTS).reduce<Record<string, string[]>>(
  (acc, [trigger, event]) => ({ ...acc, [event]: [...(acc[event] ?? []), trigger] }),
  {},
);

/** Whether an event (its payload) starts a journey with this trigger. */
export function triggerMatches(t: Trigger, eventType: string, data: Record<string, unknown>): boolean {
  if (t.type === "date" || TRIGGER_EVENTS[t.type] !== eventType) return false;
  switch (t.type) {
    case "contact_created":
      return true;
    case "form_submitted":
      return data.form_id === t.form_id;
    case "list_joined":
      return data.list_id === t.list_id;
    case "tag_added":
      return data.tag_id === t.tag_id;
    case "segment_entered":
    case "segment_exited":
      return data.segment_id === t.segment_id;
    case "email_clicked":
      return data.source_type === "campaign" && (t.campaign_id === null || data.source_id === t.campaign_id);
    case "lifecycle_stage_changed":
      return t.to === null || data.to === t.to;
    case "custom_event":
      return data.event === t.event;
  }
}

// ------------------------------------------------------------------ conditions

export type Condition =
  | { type: "all" | "any"; conditions: Condition[] }
  | { type: "lifecycle_stage"; in: (typeof LIFECYCLE_STAGES)[number][] }
  | { type: "has_tag"; tag_id: string }
  | { type: "in_list"; list_id: string }
  | { type: "in_segment"; segment_id: string }
  | { type: "clicked_email" | "opened_email"; node_id: string | null }
  | {
      type: "field";
      field: (typeof UPDATABLE_FIELDS)[number] | "email";
      op: "is_set" | "is_not_set" | "equals" | "not_equals" | "contains";
      value: string | null;
    }
  | { type: "marketable_email" }
  | { type: "not"; condition: Condition };

export const Condition: z.ZodType<Condition> = z.lazy(() =>
  z.discriminatedUnion("type", [
    z.strictObject({ type: z.enum(["all", "any"]), conditions: z.array(Condition).min(1).max(20) }),
    z.strictObject({ type: z.literal("not"), condition: Condition }),
    z.strictObject({ type: z.literal("lifecycle_stage"), in: z.array(z.enum(LIFECYCLE_STAGES)).min(1) }),
    z.strictObject({ type: z.literal("has_tag"), tag_id: uuid }),
    z.strictObject({ type: z.literal("in_list"), list_id: uuid }),
    z.strictObject({ type: z.literal("in_segment"), segment_id: uuid }),
    z.strictObject({ type: z.enum(["clicked_email", "opened_email"]), node_id: id.nullable() }),
    z.strictObject({
      type: z.literal("field"),
      field: z.enum([...UPDATABLE_FIELDS, "email"]),
      op: z.enum(["is_set", "is_not_set", "equals", "not_equals", "contains"]),
      value: z.string().max(500).nullable(),
    }),
    z.strictObject({ type: z.literal("marketable_email") }),
  ]),
) as z.ZodType<Condition>;

// ------------------------------------------------------------------ nodes

const base = { id, label: z.string().max(120).optional() };

/** The email a send step sends, copied from its template when the journey is published. */
export const EmailContent = z.strictObject({
  subject: z.string().max(200),
  preheader: z.string().max(200),
  document: EmailDocument,
});
export type EmailContent = z.infer<typeof EmailContent>;

export const WaitForEvent = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("email_clicked"), node_id: id.nullable() }),
  z.strictObject({ type: z.literal("email_opened"), node_id: id.nullable() }),
  z.strictObject({ type: z.literal("form_submitted"), form_id: uuid }),
  z.strictObject({ type: z.literal("tag_added"), tag_id: uuid }),
  z.strictObject({ type: z.literal("custom_event"), event: eventName }),
]);
export type WaitForEvent = z.infer<typeof WaitForEvent>;

export const WAIT_EVENTS: Record<WaitForEvent["type"], string> = {
  email_clicked: "message.clicked",
  email_opened: "message.opened",
  form_submitted: "form.submitted",
  tag_added: "contact.tag_added",
  custom_event: "contact.event_tracked",
};

const WEEKDAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;

export const Node = z.discriminatedUnion("type", [
  z.strictObject({
    ...base,
    type: z.literal("send_email"),
    template_id: uuid,
    sender_identity_id: uuid,
    track_clicks: z.boolean().default(true),
    track_opens: z.boolean().default(false),
    content: EmailContent.optional(),
    next,
  }),
  z.strictObject({ ...base, type: z.enum(["add_tag", "remove_tag"]), tag_id: uuid, next }),
  z.strictObject({ ...base, type: z.enum(["add_to_list", "remove_from_list"]), list_id: uuid, next }),
  z.strictObject({ ...base, type: z.literal("set_lifecycle_stage"), stage: z.enum(LIFECYCLE_STAGES), next }),
  z.strictObject({
    ...base,
    type: z.literal("update_field"),
    field: z.enum(UPDATABLE_FIELDS),
    value: z.string().max(500).nullable(),
    next,
  }),
  z.strictObject({
    ...base,
    type: z.literal("notify"),
    member_ids: z.array(uuid).min(1).max(10),
    subject: z.string().min(1).max(150),
    message: z.string().max(2000).default(""),
    next,
  }),
  z.strictObject({ ...base, type: z.literal("wait"), duration: Duration, next }),
  z.strictObject({
    ...base,
    type: z.literal("wait_until"),
    time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use a time like 09:00"),
    days: z.array(z.enum(WEEKDAYS)).max(7).default([]),
    time_zone: z.enum(["contact", "organization"]).default("contact"),
    next,
  }),
  z.strictObject({
    ...base,
    type: z.literal("wait_for_event"),
    event: WaitForEvent,
    timeout: Duration,
    next,
    timeout_next: next,
  }),
  z.strictObject({ ...base, type: z.literal("condition"), condition: Condition, yes: next, no: next }),
  z.strictObject({
    ...base,
    type: z.literal("split"),
    branches: z
      .array(z.strictObject({ label: z.string().min(1).max(60), condition: Condition, next }))
      .min(1)
      .max(5),
    else_next: next,
  }),
  z.strictObject({ ...base, type: z.literal("exit") }),
]);
export type Node = z.infer<typeof Node>;
export type NodeType = Node["type"];

export const Entry = z.strictObject({
  mode: z.enum(["once", "every_time", "once_per_period"]),
  period_days: z.number().int().min(1).max(3650).nullable().default(null),
});

export const Definition = z.strictObject({
  schema_version: z.literal(1),
  trigger: Trigger.nullable(),
  entry: Entry,
  /** Contacts who meet it leave as "goal reached" (checked before every step). */
  goal: Condition.nullable(),
  /** Contacts who meet it leave as "exited" (checked before every step). */
  exit_when: Condition.nullable(),
  start: id.nullable(),
  nodes: z.array(Node).max(100),
});
export type Definition = z.infer<typeof Definition>;

export function emptyDefinition(): Definition {
  return {
    schema_version: 1,
    trigger: null,
    entry: { mode: "once", period_days: null },
    goal: null,
    exit_when: null,
    start: null,
    nodes: [],
  };
}

// ------------------------------------------------------------------ validation

export interface Issue {
  node_id: string | null;
  path: string;
  message: string;
}

/** Where each node goes next (null: the journey ends there). */
export function successors(n: Node): (string | null)[] {
  switch (n.type) {
    case "exit":
      return [];
    case "condition":
      return [n.yes, n.no];
    case "split":
      return [...n.branches.map((b) => b.next), n.else_next];
    case "wait_for_event":
      return [n.next, n.timeout_next];
    default:
      return [n.next];
  }
}

function conditionNodeRefs(c: Condition, out: string[]) {
  if (c.type === "all" || c.type === "any") for (const x of c.conditions) conditionNodeRefs(x, out);
  else if (c.type === "not") conditionNodeRefs(c.condition, out);
  else if (c.type === "clicked_email" || c.type === "opened_email") {
    if (c.node_id) out.push(c.node_id);
  }
}

function depth(c: Condition): number {
  if (c.type === "all" || c.type === "any") return 1 + Math.max(...c.conditions.map(depth));
  if (c.type === "not") return 1 + depth(c.condition);
  return 1;
}

/**
 * Structural checks a person can fix in the builder: a trigger, a first step, links to steps that
 * exist, no loops, every step reachable, and conditions that name email steps. References to tags,
 * lists, templates and so on are checked against the database by the service.
 */
export function validate(d: Definition): Issue[] {
  const issues: Issue[] = [];
  const byId = new Map<string, Node>();
  for (const [i, n] of d.nodes.entries()) {
    if (byId.has(n.id))
      issues.push({ node_id: n.id, path: `nodes.${i}.id`, message: "Two steps have this id" });
    byId.set(n.id, n);
  }
  if (!d.trigger) issues.push({ node_id: null, path: "trigger", message: "Choose what starts the journey" });
  if (d.entry.mode === "once_per_period" && !d.entry.period_days)
    issues.push({
      node_id: null,
      path: "entry.period_days",
      message: "Say after how many days a contact may enter again",
    });
  if (!d.nodes.length) {
    issues.push({ node_id: null, path: "nodes", message: "Add at least one step" });
    return issues;
  }
  if (!d.start || !byId.has(d.start))
    issues.push({ node_id: null, path: "start", message: "Choose the first step" });

  for (const [i, n] of d.nodes.entries()) {
    for (const s of successors(n))
      if (s !== null && !byId.has(s))
        issues.push({
          node_id: n.id,
          path: `nodes.${i}`,
          message: `Goes to a step that does not exist (${s})`,
        });
    if (
      (n.type === "wait" || n.type === "wait_for_event") &&
      durationMs(n.type === "wait" ? n.duration : n.timeout) > MAX_WAIT_MS
    )
      issues.push({ node_id: n.id, path: `nodes.${i}`, message: "Wait at most 365 days" });
    const conditions =
      n.type === "condition" ? [n.condition] : n.type === "split" ? n.branches.map((b) => b.condition) : [];
    for (const c of conditions) {
      if (depth(c) > 4)
        issues.push({
          node_id: n.id,
          path: `nodes.${i}`,
          message: "Conditions can be nested at most 4 deep",
        });
      const refs: string[] = [];
      conditionNodeRefs(c, refs);
      for (const r of refs)
        if (byId.get(r)?.type !== "send_email")
          issues.push({
            node_id: n.id,
            path: `nodes.${i}`,
            message: `"${r}" is not an email step of this journey`,
          });
    }
    if (
      n.type === "wait_for_event" &&
      (n.event.type === "email_clicked" || n.event.type === "email_opened") &&
      n.event.node_id &&
      byId.get(n.event.node_id)?.type !== "send_email"
    )
      issues.push({
        node_id: n.id,
        path: `nodes.${i}`,
        message: `"${n.event.node_id}" is not an email step of this journey`,
      });
  }
  for (const c of [d.goal, d.exit_when])
    if (c) {
      const refs: string[] = [];
      conditionNodeRefs(c, refs);
      for (const r of refs)
        if (byId.get(r)?.type !== "send_email")
          issues.push({
            node_id: null,
            path: c === d.goal ? "goal" : "exit_when",
            message: `"${r}" is not an email step of this journey`,
          });
    }

  // Loops and unreachable steps.
  if (d.start && byId.has(d.start)) {
    const state = new Map<string, 1 | 2>();
    let looped = false;
    const visit = (nid: string) => {
      if (state.get(nid) === 1) {
        looped = true;
        return;
      }
      if (state.get(nid) === 2) return;
      state.set(nid, 1);
      const node = byId.get(nid);
      if (node) for (const s of successors(node)) if (s !== null && byId.has(s)) visit(s);
      state.set(nid, 2);
    };
    visit(d.start);
    if (looped)
      issues.push({ node_id: null, path: "nodes", message: "Steps cannot lead back to an earlier step" });
    for (const n of d.nodes)
      if (!state.has(n.id))
        issues.push({ node_id: n.id, path: "nodes", message: "Nothing leads to this step" });
  }
  return issues;
}

/** Every entity a definition refers to, for the service's existence and brand checks. */
export function references(d: Definition) {
  const refs = {
    tags: new Set<string>(),
    lists: new Set<string>(),
    segments: new Set<string>(),
    forms: new Set<string>(),
    templates: new Set<string>(),
    senders: new Set<string>(),
    campaigns: new Set<string>(),
    members: new Set<string>(),
    date_fields: new Set<string>(),
  };
  const cond = (c: Condition | null) => {
    if (!c) return;
    if (c.type === "all" || c.type === "any") c.conditions.forEach(cond);
    else if (c.type === "not") cond(c.condition);
    else if (c.type === "has_tag") refs.tags.add(c.tag_id);
    else if (c.type === "in_list") refs.lists.add(c.list_id);
    else if (c.type === "in_segment") refs.segments.add(c.segment_id);
  };
  const t = d.trigger;
  if (t?.type === "form_submitted") refs.forms.add(t.form_id);
  if (t?.type === "list_joined") refs.lists.add(t.list_id);
  if (t?.type === "tag_added") refs.tags.add(t.tag_id);
  if (t?.type === "segment_entered" || t?.type === "segment_exited") refs.segments.add(t.segment_id);
  if (t?.type === "email_clicked" && t.campaign_id) refs.campaigns.add(t.campaign_id);
  if (t?.type === "date" && t.field.startsWith("custom:")) refs.date_fields.add(t.field.slice(7));
  cond(d.goal);
  cond(d.exit_when);
  for (const n of d.nodes) {
    if (n.type === "send_email") {
      refs.templates.add(n.template_id);
      refs.senders.add(n.sender_identity_id);
    }
    if (n.type === "add_tag" || n.type === "remove_tag") refs.tags.add(n.tag_id);
    if (n.type === "notify") n.member_ids.forEach((m) => refs.members.add(m));
    if (n.type === "add_to_list" || n.type === "remove_from_list") refs.lists.add(n.list_id);
    if (n.type === "condition") cond(n.condition);
    if (n.type === "split") n.branches.forEach((b) => cond(b.condition));
    if (n.type === "wait_for_event" && n.event.type === "form_submitted") refs.forms.add(n.event.form_id);
    if (n.type === "wait_for_event" && n.event.type === "tag_added") refs.tags.add(n.event.tag_id);
  }
  return refs;
}

// ------------------------------------------------------------------ waits

/**
 * The next moment at or after `from` that is `time` on one of `days` (any day when empty), in the
 * given time zone.
 */
export function nextTimeOfDay(from: Date, time: string, days: readonly string[], timeZone: string): Date {
  const [hh, mm] = time.split(":").map(Number) as [number, number];
  for (let i = 0; i < 8; i++) {
    const day = new Date(from.getTime() + i * 86_400_000);
    const parts = Object.fromEntries(
      new Intl.DateTimeFormat("en-US", {
        timeZone,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        weekday: "short",
      })
        .formatToParts(day)
        .map((p) => [p.type, p.value]),
    );
    const weekday = String(parts.weekday).slice(0, 3).toLowerCase();
    if (days.length && !days.includes(weekday)) continue;
    const at = zoned(Number(parts.year), Number(parts.month), Number(parts.day), hh, mm, timeZone);
    if (at.getTime() >= from.getTime()) return at;
  }
  // Unreachable with a valid day list; fall back to a day later.
  return new Date(from.getTime() + 86_400_000);
}

/** The instant a wall-clock time has in a time zone (DST-aware, two passes). */
export function zoned(y: number, m: number, d: number, hh: number, mm: number, timeZone: string): Date {
  const guess = Date.UTC(y, m - 1, d, hh, mm);
  const offset = (t: number) => {
    const p = Object.fromEntries(
      new Intl.DateTimeFormat("en-US", {
        timeZone,
        hourCycle: "h23",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
      })
        .formatToParts(new Date(t))
        .map((x) => [x.type, x.value]),
    );
    return Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour), Number(p.minute)) - t;
  };
  const first = guess - offset(guess);
  return new Date(guess - offset(first));
}

// ------------------------------------------------------------------ date triggers

/** The local date (YYYY-MM-DD) of an instant in a time zone. */
export function localDate(at: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(at);
}

/** A date (YYYY-MM-DD) moved by whole days. */
export function addDays(date: string, days: number): string {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

/**
 * The days (local dates in the time zone) whose firing moment, `time` on that day, has come and is
 * not before `since` (the version's publication): today and yesterday, so a missed run catches up.
 * For each, the date the contact's field must have (the day minus the offset).
 */
export function dueDateRuns(
  t: Pick<DateTrigger, "time" | "offset_days">,
  now: Date,
  since: Date,
  timeZone: string,
): { day: string; target: string }[] {
  const today = localDate(now, timeZone);
  const [hh, mm] = t.time.split(":").map(Number) as [number, number];
  const out: { day: string; target: string }[] = [];
  for (const day of [addDays(today, -1), today]) {
    const [y, m, d] = day.split("-").map(Number) as [number, number, number];
    const at = zoned(y, m, d, hh, mm, timeZone);
    if (at.getTime() <= now.getTime() && at.getTime() >= since.getTime())
      out.push({ day, target: addDays(day, -t.offset_days) });
  }
  return out;
}
