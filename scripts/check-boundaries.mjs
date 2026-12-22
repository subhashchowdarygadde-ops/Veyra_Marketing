#!/usr/bin/env node
/**
 * Architecture checks that ESLint cannot express (docs/architecture/ARCHITECTURE.md §4):
 * 1. A module imports another module only through its index.ts (also covered by ESLint).
 * 2. A module's code does not query tables owned by another module (table ownership below).
 * 3. No import cycles between modules.
 * 4. Nothing imports other VEYRA applications (independent deployability).
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = new URL("..", import.meta.url).pathname;
const MODULES_DIR = join(ROOT, "apps/api/src/modules");

/** Which module owns which table. Shared kernel helpers (audit, outbox, jobs, idempotency) are exempt. */
const OWNERSHIP = {
  identity: ["users", "user_tokens", "mfa_factors", "sessions", "user_legal_acceptances"],
  organization: [
    "organizations",
    "brands",
    "roles",
    "role_permissions",
    "organization_members",
    "member_brands",
    "invitations",
    "invitation_brands",
    "organization_agreements",
    "organization_closures",
  ],
  platform: ["api_keys", "api_key_brands", "entitlements", "usage_counters", "files", "audit_logs"],
  audience: [
    "contacts",
    "contact_identifiers",
    "custom_field_definitions",
    "tags",
    "contact_tags",
    "lists",
    "list_memberships",
    "contact_views",
    "imports",
    "import_errors",
    "contact_merges",
    "exports",
  ],
  consent: ["subscription_topics", "consent_records", "contact_subscriptions", "suppressions"],
  segmentation: ["segments", "segment_versions", "segment_memberships", "segment_refreshes"],
  tracking: ["contact_events", "anonymous_profiles", "event_definitions", "tracking_sites"],
  forms: ["forms", "form_versions", "form_submissions", "double_opt_in_tokens"],
  content: [
    "email_templates",
    "saved_sections",
    "landing_pages",
    "landing_page_versions",
    "page_domains",
    "asset_folders",
    "assets",
    "landing_page_stats_daily",
    "landing_page_sources_daily",
    "landing_page_visitors",
  ],
  messaging: [
    "sending_domains",
    "sender_identities",
    "messages",
    "message_payloads",
    "message_events",
    "captured_emails",
    "text_templates",
    "captured_texts",
    "tracked_links",
    "link_clicks",
    "source_metrics",
    "sending_policies",
    "send_reputation_daily",
    "inbound_webhooks",
  ],
  campaigns: ["campaign_settings", "campaigns", "campaign_recipients", "campaign_reviews", "link_checks"],
  integrations: ["webhook_endpoints", "webhook_deliveries"],
  social: ["social_posts", "social_publications"],
  analytics: ["conversions"],
  journeys: ["journeys", "journey_versions", "journey_runs", "journey_run_steps", "journey_waits"],
};
/** Reads of another module's tables that are allowed, with the reason. */
const ALLOWED_READS = {
  organization: {
    users: "member and invitation lists show names and emails",
    files: "a brand kit's logo must be an uploaded image of the brand",
  },
  platform: {
    users: "audit log shows actor names",
    brands: "brand checks for files and API keys",
    organization_members: "usage counts members",
    organizations: "a closed organization's API keys stop working",
  },
  audience: {
    brands: "lists belong to a brand; archived brands take no new lists",
    segment_memberships: "contacts and exports can be filtered by segment",
    segments: "a segment filter checks that the caller may see the segment",
  },
  consent: {
    brands: "topics belong to a brand; archived brands take no new topics",
    contacts: "eligibility and the consent ledger need the contact's addresses",
    contact_identifiers: "a new suppression is linked to the contact that uses the address",
    organizations: "the preference centre shows the organization's name",
  },
  segmentation: {
    contacts: "rules are evaluated over contacts; members are shown with their names",
    contact_tags: "tag conditions",
    list_memberships: "list conditions",
    tags: "rules may only name existing tags",
    lists: "rules may only name lists of the segment's brand or shared ones",
    subscription_topics: "consent conditions may name a topic of the segment's brand or a shared one",
    custom_field_definitions: "custom field conditions are typed by their definition",
    organizations: "date conditions use the organization's time zone",
    brands: "segments belong to a brand; archived brands take no new segments",
  },
  tracking: {
    contacts: "projected events are recorded only for contacts that still exist",
  },
  messaging: {
    organizations:
      "quiet hours use the organization's time zone when the contact has none; a closed organization sends nothing",
    contacts: "quiet hours use the contact's time zone",
    brands: "text templates belong to an active brand; previews use its name",
    custom_field_definitions: "text templates may read the organization's custom fields",
  },
  campaigns: {
    lists: "the audience may only name lists of the campaign's brand or shared ones",
    segments: "the audience may only name segments of the campaign's brand or shared ones",
    list_memberships: "the audience is the members of the included lists",
    segment_memberships: "the audience is the members of the included segments",
    contacts: "recipients' addresses, and their names and fields to personalize each email",
    users: "the review trail shows reviewers' names",
    organizations: "contact-local sending reads the chosen time in the organization's time zone",
    messages: "A/B test results count each test group's delivered, opened and clicked emails",
  },
  journeys: {
    brands: "journeys belong to a brand; archived brands take no new journeys",
    contacts: "entry checks, conditions, personalization, and the contact's time zone for wait until",
    contact_tags: "has-tag conditions",
    list_memberships: "in-list conditions",
    segment_memberships: "in-segment conditions",
    tags: "a journey may only name existing tags",
    lists: "a journey may only name lists of its brand or shared ones",
    segments: "a journey may only name segments of its brand or shared ones",
    forms: "form triggers and waits may only name forms of the journey's brand",
    campaigns: "an email-clicked trigger may only name a campaign of the journey's brand",
    email_templates: "send steps name a template of the brand, whose content is copied in when publishing",
    messages: "clicked and opened conditions read the engagement of the emails the run sent",
    organizations: "wait until uses the organization's time zone when the contact has none",
    users: "the version list shows who published",
    custom_field_definitions: "date triggers may only name a date or datetime field",
  },
  analytics: {
    messages: "email performance counts marketing messages by period, day, campaign and journey",
    message_events: "unsubscribes are counted from the messages they came through",
    campaigns: "reports name the campaigns",
    journeys: "reports name the journeys",
    contacts: "health compares contacts with an email address to those who may be emailed",
    sending_domains: "health checks that sending domains are verified",
    organizations: "days are counted in the organization's time zone",
    contact_identifiers: "a conversion finds its contact by email or external id",
  },
  social: {
    brands: "posts belong to a brand; archived brands take no new posts",
    files: "a post's media must be uploaded images of its brand",
    organizations: "a closed organization publishes nothing",
  },
  integrations: {
    outbox_events: "webhooks deliver the organization's domain events from the outbox",
  },
  home: {
    contacts: "the KPI strip counts the audience and new contacts",
    messages: "the KPI strip counts campaign and journey emails, deliveries and clicks",
    campaigns: "needs-attention items and upcoming campaigns",
    brands: "upcoming campaigns show their brand",
    sending_domains: "needs-attention items for domains that are not verified",
    imports: "needs-attention items for failed imports",
    webhook_endpoints: "needs-attention items for failing or switched-off webhooks",
    journeys: "needs-attention items for journeys with failed contacts",
    journey_runs: "needs-attention items for journeys with failed contacts",
  },
  content: {
    brands: "templates belong to a brand and are rendered with its kit, footer and address",
    organizations: "the organization's name is a personalization variable",
    files: "images in emails must be uploaded images of the brand",
    custom_field_definitions: "custom fields are personalization variables",
    forms: "a landing page shows published forms of its brand, by their public key",
    users: "a landing page's versions show who published them",
    form_submissions: "a landing page's report counts the submissions sent on it",
    // (brands and files above also serve the asset library: brand logos are usages, files are assets)
  },
  forms: {
    brands: "forms belong to a brand; archived brands take no new forms and serve none",
    contacts: "a submission reads the contact's addresses and country for consent and double opt-in",
    lists: "a form may only add people to lists of its brand or shared ones",
    tags: "a form may only apply existing tags",
    subscription_topics: "consent boxes may name a topic of the form's brand and channel",
    custom_field_definitions: "answers saved to custom fields are typed by their definition",
  },
};

function walk(dir) {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory()
      ? walk(p)
      : p.endsWith(".ts") || p.endsWith(".tsx") || p.endsWith(".mjs")
        ? [p]
        : [];
  });
}

const problems = [];
const owner = Object.fromEntries(Object.entries(OWNERSHIP).flatMap(([m, ts]) => ts.map((t) => [t, m])));
const deps = new Map();

for (const mod of readdirSync(MODULES_DIR)) {
  deps.set(mod, new Set());
  for (const file of walk(join(MODULES_DIR, mod))) {
    const src = readFileSync(file, "utf8");
    const rel = relative(ROOT, file);
    for (const m of src.matchAll(/from\s+["'](\.\.\/\.\.\/([a-z-]+)\/[^"']*)["']/g)) {
      const target = m[2];
      if (target === mod) continue;
      deps.get(mod).add(target);
      if (!/^\.\.\/\.\.\/[a-z-]+\/index\.js$/.test(m[1]))
        problems.push(`${rel}: imports ${m[1]} (use the module's index.ts)`);
    }
    for (const m of src.matchAll(
      /(?:selectFrom|insertInto|updateTable|deleteFrom|innerJoin|leftJoin)\(\s*["']([a-z_]+)/g,
    )) {
      const table = m[1];
      const tableOwner = owner[table];
      if (!tableOwner || tableOwner === mod) continue;
      const writes = !/^(selectFrom|innerJoin|leftJoin)/.test(m[0]);
      if (writes || !ALLOWED_READS[mod]?.[table])
        problems.push(`${rel}: ${writes ? "writes" : "reads"} ${table}, owned by ${tableOwner}`);
    }
  }
}

// Cycles between modules.
const visiting = new Set();
const done = new Set();
function visit(m, path) {
  if (visiting.has(m)) problems.push(`import cycle: ${[...path, m].join(" -> ")}`);
  if (visiting.has(m) || done.has(m)) return;
  visiting.add(m);
  for (const d of deps.get(m) ?? []) visit(d, [...path, m]);
  visiting.delete(m);
  done.add(m);
}
for (const m of deps.keys()) visit(m, []);

// Other VEYRA applications.
for (const dir of ["apps", "packages", "database"]) {
  for (const file of walk(join(ROOT, dir)).filter(
    (f) => !f.includes("node_modules") && !f.includes("/.next/") && !f.includes("/dist/"),
  )) {
    if (/from\s+["'](@veyra-(sales|desk)\/|[^"']*veyra[-_](sales|desk)\/)/i.test(readFileSync(file, "utf8")))
      problems.push(`${relative(ROOT, file)}: imports another VEYRA application`);
  }
}

if (problems.length) {
  console.error(`Module boundary check failed:\n  ${problems.join("\n  ")}`);
  process.exit(1);
}
console.log(`Module boundaries OK (${deps.size} modules).`);
