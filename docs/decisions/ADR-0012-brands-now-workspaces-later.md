# ADR-0012: Brands now, workspaces later

Status: **Accepted** (17 Dec 2026, product owner: D-03)

**Context.** The brief lists `workspaces` among candidate entities [§26]. Agencies and multi-brand companies need separation of sender, visual identity, footers and sometimes content. A second scoping layer under the organization would touch every query, URL, permission and cache key. The product owner chose: no workspaces in v1, *Brands* for multi-brand businesses, and a data model that can add workspace separation later if it is genuinely needed.

**Decision.**

1. **Organization stays the only tenant boundary** (RLS, billing, users, audience). Contacts, consent and suppression are organization-wide: one person is one contact, whichever brand writes to them.
2. **Brand** (`brands`) is an organization-owned object that groups: brand kit (logo, colours, fonts), sender identities and sending domains, footer postal address and legal text, default preference-centre look and subscription topics, tracking domain (P1), social accounts (P1). Every org gets a default brand at creation; single-brand orgs never see brand choosers.
3. **Brand-scoped objects carry `brand_id` (not null, FK, defaulted to the org's default brand):** campaigns, journeys, content documents (templates, saved blocks), forms, landing pages, sender identities, sending domains, subscription topics, social accounts, assets (nullable = shared across brands). Lists and segments carry an optional `brand_id` (null = shared).
4. **Brand isolation (product owner, 17 Dec 2026: "brand-level data, campaigns, assets, templates and configurations must remain properly isolated").** Enforced in three layers:
   - **Database integrity:** every brand-scoped table has a composite foreign key `(organization_id, brand_id) → brands(organization_id, id)`, and every reference *between* brand-scoped objects (campaign → template, campaign → sender identity, sender identity → sending domain, form → landing page, asset → folder…) is a composite foreign key including `brand_id`, so a brand-A campaign physically cannot point at a brand-B template or sender. Brand-shared objects (null `brand_id`: shared lists, segments, assets) are the only allowed cross-brand references.
   - **Access:** each membership has brand access: *all brands* (default for Owner/Admin and for orgs with one brand) or an explicit list (`membership_brands`). Application services filter brand-scoped reads and refuse writes outside the member's brands, returning 404 for objects in a brand the member cannot access, exactly like cross-org access. API keys can likewise be limited to brands.
   - **Configuration:** sender identities, sending domains, brand kit, footer and legal text, subscription topics and tracking domain are resolved from the object's own brand at render and send time, never from a "current brand" in the UI session.
   Organization RLS remains the hard tenant boundary; brand rules are enforced in the application scope helper and by the composite foreign keys.
5. Brand appears in filters, list columns and reports (campaign and journey analytics can be grouped by brand).

**Workspace extension path (if later required).** Because brand-scoped objects already carry a non-null scope id and all access goes through module repositories:
- Introduce `workspaces`; either promote brands into workspaces (one-to-one, `workspace_id = brand_id` mapping) or add `workspace_id` with a backfill to a default workspace per org.
- Add the scope to repository filters (central query helpers) and to the permission scope `brand`/`workspace`, which is already reserved.
- Add a second RLS predicate only if hard isolation between workspaces is required; organization RLS stays.
- URLs already allow an optional scope prefix (`/o/{org_slug}/…`); a workspace segment can be appended without breaking existing links.
- Contacts stay org-wide unless a customer needs fully separate audiences, which would be the point to use a separate organization instead.

**Consequences.** Phase 1 creates `brands`, the default brand during onboarding (same transaction as the organization), brand management (create, rename, archive; the default brand cannot be archived), `membership_brands` and the shared brand-scope helper with tests; Phase 3 makes sender identities, domains and campaigns brand-aware; Phase 5–6 extend to pages, assets and social accounts. Tests assert: every brand-scoped table has a non-null `brand_id` and a composite FK to `brands`; cross-brand references are rejected by the database; a member limited to brand A gets 404 for brand-B objects on every brand-scoped route; switching brand never crosses organizations.
