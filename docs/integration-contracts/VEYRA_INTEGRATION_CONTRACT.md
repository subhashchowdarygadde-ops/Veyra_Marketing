# VEYRA Integration Contract: VEYRA Marketing

How VEYRA Marketing integrates with VEYRA Hub, VEYRA Sales and other VEYRA applications. It builds on the ecosystem contracts v0.1–v0.2 published in the VEYRA Sales repository (`docs/integration-contracts/`): organization identity, user identity, authentication, authorization, API standards, event standards, audit standards and Hub readiness. Where this document is silent, those contracts apply. Changes to shared contracts are proposed to the ecosystem, not made unilaterally here.

## 1. Principles

1. **Independent operation.** Marketing works fully with no other VEYRA app present. Every integration is optional, per organization, and can be disconnected.
2. **APIs and events only.** No shared database, no reading another app's tables, no shared source code dependency.
3. **Stable identifiers.** UUIDs, never reused; cross-app references stored as `(app, entity_type, external_id)`.
4. **Least data.** Events carry ids and facts; details are fetched through authorised APIs.
5. **Same envelope, same error format, same signature scheme** across apps.

## 2. Hub compatibility

| Concern | What Marketing does now | What changes when Hub exists |
|---|---|---|
| Organization identity | Creates orgs locally with UUIDv7 `org_id`; accepts an externally supplied `org_id` at creation (Hub provisioning endpoint `POST /internal/v1/organizations` behind service auth) | Hub becomes issuer; Marketing caches profile; `organization.updated` from Hub updates the cache |
| User identity | Local users with global email identity | Hub `sub` stored as `users.external_subject`; local passwords disabled for Hub-managed orgs |
| Authentication | `AuthProvider` interface; local provider (sessions, MFA) | Add `HubOidcProvider` (authorization code + PKCE); session cookie remains app-local |
| Authorization | Local roles and permission catalogue | Hub may send role grants (`hub_role → marketing roles` mapping table); fine permissions stay in Marketing |
| Entitlements | Local `entitlements` from plan | Hub `org.app_entitlement.changed` sets plan and on/off; Marketing refuses access without active entitlement when enforcement is enabled |
| Navigation | App shell has a slot for the suite switcher (hidden until Hub) | Hub supplies the app list |
| Audit | Audit records follow audit standards (actor, action, subject, request id) | Exportable to Hub's audit stream |
| Events | Outbox with ecosystem envelope | Relay delivers to Hub's bus/webhooks |

## 3. VEYRA Sales integration

### 3.1 Connection
An org admin connects Marketing to Sales (Settings → Apps & developers → VEYRA Sales). Before Hub: exchange of per-connection API credentials and webhook secrets in both apps. After Hub: Hub issues service tokens (OAuth2 client credentials) with `org_id` claim.

### 3.2 Flows

| # | Flow | Direction | Mechanism | Data |
|---|---|---|---|---|
| S1 | **Lead hand-off** | M → S | `lead.qualified` event (or Sales pulls `GET /v1/contacts/{id}`) | contact id, qualification, first/last touch; Sales calls back for name/email/company with its token |
| S2 | Lead created ack | S → M | Sales `lead.created` event with `external_refs` containing Marketing contact id | Marketing stores `sales_lead_id` identifier on contact, timeline entry |
| S3 | Contact sync (opt-in) | S → M | Sales `contact.created` / `company.created` → Marketing upserts contact with `source = veyra-sales` | No marketing consent implied; contact is *not* marketable unless consent is supplied |
| S4 | Engagement history | M → S | Sales reads `GET /v1/contacts/{id}/timeline?types=message.clicked,form.submitted` | Permission-scoped |
| S5 | Opportunity / revenue | S → M | Sales `deal.won` (amount, currency, contact/company ids), `invoice.paid` | Marketing records `conversion` with value and links `attribution_touchpoints` |
| S6 | Lifecycle | S → M | `lead.converted`, `deal.lost` | Marketing updates lifecycle stage per mapping table |

**S5 in Marketing (built, Phase 7).** `POST /api/v1/conversions` with an API key holding `conversions.write`: `{ "source": "veyra-sales", "external_id": "<deal id>", "name": "deal.won", "value": <amount>, "currency": "<ISO 4217>", "occurred_at": "<won at>", "contact": { "id": "<Marketing contact id from external_refs>", "email": "<lead email>" } }`. Idempotent on `source` + `external_id`. Marketing credits first and last touch and shows revenue by campaign. Sales sending it needs the Sales outbound relay (a Sales-side request under D-11).

### 3.3 Field mapping (initial)

| Marketing | Sales |
|---|---|
| contact.first_name / last_name / email / phone | lead.first_name / last_name / email / phone |
| contact.company_name, job_title | lead.company_name, job_title |
| contact.country, locale, time_zone | lead.country |
| first touch campaign + UTM | lead.source + `marketing_attribution` (requires a Sales-side field) |
| contact.id | lead `external_refs[{app: "veyra-marketing", id}]` (requires a Sales-side field) |

**Gaps to agree with VEYRA Sales** (not changed here, per the brief): Sales lead `external_refs` / source attribution fields; Sales outbound webhook relay (its event standard lists delivery to other apps as "Not built"); an inbound endpoint in Sales for `lead.qualified`.

### 3.4 Failure behaviour
If Sales is unreachable, events stay in the outbox and are retried for 72 h; the hand-off shows "Pending" on the contact; after 72 h it shows "Failed — retry" and Home raises an attention item. Marketing features never block on Sales.

## 4. Consent and privacy across apps

Consent lives in Marketing. Sales-originated contacts are not marketable by default. Erasure in Marketing emits `contact.deleted`; the receiving app decides its own legal obligations (e.g., Sales may keep invoices). A future Hub "privacy request" fan-out is proposed in the ecosystem backlog.

## 5. Versioning of this contract

v0.1 (this document). Breaking changes require a new event version or API version and a migration note in CHANGELOG.
