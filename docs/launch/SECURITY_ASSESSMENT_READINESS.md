# Security Assessment Readiness

Last updated: 2026-12-21.

> Everything below is **internal testing by the development team**. It is not an independent security assessment or certification. An external penetration test (R-01) has not been done.

## 1. Internal checks run

| Check | Result | Date |
|---|---|---|
| Internal security review 1 | Findings fixed; see [SECURITY_REVIEW_2026-12.md](../security/SECURITY_REVIEW_2026-12.md) | 2026-12 |
| Internal security review 2 (key rotation, webhooks, A/B tests, conversions) | F-6, F-7, F-8 fixed; see [SECURITY_REVIEW_2026-12b.md](../security/SECURITY_REVIEW_2026-12b.md) | 2026-12 |
| Dependency audit (`pnpm audit`) | 10 moderate advisories, all transitive (`css-what`, `minimatch`, `glob` under MJML and build tools). **Fixed** with pnpm overrides to the patched versions. No critical or high. After the fix: "No known vulnerabilities found". | 2026-12-21 |
| Dependency audit, second run | A new **high** advisory for `parse5` (GHSA-wp8c-jm64-5g84, denial of service; under MJML's cheerio) appeared on 2026-12-22 and failed CI's `pnpm audit --audit-level high`. **Fixed** with an override to parse5 8.1.1; MJML rendering, email and landing-page tests pass. | 2026-12-22 |
| Code pattern scan (`eval`, `new Function`, `child_process`, raw SQL, `dangerouslySetInnerHTML`, `innerHTML`) | 4 hits, all reviewed: landing-page HTML is sanitised by the API at publish; the email editor's text field sets only cleaned text; two `sql.lit` calls pass fixed constants for statement timeouts. No change needed. | 2026-12-21 |
| Tenant isolation test (every tenant table forces row-level security; definer functions locked down) | Passes in CI | every PR |
| Cross-tenant API tests (brand isolation, organization isolation) | Pass in CI | every PR |
| Error reports carry no passwords, tokens, cookies, bodies or emails | Tested (`error-reporting.test.ts`) | 2026-12-21 |

Critical and high findings open: **none known**. Moderate and low items are tracked in the review documents.

## 2. Pack for the external assessor (R-01)

- **Scope:** web app, public API (`/api/v1`, OpenAPI in [API_DOCUMENTATION.md](../api/API_DOCUMENTATION.md)), public endpoints (forms, landing pages, unsubscribe, tracking, SNS webhook), tenant isolation, sign-in (password, TOTP, sessions, API keys), file uploads, outgoing webhooks (SSRF guard), template rendering (no user code is executed; MJML output and LiquidJS in strict mode with whitelisted variables and filters).
- **Out of scope:** AWS account configuration until staging exists; third-party providers.
- **Environment:** staging on AWS (needs R-03 approval). Until then the assessor can run the stack locally with Docker Compose ([DEVELOPER_GUIDE.md](../development/DEVELOPER_GUIDE.md)).
- **Test accounts:** two organizations with an owner, an admin and a read-only member each, created on staging before the test (a seed script is still to be written). *Pending: staging.*
- **Architecture and threat notes:** [ARCHITECTURE.md](../architecture/ARCHITECTURE.md), [SECURITY.md](../security/SECURITY.md), ADR-0003 (tenant isolation).
- **Rules of engagement:** no testing of email sending to real recipients; `SENDING_MODE` stays `capture` or `allowlist` on staging.

## 3. What is needed from you

| Item | Status |
|---|---|
| Choose a testing firm and approve the budget (typically USD 3,000–8,000 for this scope) | Pending External Input |
| Staging environment approval (cost estimate in [AWS_STAGING_COST_ESTIMATE.md](AWS_STAGING_COST_ESTIMATE.md)) | Pending External Approval |
| Contact for the assessor and a disclosure address (e.g. `security@` your domain) | Pending External Input |
