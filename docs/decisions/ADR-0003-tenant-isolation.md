# ADR-0003: Tenant isolation

Status: **Accepted** (17 Dec 2026, product owner: D-03)

**Context.** Multi-tenant SaaS with high-value personal data (contact lists). The brief requires isolation at data, job, file, cache, webhook and export levels [§27]. VEYRA Sales uses organization = tenant with forced RLS and `SET LOCAL app.org_id`.

**Decision.**
1. **Organization is the tenant** (`organization_id uuid not null` on every tenant table, first column of most indexes). No workspace layer in v1; *brands* cover multi-brand needs and brand-scoped objects carry a non-null `brand_id` so workspace separation can be added later ([ADR-0012](ADR-0012-brands-now-workspaces-later.md)).
2. **Two enforcement layers:** application authorization (principal → membership → permission) *and* PostgreSQL `FORCE ROW LEVEL SECURITY` with policy `organization_id = app_current_org()` on every tenant table. The app DB role cannot bypass RLS; migrations run as owner; a separate `BYPASSRLS` role exists only for backups and ops tooling.
3. Every request and every job runs in `withTenant(orgId)`. Jobs carry `organization_id` in their payload and the worker refuses jobs without it (except platform-level tasks that explicitly iterate orgs).
4. Ids are UUIDv7; cross-org access returns **404**, never 403, to avoid id probing.
5. Files: S3 keys prefixed `org/{org_id}/…`; downloads only via short-lived presigned URLs issued after an authorization check.
6. Caches (if added) key by `org_id`. Webhook subscriptions and provider webhooks resolve the org from our own lookup table (provider message id → org), never from the payload.
7. Public runtime endpoints (form submit, track, click) resolve the org from a signed token or public key, never from a client-supplied org id.

**Tests.** DB tests prove every tenant table has RLS enabled and forced (catalogue query); API tests enumerate the route table and attempt cross-org access for each resource; worker tests run jobs with the wrong org context and expect no rows.
