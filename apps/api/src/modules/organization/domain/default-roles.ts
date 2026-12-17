import { PERMISSIONS } from "./permission-catalogue.js";

/**
 * Default roles created for every organization (SECURITY.md §3). System roles cannot be edited or
 * deleted; organizations add custom roles for anything else.
 */
export type SystemRoleKey =
  "owner" | "admin" | "marketing_manager" | "campaign_manager" | "content_editor" | "analyst" | "viewer";

const ALL = PERMISSIONS.map((p) => p.code);
const READ = ALL.filter((c) => /\.read$/.test(c));
const ORG_ADMIN_ONLY = [
  "org.settings.manage",
  "org.members.manage",
  "org.roles.manage",
  "brands.manage",
  "developers.manage",
  "integrations.manage",
];

export interface SystemRole {
  key: SystemRoleKey;
  name: string;
  description: string;
  permissions: readonly string[];
  /** Owners and admins always have access to every brand. */
  allBrandsOnly: boolean;
}

export const SYSTEM_ROLES: readonly SystemRole[] = [
  {
    key: "owner",
    name: "Owner",
    description: "Everything, including ownership and deleting the organization.",
    permissions: ALL,
    allBrandsOnly: true,
  },
  {
    key: "admin",
    name: "Admin",
    description: "Everything except ownership and deleting the organization.",
    permissions: ALL,
    allBrandsOnly: true,
  },
  {
    key: "marketing_manager",
    name: "Marketing Manager",
    description: "All marketing work including sending, publishing, approvals and compliance.",
    permissions: ALL.filter((c) => !ORG_ADMIN_ONLY.includes(c)),
    allBrandsOnly: false,
  },
  {
    key: "campaign_manager",
    name: "Campaign Manager",
    description: "Builds and sends campaigns and journeys. Cannot approve or export.",
    permissions: [
      ...READ,
      "contacts.write",
      "contacts.import",
      "segments.write",
      "lists.write",
      "tags.write",
      "campaigns.write",
      "campaigns.send",
      "content.write",
      "assets.write",
      "journeys.write",
      "journeys.publish",
      "forms.write",
      "forms.publish",
      "pages.write",
      "pages.publish",
      "social.write",
      "social.publish",
    ].filter((c) => !["org.audit.read"].includes(c)),
    allBrandsOnly: false,
  },
  {
    key: "content_editor",
    name: "Content Editor",
    description: "Creates content, templates, files, forms and pages. Cannot send or publish.",
    permissions: [
      "content.read",
      "content.write",
      "assets.write",
      "brand_kit.manage",
      "forms.read",
      "forms.write",
      "pages.write",
      "social.read",
      "social.write",
      "campaigns.read",
      "journeys.read",
    ],
    allBrandsOnly: false,
  },
  {
    key: "analyst",
    name: "Analyst",
    description: "Reads everything and exports reports.",
    permissions: [...READ, "analytics.export"],
    allBrandsOnly: false,
  },
  {
    key: "viewer",
    name: "Viewer",
    description: "Read-only. No exports.",
    permissions: READ.filter((c) => c !== "org.audit.read"),
    allBrandsOnly: false,
  },
];

export function systemRole(key: string): SystemRole | undefined {
  return SYSTEM_ROLES.find((r) => r.key === key);
}
