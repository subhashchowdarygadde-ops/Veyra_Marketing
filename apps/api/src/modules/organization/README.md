# organization

**Responsibility.** Organizations (tenants) and onboarding, brands (ADR-0012), members and their brand access, invitations, roles and permissions, and the tenant context of signed-in members.

| Layer | Files |
|---|---|
| Domain | `domain/permission-catalogue.ts`, `domain/default-roles.ts` (7 system roles), `domain/naming.ts` (slugs, ISO/BCP 47 checks) |
| Application | `organization-service.ts` (onboarding), `brand-service.ts`, `member-service.ts`, `invitation-service.ts`, `role-service.ts`, `access-service.ts` (tenant context), `ports.ts` (`PlanLimits`) |
| Presentation | `presentation/routes.ts` (`/organizations`, `/organization`, `/session/organization`, `/me/organizations`, `/brands`, `/members`, `/invitations`, `/roles`, `/permissions`) |
| Tests | `apps/api/test/organization.test.ts`, `brand-isolation.test.ts`, `tenant-isolation.test.ts` |

**Owns tables:** `organizations`, `brands`, `roles`, `role_permissions`, `organization_members`, `member_brands`, `invitations`, `invitation_brands`. Reads `users` for member lists.

**Onboarding** creates, in one transaction: the organization (country, locale, time zone and currency are required, never defaulted), plan entitlements (through `PlanLimits`), the **default brand** (same name), the system roles, the creator as Owner with all-brand access, audit entries and the `organization.created` / `brand.created` events.

**Brand rules.** Owners and Admins always have all brands. Creating, archiving, restoring or switching the default brand, inviting people, changing members and creating API keys need all-brand access. The default brand cannot be archived. A brand the caller cannot access answers `404`, like an object of another organization.

**Events:** `organization.created`, `organization.member_added`, `brand.created`, `brand.archived`.

Known limitations (Phase 1): teams and approval flows are planned; organization deletion (PLT-10) is planned; an org policy that requires MFA is planned; invitations cannot be resent (revoke and invite again).
