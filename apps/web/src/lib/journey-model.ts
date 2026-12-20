import type { JourneyCondition, JourneyDefinition, JourneyNode, JourneyNodeType } from "@/lib/api";

/** What the builder needs to show and edit journeys (the API's journeys/domain/definition.ts). */

export const STEP_TYPES: { type: JourneyNodeType; label: string; group: "Actions" | "Timing" | "Logic" }[] = [
  { type: "send_email", label: "Send email", group: "Actions" },
  { type: "add_tag", label: "Add tag", group: "Actions" },
  { type: "remove_tag", label: "Remove tag", group: "Actions" },
  { type: "add_to_list", label: "Add to list", group: "Actions" },
  { type: "remove_from_list", label: "Remove from list", group: "Actions" },
  { type: "set_lifecycle_stage", label: "Set lifecycle stage", group: "Actions" },
  { type: "update_field", label: "Update field", group: "Actions" },
  { type: "notify", label: "Notify the team", group: "Actions" },
  { type: "wait", label: "Wait", group: "Timing" },
  { type: "wait_until", label: "Wait until a time", group: "Timing" },
  { type: "wait_for_event", label: "Wait for an event", group: "Timing" },
  { type: "condition", label: "If / else", group: "Logic" },
  { type: "split", label: "Split into branches", group: "Logic" },
  { type: "exit", label: "Exit", group: "Logic" },
];
export const stepLabel = (t: string) => STEP_TYPES.find((s) => s.type === t)?.label ?? t;

export const TRIGGER_TYPES = [
  { type: "form_submitted", label: "A form is submitted" },
  { type: "tag_added", label: "A tag is added" },
  { type: "list_joined", label: "A contact joins a list" },
  { type: "segment_entered", label: "A contact enters a segment" },
  { type: "segment_exited", label: "A contact leaves a segment" },
  { type: "contact_created", label: "A contact is created" },
  { type: "email_clicked", label: "A campaign email is clicked" },
  { type: "lifecycle_stage_changed", label: "The lifecycle stage changes" },
  { type: "custom_event", label: "An event is tracked" },
  { type: "date", label: "A date comes round" },
] as const;

/** Placeholders a notification's subject and message may use (journeys/domain/notify.ts). */
export const NOTIFY_PLACEHOLDERS = [
  "contact.email",
  "contact.first_name",
  "contact.last_name",
  "contact.company_name",
  "contact.job_title",
  "journey.name",
];

/** "7 days before", "on the day", "2 days after". */
export function offsetText(days: number): string {
  if (days === 0) return "on the day";
  const n = Math.abs(days);
  return `${n} day${n === 1 ? "" : "s"} ${days < 0 ? "before" : "after"}`;
}

export const UPDATABLE_FIELDS = [
  { value: "first_name", label: "First name" },
  { value: "last_name", label: "Last name" },
  { value: "company_name", label: "Company" },
  { value: "job_title", label: "Job title" },
  { value: "city", label: "City" },
  { value: "region", label: "Region" },
  { value: "country", label: "Country (2-letter code)" },
  { value: "locale", label: "Language (for example en-IN)" },
];

export const WEEKDAYS = [
  { value: "mon", label: "Mon" },
  { value: "tue", label: "Tue" },
  { value: "wed", label: "Wed" },
  { value: "thu", label: "Thu" },
  { value: "fri", label: "Fri" },
  { value: "sat", label: "Sat" },
  { value: "sun", label: "Sun" },
];

export interface Outlet {
  /** The key on the node that holds the target: next, yes, no, timeout_next, else_next or branch:i. */
  key: string;
  label: string | null;
  target: string | null;
}

export function outlets(n: JourneyNode): Outlet[] {
  switch (n.type) {
    case "exit":
      return [];
    case "condition":
      return [
        { key: "yes", label: "Yes", target: n.yes },
        { key: "no", label: "No", target: n.no },
      ];
    case "split":
      return [
        ...n.branches.map((b, i) => ({ key: `branch:${i}`, label: b.label, target: b.next })),
        { key: "else_next", label: "Everyone else", target: n.else_next },
      ];
    case "wait_for_event":
      return [
        { key: "next", label: "It happened", target: n.next },
        { key: "timeout_next", label: "Timed out", target: n.timeout_next },
      ];
    default:
      return [{ key: "next", label: null, target: n.next }];
  }
}

/** The node with one outlet pointed elsewhere. */
export function setOutlet(n: JourneyNode, key: string, target: string | null): JourneyNode {
  if (key.startsWith("branch:") && n.type === "split") {
    const i = Number(key.slice(7));
    return { ...n, branches: n.branches.map((b, j) => (j === i ? { ...b, next: target } : b)) };
  }
  return { ...n, [key]: target } as JourneyNode;
}

function newId(d: JourneyDefinition, type: string) {
  const base = type.replace(/_/g, "-");
  for (let i = 1; ; i++) {
    const id = `${base}-${i}`;
    if (!d.nodes.some((n) => n.id === id)) return id;
  }
}

/** Everything a new step needs to be valid; null when a choice is missing (no tag yet, …). */
export interface Choices {
  templates: { id: string; name: string }[];
  senders: { id: string; label: string }[];
  tags: { id: string; name: string }[];
  lists: { id: string; name: string }[];
  segments: { id: string; name: string }[];
  forms: { id: string; name: string }[];
  campaigns: { id: string; name: string }[];
  /** Active team members who can be notified. */
  members: { id: string; name: string }[];
  /** "created_at" and the date and datetime custom fields, as date triggers name them. */
  dateFields: { id: string; name: string }[];
}

/** Why a step type cannot be added now, or null. */
export function missingFor(type: JourneyNodeType, c: Choices): string | null {
  if (type === "send_email" && !c.templates.length) return "Create an email template of this brand first";
  if (type === "send_email" && !c.senders.length) return "Add a sender address on a verified domain first";
  if ((type === "add_tag" || type === "remove_tag") && !c.tags.length) return "Create a tag first";
  if ((type === "add_to_list" || type === "remove_from_list") && !c.lists.length)
    return "Create a list first";
  if (type === "notify" && !c.members.length) return "No active team member to notify";
  return null;
}

export function defaultStep(
  d: JourneyDefinition,
  type: JourneyNodeType,
  c: Choices,
  next: string | null,
): JourneyNode {
  const id = newId(d, type);
  switch (type) {
    case "send_email":
      return {
        id,
        type,
        template_id: c.templates[0]!.id,
        sender_identity_id: c.senders[0]!.id,
        track_clicks: true,
        track_opens: false,
        next,
      };
    case "add_tag":
    case "remove_tag":
      return { id, type, tag_id: c.tags[0]!.id, next };
    case "add_to_list":
    case "remove_from_list":
      return { id, type, list_id: c.lists[0]!.id, next };
    case "set_lifecycle_stage":
      return { id, type, stage: "customer", next };
    case "update_field":
      return { id, type, field: "job_title", value: "", next };
    case "notify":
      return {
        id,
        type,
        member_ids: [c.members[0]!.id],
        subject: "Follow up with {{ contact.email }}",
        message: "",
        next,
      };
    case "wait":
      return { id, type, duration: { amount: 1, unit: "days" }, next };
    case "wait_until":
      return { id, type, time: "09:00", days: [], time_zone: "contact", next };
    case "wait_for_event":
      return {
        id,
        type,
        event: { type: "email_clicked", node_id: null },
        timeout: { amount: 2, unit: "days" },
        next,
        timeout_next: next,
      };
    case "condition":
      return { id, type, condition: { type: "marketable_email" }, yes: next, no: next };
    case "split":
      return {
        id,
        type,
        branches: [{ label: "Branch 1", condition: { type: "marketable_email" }, next }],
        else_next: next,
      };
    case "exit":
      return { id, type };
  }
}

/** Inserts a new step on an outlet (after = null: before the first step). */
export function insertStep(
  d: JourneyDefinition,
  after: { node: string; key: string } | null,
  type: JourneyNodeType,
  c: Choices,
): { def: JourneyDefinition; id: string } {
  const target = after
    ? (outlets(d.nodes.find((n) => n.id === after.node)!).find((o) => o.key === after.key)?.target ?? null)
    : d.start;
  const step = defaultStep(d, type, c, target);
  const nodes = d.nodes.map((n) => (after && n.id === after.node ? setOutlet(n, after.key, step.id) : n));
  return { def: { ...d, start: after ? d.start : step.id, nodes: [...nodes, step] }, id: step.id };
}

/** Removes a step; whatever led to it now leads where it led (its first outlet). */
export function removeStep(d: JourneyDefinition, id: string): JourneyDefinition {
  const gone = d.nodes.find((n) => n.id === id);
  if (!gone) return d;
  const then = outlets(gone)[0]?.target ?? null;
  const nodes = d.nodes
    .filter((n) => n.id !== id)
    .map((n) => outlets(n).reduce((acc, o) => (o.target === id ? setOutlet(acc, o.key, then) : acc), n));
  return { ...d, start: d.start === id ? then : d.start, nodes };
}

export interface Placed {
  node: JourneyNode;
  rank: number;
  column: number;
  reachable: boolean;
}

/**
 * Lays steps out in rows: a step's row is its longest path from the first step, so every link goes
 * down. Within a row, steps keep the order in which their predecessors' outlets reach them. Steps
 * nothing leads to come last, in a row of their own.
 */
export function layout(d: JourneyDefinition): { placed: Placed[]; rows: number; columns: number } {
  const byId = new Map(d.nodes.map((n) => [n.id, n]));
  const rank = new Map<string, number>();
  const order: string[] = [];
  // Longest path on a DAG; a loop (refused by validation) is cut by the visit limit.
  const visit = (id: string, r: number, depth: number) => {
    if (depth > 200 || !byId.has(id)) return;
    if (!rank.has(id)) order.push(id);
    if ((rank.get(id) ?? -1) >= r) return;
    rank.set(id, r);
    for (const o of outlets(byId.get(id)!)) if (o.target) visit(o.target, r + 1, depth + 1);
  };
  if (d.start) visit(d.start, 0, 0);
  const rows = rank.size ? Math.max(...rank.values()) + 1 : 0;
  const perRow = new Map<number, number>();
  const placed: Placed[] = [];
  for (const id of order) {
    const r = rank.get(id)!;
    const column = perRow.get(r) ?? 0;
    perRow.set(r, column + 1);
    placed.push({ node: byId.get(id)!, rank: r, column, reachable: true });
  }
  let loose = 0;
  for (const n of d.nodes)
    if (!rank.has(n.id)) placed.push({ node: n, rank: rows, column: loose++, reachable: false });
  const columns = Math.max(1, ...perRow.values(), loose);
  return { placed, rows: rows + (loose ? 1 : 0), columns };
}

/** A one-line description of a condition, for the canvas. */
export function describeCondition(c: JourneyCondition, names: (kind: string, id: string) => string): string {
  switch (c.type) {
    case "all":
    case "any":
      return c.conditions.map((x) => describeCondition(x, names)).join(c.type === "all" ? " and " : " or ");
    case "not":
      return `not (${describeCondition(c.condition, names)})`;
    case "lifecycle_stage":
      return `stage is ${c.in.join(" or ")}`;
    case "has_tag":
      return `has tag ${names("tag", c.tag_id)}`;
    case "in_list":
      return `in list ${names("list", c.list_id)}`;
    case "in_segment":
      return `in segment ${names("segment", c.segment_id)}`;
    case "clicked_email":
      return c.node_id ? `clicked ${c.node_id}` : "clicked an email of this journey";
    case "opened_email":
      return c.node_id ? `opened ${c.node_id}` : "opened an email of this journey";
    case "field":
      return `${c.field} ${c.op.replace(/_/g, " ")}${c.value ? ` "${c.value}"` : ""}`;
    case "marketable_email":
      return "may receive email marketing";
  }
}

export const durationText = (d: { amount: number; unit: string }) =>
  `${d.amount} ${d.amount === 1 ? d.unit.replace(/s$/, "") : d.unit}`;

/** What publishing would change, against the published version: in words, one line each. */
export function changes(published: JourneyDefinition | null, draft: JourneyDefinition): string[] {
  if (!published) return ["First version: contacts start entering when you publish."];
  const out: string[] = [];
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  if (!same(published.trigger, draft.trigger)) out.push("The trigger changes.");
  if (!same(published.entry, draft.entry)) out.push("The entry rule changes.");
  if (!same(published.goal, draft.goal))
    out.push(
      draft.goal ? (published.goal ? "The goal changes." : "A goal is added.") : "The goal is removed.",
    );
  if (!same(published.exit_when, draft.exit_when))
    out.push(
      draft.exit_when
        ? published.exit_when
          ? "The exit condition changes."
          : "An exit condition is added."
        : "The exit condition is removed.",
    );
  if (published.start !== draft.start) out.push(`The first step is now ${draft.start ?? "none"}.`);
  const before = new Map(published.nodes.map((n) => [n.id, n]));
  const after = new Map(draft.nodes.map((n) => [n.id, n]));
  // Published versions carry each email's content; drafts do not, so it is left out of the comparison.
  const strip = (n: JourneyNode) => {
    const { content: _c, ...rest } = n as JourneyNode & { content?: unknown };
    return rest;
  };
  for (const n of draft.nodes)
    if (!before.has(n.id)) out.push(`Added: ${n.label || stepLabel(n.type)} (${n.id}).`);
    else if (!same(strip(before.get(n.id)!), strip(n)))
      out.push(`Changed: ${n.label || stepLabel(n.type)} (${n.id}).`);
  for (const n of published.nodes)
    if (!after.has(n.id)) out.push(`Removed: ${n.label || stepLabel(n.type)} (${n.id}).`);
  const emails = draft.nodes.filter((n) => n.type === "send_email").length;
  if (emails)
    out.push(
      `Email content is copied from the templates as they are now (${emails} email${emails === 1 ? "" : "s"}).`,
    );
  return out.length ? out : ["No changes to the steps."];
}
