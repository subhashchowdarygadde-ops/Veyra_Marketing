/** Primary navigation (INFORMATION_ARCHITECTURE.md §2). Modules not built yet show a Planned page. */
export interface ModuleDef {
  slug: string;
  label: string;
  /** Roadmap phase that delivers it; null when available now. */
  phase: string | null;
  summary: string;
}

export const MODULES: ModuleDef[] = [
  { slug: "home", label: "Home", phase: null, summary: "" },
  {
    slug: "audience",
    label: "Audience",
    phase: null,
    summary: "Contacts, segments, lists, tags, consent and suppression.",
  },
  {
    slug: "campaigns",
    label: "Campaigns",
    phase: null,
    summary: "Email campaigns with readiness checks, scheduling and reports.",
  },
  {
    slug: "journeys",
    label: "Journeys",
    phase: null,
    summary: "Automated, multi-step journeys triggered by behaviour and data.",
  },
  {
    slug: "content",
    label: "Content",
    phase: null,
    summary: "Email templates, saved blocks, assets and brand kits.",
  },
  {
    slug: "forms-pages",
    label: "Forms & Pages",
    phase: null,
    summary: "Sign-up forms, their submissions, and landing pages.",
  },
  {
    slug: "social",
    label: "Social",
    phase: null,
    summary: "Plan, review and approve social posts on a calendar.",
  },
  {
    slug: "analytics",
    label: "Analytics",
    phase: null,
    summary: "Email performance across campaigns and journeys, and marketing health.",
  },
];

export const SETTINGS = [
  { slug: "organization", label: "Organization" },
  { slug: "brands", label: "Brands" },
  { slug: "members", label: "Members" },
  { slug: "roles", label: "Roles" },
  { slug: "api-keys", label: "API keys" },
  { slug: "webhooks", label: "Webhooks" },
  { slug: "website-tracking", label: "Website tracking" },
  { slug: "contact-fields", label: "Contact fields" },
  { slug: "subscription-topics", label: "Subscription topics" },
  { slug: "channels", label: "Channels" },
  { slug: "sending-domains", label: "Sending domains" },
  { slug: "senders", label: "Sender addresses" },
  { slug: "sending-policy", label: "Sending policy" },
  { slug: "campaigns", label: "Campaign approvals" },
  { slug: "messages", label: "Message log" },
  { slug: "usage", label: "Plan & usage" },
  { slug: "audit-log", label: "Audit log" },
  { slug: "security", label: "Your account" },
];

/** Sections of the Audience module. */
export const AUDIENCE = [
  { slug: "contacts", label: "Contacts" },
  { slug: "segments", label: "Segments" },
  { slug: "lists", label: "Lists" },
  { slug: "tags", label: "Tags" },
  { slug: "imports", label: "Imports" },
  { slug: "exports", label: "Exports" },
  { slug: "suppressions", label: "Suppressions" },
];

/** Sections of the Content module. */
export const CONTENT = [
  { slug: "templates", label: "Email templates" },
  { slug: "saved-sections", label: "Saved sections" },
  { slug: "assets", label: "Assets" },
  { slug: "brand-kits", label: "Brand kits" },
  { slug: "text-messages", label: "SMS and WhatsApp" },
  { slug: "test-inbox", label: "Test inbox" },
];
