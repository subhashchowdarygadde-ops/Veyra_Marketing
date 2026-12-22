# Legal and Privacy Readiness

Last updated: 2026-12-22.

> The Terms of Service, Privacy Policy and Data Processing Agreement in this repository are **drafts written for a lawyer to review. They are not legally approved** and must not be presented to customers as final. Each page in the app carries a "Draft for legal review" banner.

## 1. Documents

| Document | Draft | Shown at | Version recorded | Status |
|---|---|---|---|---|
| Terms of Service | `apps/web/src/content/legal/terms.md` | `/legal/terms` | `2026-12-21-draft` | Implemented; **Pending External Approval** (lawyer) |
| Privacy Policy | `apps/web/src/content/legal/privacy.md` | `/legal/privacy` | `2026-12-21-draft` | Implemented; **Pending External Approval** |
| Data Processing Agreement | `apps/web/src/content/legal/dpa.md` | `/legal/dpa` | `2026-12-21-draft` | Implemented; **Pending External Approval** |
| Acceptable Use Policy | — | — | — | Not Started (lawyer to advise; sending rules exist in the product) |
| Sub-processor list | Inside the DPA draft | `/legal/dpa` | — | In Progress: AWS confirmed; Sentry, status page and AI provider marked "to be confirmed" |

Placeholders the lawyer or you must fill: company legal name and address, governing law and courts, liability cap, contact and grievance officer details, notice periods. They are marked `[to be completed]` in the drafts.

## 2. Acceptance records

| Event | What is stored | Where | Status |
|---|---|---|---|
| Sign-up | Terms and Privacy Policy acceptance: user, document, version, time, a hashed IP and the browser's user agent. Sign-up is refused without it (`accept_terms: true`). | `user_legal_acceptances` (migration 0031) | Implemented, tested |
| Creating an organization | DPA acceptance on behalf of the organization: organization, version, accepting user, time, hashed IP. Refused without it (`accept_dpa: true`). | `organization_agreements` (tenant-isolated) | Implemented, tested |

When the lawyer approves new versions, change `LEGAL_VERSIONS` in `apps/api/src/shared/legal.ts`. Everyone is then asked again: each person sees a notice to accept the new Terms and Privacy Policy (`POST /me/legal-acceptances`), and owners and admins one for the DPA (`POST /organization/agreements`). Each acceptance is recorded with its version. **Implemented, tested.** Accounts created before acceptance was recorded (for example the local demo account) see the notice once.

## 3. Privacy controls already in the product

| Control | Status |
|---|---|
| Consent ledger, preference centre, unsubscribe, suppression list | Implemented, tested |
| Contact export and erasure (data subject requests) | Implemented, tested |
| Tracking events kept 13 months, then the monthly partition is dropped | Implemented |
| Captured test emails and stale payloads deleted after 7 days; sessions and used tokens cleaned hourly | Implemented |
| Error reports scrubbed of personal data (see [MONITORING_AND_INCIDENT_MANAGEMENT.md](MONITORING_AND_INCIDENT_MANAGEMENT.md)) | Implemented, tested |
| Data hosted in India (`ap-south-1`) | Decided (D-01); not yet deployed |

## 4. Gaps for the lawyer and for you

1. **Closing an organization and deleting its data** (DPA "return or deletion" clause): **implemented.** An owner closes it in Settings → Organization; it stops at once; an owner can reopen it for 30 days; then every row and stored file is deleted and a closure record without personal data is kept. The lawyer should confirm that 30 days fits the DPA, and the DPA text should describe it. Backups still hold the data until they expire (RDS: up to the backup retention period), which the DPA must say.
2. **Retention periods** for messages, audit logs and backups must be decided and written into the Privacy Policy and DPA; the drafts mark them "to be confirmed".
3. **India DPDP Act 2023** and, for EU customers, **GDPR** obligations (grievance officer, breach notice timing, transfer terms): lawyer to confirm.
4. Re-acceptance flow for new document versions: implemented (§2).
5. Cookie notice: the app sets only necessary cookies; the customer-facing tracking script needs the customer's own consent banner. Lawyer to confirm wording.

None of this work is a legal certification; it prepares the material for review.
