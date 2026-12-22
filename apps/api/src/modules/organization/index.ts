/**
 * organization module: organizations (tenants), onboarding with a default brand, brands, members and
 * their brand access, invitations, roles and permissions, and the tenant context of members.
 * Public interface for other modules and the composition root. See README.md.
 */
export { AccessService, type Membership } from "./application/access-service.js";
export {
  OrganizationService,
  type OrganizationInput,
  type OnboardingOptions,
} from "./application/organization-service.js";
export { BrandService, type BrandInput } from "./application/brand-service.js";
export { MemberService, type BrandAccessInput } from "./application/member-service.js";
export { InvitationService, type InvitationConfig } from "./application/invitation-service.js";
export { RoleService } from "./application/role-service.js";
export {
  ClosureService,
  CLOSURE_GRACE_DAYS,
  type ClosureView,
  type OrganizationFilePurge,
} from "./application/closure-service.js";
export type { PlanLimits } from "./application/ports.js";
export { PERMISSIONS, isKnownPermission } from "./domain/permission-catalogue.js";
export { SYSTEM_ROLES } from "./domain/default-roles.js";
export { organizationRoutes, type OrganizationServices } from "./presentation/routes.js";
