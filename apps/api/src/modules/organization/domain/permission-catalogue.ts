/**
 * Permission catalogue (SECURITY.md §3). Codes are module.action. Permissions for modules that are
 * not built yet are listed so roles are complete from day one; `available` says whether anything in
 * the product checks them yet, and the UI shows the others as "Planned".
 */
export interface PermissionDef {
  code: string;
  group: string;
  label: string;
  available: boolean;
}

const p = (code: string, group: string, label: string, available = false): PermissionDef => ({
  code,
  group,
  label,
  available,
});

export const PERMISSIONS: readonly PermissionDef[] = [
  // Organization and platform (Phase 1)
  p("org.settings.manage", "Organization", "Edit organization settings", true),
  p("org.members.manage", "Organization", "Invite and manage members", true),
  p("org.roles.manage", "Organization", "Create and edit roles", true),
  p("org.audit.read", "Organization", "View the audit log", true),
  p("org.usage.read", "Organization", "View plan and usage", true),
  p("brands.manage", "Brands", "Create and edit brands", true),
  p("developers.manage", "Developers", "Manage API keys and webhooks", true),
  p("events.track", "Developers", "Send events and identify visitors with the tracking API", true),
  p("conversions.write", "Developers", "Record conversions and revenue from other systems", true),
  p("assets.write", "Content", "Upload and manage files", true),
  p("content.read", "Content", "View content and files", true),
  // Audience (Phase 2). Segments and forms become available in later slices.
  p("contacts.read", "Contacts", "View contacts", true),
  p("contacts.write", "Contacts", "Create and edit contacts", true),
  p("contacts.import", "Contacts", "Import contacts", true),
  p("contacts.export", "Contacts", "Export contacts", true),
  p("contacts.delete", "Contacts", "Delete contacts", true),
  p("contacts.merge", "Contacts", "Merge duplicate contacts", true),
  p("contact_fields.manage", "Contacts", "Manage custom contact fields", true),
  p("segments.read", "Segments and lists", "View segments and lists", true),
  p("segments.write", "Segments and lists", "Create and edit segments", true),
  p("lists.write", "Segments and lists", "Create and edit lists", true),
  p("tags.write", "Segments and lists", "Manage tags", true),
  p("compliance.manage", "Compliance", "Manage consent, suppression and data requests", true),
  p("forms.read", "Forms and pages", "View forms and their submissions", true),
  p("forms.write", "Forms and pages", "Create and edit forms", true),
  p("forms.publish", "Forms and pages", "Publish forms", true),
  // Campaigns, content, journeys (Phases 3–4)
  p("campaigns.read", "Campaigns", "View campaigns", true),
  p("campaigns.write", "Campaigns", "Create and edit campaigns", true),
  p("campaigns.send", "Campaigns", "Schedule and send campaigns", true),
  p("campaigns.approve", "Campaigns", "Approve campaigns", true),
  p("content.write", "Content", "Create and edit email templates and saved sections", true),
  p("brand_kit.manage", "Content", "Manage brand kits", true),
  p("journeys.read", "Journeys", "View journeys", true),
  p("journeys.write", "Journeys", "Create and edit journeys", true),
  p("journeys.publish", "Journeys", "Publish journeys", true),
  p("channels.manage", "Channels", "Manage sending domains, sender addresses and the message log", true),
  p("analytics.read", "Analytics", "View reports", true),
  p("analytics.export", "Analytics", "Export reports"),
  // Later phases
  p("pages.write", "Forms and pages", "Create and edit landing pages"),
  p("pages.publish", "Forms and pages", "Publish landing pages"),
  p("social.read", "Social", "View social posts", true),
  p("social.write", "Social", "Create and edit social posts", true),
  p("social.publish", "Social", "Publish social posts", true),
  p("social.accounts.manage", "Social", "Connect social accounts"),
  p("integrations.manage", "Developers", "Manage integrations"),
];

export const PERMISSION_CODES: ReadonlySet<string> = new Set(PERMISSIONS.map((x) => x.code));

export function isKnownPermission(code: string): boolean {
  return PERMISSION_CODES.has(code);
}
