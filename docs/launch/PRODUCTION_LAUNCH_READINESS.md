# Production Launch Readiness

Last updated: 2026-12-22. This is the master checklist for launching VEYRA Marketing to paying customers.

**Status words.** *Not Started*; *In Progress*; *Pending External Approval* (waiting on AWS, a lawyer, or your decision); *Pending External Input* (waiting on information only you can give, such as names, accounts or credentials); *Blocked* (cannot continue until something else changes); *Implemented* (code exists and automated tests pass); *Verified* (shown working in the real target environment, or by the external party). Application code being ready never makes an external item complete.

**Honest assessment: not ready for commercial launch.** The product is feature-complete for launch and well tested in automated tests, but nothing runs on AWS yet, no real email has been sent through SES, the legal documents are unreviewed drafts, and there has been no external security test.

## Mandatory checklist

| # | Item | Status | Evidence / what is needed | Owner |
|---|---|---|---|---|
| A | AWS staging cost estimate | **Pending External Approval** | [AWS_STAGING_COST_ESTIMATE.md](AWS_STAGING_COST_ESTIMATE.md): ≈ USD 85–100 a month (≈ 50–60 scheduled). Nothing provisioned. | You (approve), then engineering |
| A2 | Staging environment on AWS (R-03) | Blocked | Needs A approved and an AWS account | Engineering after approval |
| B | One real SES test email | **Blocked** | AWS rejected the credentials in the build environment; no email sent. [EMAIL_DELIVERY_READINESS.md](EMAIL_DELIVERY_READINESS.md) §2 | You (credentials or run on your Mac) |
| B2 | SES production access | **Pending External Approval** | Not requested. Draft answers ready: [SES_PRODUCTION_ACCESS_REQUEST.md](SES_PRODUCTION_ACCESS_REQUEST.md). Needs your approval, then AWS review | You, then AWS |
| B3 | Email pipeline (adapter, DKIM/SPF/DMARC checks, bounces, complaints, suppression, unsubscribe) | Implemented | Automated tests in CI | — |
| C | Terms of Service, Privacy Policy, DPA | **Pending External Approval** | Drafts at `/legal/*`, marked as drafts. [LEGAL_AND_PRIVACY_READINESS.md](LEGAL_AND_PRIVACY_READINESS.md) | Lawyer |
| C2 | Recording acceptance (Terms and Privacy at sign-up, DPA at organization creation) | Implemented | `identity.test.ts`, `organization.test.ts`, e2e sign-up and onboarding | — |
| C3 | Organization closure and data deletion | Implemented | An owner closes the organization (password and typed confirmation); it stops at once; an owner can reopen it for 30 days; then every row and stored file is deleted and a closure record kept. `organization-closure.test.ts`, e2e `closure.spec.ts` | — |
| C4 | Asking again when a legal document's version changes | Implemented | Notice in the app for the Terms and Privacy Policy (each person) and the DPA (owners and admins). `identity.test.ts`, `organization.test.ts`, e2e | — |
| D | Security: internal checks, dependency audit, fixes | Implemented | No critical or high findings open; moderate dependency advisories fixed. [SECURITY_ASSESSMENT_READINESS.md](SECURITY_ASSESSMENT_READINESS.md). This is internal testing, not a certification | — |
| D2 | External penetration test (R-01) | Pending External Input | A testing firm and budget (USD 3,000–8,000), and staging | You |
| E | Error monitoring (Sentry) with scrubbing, environment and release tags | Implemented | `error-reporting.test.ts`. Not connected: needs a free Sentry account and DSN. [MONITORING_AND_INCIDENT_MANAGEMENT.md](MONITORING_AND_INCIDENT_MANAGEMENT.md) §1 | You (account), then engineering |
| F | Status page | Not Started | Recommendation: Better Stack free plan, driven by real monitors. Needs your choice and staging | You |
| G | On-call and escalation | Pending External Input | Document ready; every name and contact is left "Pending External Input" | You |
| G2 | Alarms deployed and test-fired (R-06), restore drill on RDS (R-08) | Blocked | Need staging | Engineering after A2 |
| H | Channels: social, SMS, WhatsApp | Implemented (adapters and honest status); no provider connected | Not required for launch. [CHANNEL_INTEGRATIONS.md](CHANNEL_INTEGRATIONS.md). Real sending needs your approval | — |
| I | Customer landing-page domain certificates (R-12) | Blocked | Pages hosting on AWS | Engineering after A2 |

## Order to launch

1. Approve the staging estimate and provide an AWS account (A).
2. Send the SES test email (B), and in parallel send the legal drafts to a lawyer (C) and create Sentry and Better Stack free accounts (E, F).
3. Build staging; deploy alarms, test-fire them, run the restore drill (A2, G2).
4. External penetration test on staging (D2); fix findings.
5. Apply for SES production access with the drafted answers (B2).
6. Publish the approved legal documents (raise the versions so everyone is asked to accept them).
7. Fill in the on-call table (G). Then production, with your written approval to enable live sending.

Related: [PRODUCTION_READINESS.md](../operations/PRODUCTION_READINESS.md) (items R-01 to R-12).
