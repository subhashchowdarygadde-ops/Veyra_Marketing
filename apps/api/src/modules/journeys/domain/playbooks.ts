import type { Condition, Definition, Node } from "./definition.js";

/**
 * Journey playbooks: five starting points (welcome, lead nurture, e-book follow-up, re-engagement,
 * webinar). Creating a journey from one writes its emails as new templates of the brand, with
 * starter copy to rewrite, and a draft that uses them. Nothing is published or sent: the draft
 * goes through the usual validation, test and publish.
 */

/** What a playbook needs the person to choose. */
export type PlaybookNeed = "form" | "segment" | "tag";

export interface PlaybookEmail {
  key: string;
  name: string;
  subject: string;
  preheader: string;
  heading: string;
  html: string;
}

export interface PlaybookRefs {
  emails: Record<string, string>;
  sender: string;
  form?: string;
  segment?: string;
  tag?: string;
  /** The member who created the journey, notified where the playbook has a notification; none for API keys. */
  member: string | null;
}

export interface Playbook {
  key: string;
  name: string;
  description: string;
  needs: PlaybookNeed[];
  emails: PlaybookEmail[];
  build(r: PlaybookRefs): Definition;
}

const p = (...lines: string[]) => lines.map((l) => `<p>${l}</p>`).join("");
const hi = 'Hi {{ contact.first_name | default: "there" }},';
const days = (amount: number) => ({ amount, unit: "days" as const });

const email = (id: string, r: PlaybookRefs, key: string, next: string | null, opens = false): Node => ({
  id,
  type: "send_email",
  template_id: r.emails[key]!,
  sender_identity_id: r.sender,
  track_clicks: true,
  track_opens: opens,
  next,
});
const wait = (id: string, n: number, next: string | null): Node => ({
  id,
  type: "wait",
  duration: days(n),
  next,
});
const clicked = (node: string | null): Condition => ({ type: "clicked_email", node_id: node });

function definition(d: Pick<Definition, "trigger" | "entry" | "goal" | "start" | "nodes">): Definition {
  return { schema_version: 1, exit_when: null, ...d };
}

/** Drops notification steps when nobody can be named (an API key created the journey). */
function withoutNotify(nodes: Node[], member: string | null): Node[] {
  if (member) return nodes;
  const gone = new Map(
    nodes.filter((n) => n.type === "notify").map((n) => [n.id, (n as { next: string | null }).next]),
  );
  return nodes
    .filter((n) => n.type !== "notify")
    .map((n) => ("next" in n && n.next && gone.has(n.next) ? { ...n, next: gone.get(n.next)! } : n));
}

export const PLAYBOOKS: Playbook[] = [
  {
    key: "welcome",
    name: "Welcome series",
    description:
      "Welcomes each new contact, then after two days sends tips to those who opened or clicked and a reminder to those who did not.",
    needs: [],
    emails: [
      {
        key: "welcome",
        name: "Welcome",
        subject: "Welcome, {{ contact.first_name | default: 'friend' }}",
        preheader: "Here is what to expect from us",
        heading: "Welcome aboard",
        html: p(
          hi,
          "Thanks for joining us. Here is what you can expect from us, and how to get the most out of it.",
        ),
      },
      {
        key: "tips",
        name: "Tips",
        subject: "Three tips to get started",
        preheader: "A few things our favourite customers do first",
        heading: "Three tips to get started",
        html: p(
          hi,
          "Here are three things that help most people get started. Replace this with your own tips.",
        ),
      },
      {
        key: "missed",
        name: "In case you missed it",
        subject: "In case you missed it",
        preheader: "Your welcome, once more",
        heading: "In case you missed it",
        html: p(hi, "We sent you a welcome a couple of days ago. Here is the short version."),
      },
    ],
    build: (r) =>
      definition({
        trigger: { type: "contact_created" },
        entry: { mode: "once", period_days: null },
        goal: null,
        start: "welcome",
        nodes: [
          email("welcome", r, "welcome", "wait-2d", true),
          wait("wait-2d", 2, "engaged"),
          {
            id: "engaged",
            type: "condition",
            label: "Opened or clicked?",
            condition: {
              type: "any",
              conditions: [clicked("welcome"), { type: "opened_email", node_id: "welcome" }],
            },
            yes: "tips",
            no: "missed",
          },
          email("tips", r, "tips", null),
          email("missed", r, "missed", null),
        ],
      }),
  },
  {
    key: "lead_nurture",
    name: "Lead nurture",
    description:
      "When a contact becomes a lead, sends three emails over nine days; leads who click are marked marketing qualified and you are told.",
    needs: [],
    emails: [
      {
        key: "value",
        name: "Why it matters",
        subject: "The problem we solve",
        preheader: "And why it matters to teams like yours",
        heading: "The problem we solve",
        html: p(hi, "Describe the problem your product solves and why it matters."),
      },
      {
        key: "proof",
        name: "Customer story",
        subject: "How one customer did it",
        preheader: "A short customer story",
        heading: "How one customer did it",
        html: p(hi, "Tell a short story of a customer like them, with a result they care about."),
      },
      {
        key: "offer",
        name: "Next step",
        subject: "Ready for a conversation?",
        preheader: "Talk to us when it suits you",
        heading: "Ready for a conversation?",
        html: p(hi, "Invite them to the next step: a call, a demo or a trial."),
      },
    ],
    build: (r) =>
      definition({
        trigger: { type: "lifecycle_stage_changed", to: "lead" },
        entry: { mode: "once", period_days: null },
        goal: { type: "lifecycle_stage", in: ["sales_qualified", "opportunity", "customer"] },
        start: "value",
        nodes: withoutNotify(
          [
            email("value", r, "value", "wait-3d"),
            wait("wait-3d", 3, "proof"),
            email("proof", r, "proof", "wait-4d"),
            wait("wait-4d", 4, "offer"),
            email("offer", r, "offer", "wait-2d"),
            wait("wait-2d", 2, "clicked"),
            {
              id: "clicked",
              type: "condition",
              label: "Clicked any?",
              condition: clicked(null),
              yes: "mql",
              no: null,
            },
            { id: "mql", type: "set_lifecycle_stage", stage: "marketing_qualified", next: "tell" },
            {
              id: "tell",
              type: "notify",
              member_ids: r.member ? [r.member] : [],
              subject: "New marketing-qualified lead: {{ contact.email }}",
              message:
                "{{ contact.first_name }} {{ contact.last_name }} ({{ contact.company_name }}) clicked in {{ journey.name }}.",
              next: null,
            },
          ],
          r.member,
        ),
      }),
  },
  {
    key: "ebook",
    name: "E-book follow-up",
    description:
      "When the e-book form is submitted: tags the contact, sends the e-book, and two days later follows up depending on whether they clicked; stops when they become a customer.",
    needs: ["form", "tag"],
    emails: [
      {
        key: "deliver",
        name: "Your e-book",
        subject: "Your e-book is here",
        preheader: "Download it now",
        heading: "Your e-book is here",
        html: p(hi, "Thanks for your interest. Add the link to your e-book here."),
      },
      {
        key: "more",
        name: "More like this",
        subject: "More like the e-book you downloaded",
        preheader: "Related reading",
        heading: "If you liked the e-book",
        html: p(hi, "Since you read the e-book, here are related articles and resources."),
      },
      {
        key: "nudge",
        name: "Did you get it?",
        subject: "Did you get your e-book?",
        preheader: "Here is the link again",
        heading: "Did you get your e-book?",
        html: p(hi, "In case it got lost, here is the link to your e-book again."),
      },
      {
        key: "offer",
        name: "Talk to us",
        subject: "Want help putting it into practice?",
        preheader: "Talk to us",
        heading: "Want help putting it into practice?",
        html: p(hi, "Offer the next step for readers who want help."),
      },
    ],
    build: (r) =>
      definition({
        trigger: { type: "form_submitted", form_id: r.form! },
        entry: { mode: "once_per_period", period_days: 30 },
        goal: { type: "lifecycle_stage", in: ["customer"] },
        start: "tag",
        nodes: [
          { id: "tag", type: "add_tag", tag_id: r.tag!, next: "deliver" },
          email("deliver", r, "deliver", "wait-2d"),
          wait("wait-2d", 2, "clicked"),
          {
            id: "clicked",
            type: "condition",
            label: "Clicked the e-book?",
            condition: clicked("deliver"),
            yes: "more",
            no: "nudge",
          },
          email("more", r, "more", "wait-3d"),
          email("nudge", r, "nudge", "wait-3d"),
          wait("wait-3d", 3, "offer"),
          email("offer", r, "offer", null),
        ],
      }),
  },
  {
    key: "reengagement",
    name: "Re-engagement",
    description:
      "When a contact enters a segment of inactive people, asks whether they still want to hear from you; those who do not click get one last email.",
    needs: ["segment"],
    emails: [
      {
        key: "miss",
        name: "We miss you",
        subject: "We miss you",
        preheader: "Is this still useful to you?",
        heading: "We miss you",
        html: p(hi, "We have not seen you for a while. Here is what is new since your last visit."),
      },
      {
        key: "last",
        name: "Last chance",
        subject: "Should we keep in touch?",
        preheader: "Tell us what you would like",
        heading: "Should we keep in touch?",
        html: p(
          hi,
          "If you would rather hear from us less, you can change your preferences with the link below.",
        ),
      },
    ],
    build: (r) =>
      definition({
        trigger: { type: "segment_entered", segment_id: r.segment! },
        entry: { mode: "once_per_period", period_days: 90 },
        goal: null,
        start: "miss",
        nodes: [
          email("miss", r, "miss", "wait-click"),
          {
            id: "wait-click",
            type: "wait_for_event",
            event: { type: "email_clicked", node_id: "miss" },
            timeout: days(7),
            next: null,
            timeout_next: "last",
          },
          email("last", r, "last", null),
        ],
      }),
  },
  {
    key: "webinar",
    name: "Webinar",
    description:
      "When the registration form is submitted: confirms the registration, tells you, reminds the contact the next day and follows up two days later.",
    needs: ["form"],
    emails: [
      {
        key: "confirm",
        name: "You're registered",
        subject: "You're registered",
        preheader: "The details of the webinar",
        heading: "You're registered",
        html: p(hi, "Thanks for registering. Add the date, time and joining link here."),
      },
      {
        key: "reminder",
        name: "Reminder",
        subject: "Reminder: see you soon",
        preheader: "The joining link once more",
        heading: "See you soon",
        html: p(hi, "A reminder that the webinar is coming up. Here is the joining link again."),
      },
      {
        key: "followup",
        name: "Thanks for joining",
        subject: "The recording and slides",
        preheader: "In case you want to watch it again",
        heading: "Thanks for your interest",
        html: p(hi, "Here are the recording and the slides."),
      },
    ],
    build: (r) =>
      definition({
        trigger: { type: "form_submitted", form_id: r.form! },
        entry: { mode: "every_time", period_days: null },
        goal: null,
        start: "confirm",
        nodes: withoutNotify(
          [
            email("confirm", r, "confirm", "tell"),
            {
              id: "tell",
              type: "notify",
              member_ids: r.member ? [r.member] : [],
              subject: "New webinar registration: {{ contact.email }}",
              message:
                "{{ contact.first_name }} {{ contact.last_name }} registered through {{ journey.name }}.",
              next: "wait-1d",
            },
            wait("wait-1d", 1, "reminder"),
            email("reminder", r, "reminder", "wait-2d"),
            wait("wait-2d", 2, "followup"),
            email("followup", r, "followup", null),
          ],
          r.member,
        ),
      }),
  },
];

export const playbook = (key: string) => PLAYBOOKS.find((p) => p.key === key);
