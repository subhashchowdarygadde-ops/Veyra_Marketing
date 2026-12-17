# Global Readiness: Internationalization, Privacy, Consent, Data Residency

Global-first is a firm requirement [§18]. Nothing in the core assumes a country, currency, language, time zone, phone format or regulator.

## 1. Internationalization

| Topic | Approach |
|---|---|
| UI strings | ICU MessageFormat catalogues in `packages/i18n` (`next-intl` on web); English ships first; translation pipeline-ready; pseudo-locale in CI to catch hard-coded strings and truncation |
| Locale | BCP 47 (`de-DE`, `pt-BR`, `ar-AE`); org default, user override; contact `locale` drives content variant and preference-centre language |
| Dates/numbers/currency | `Intl.*` APIs only; no hand-formatting; currency ISO 4217 with minor units from CLDR |
| Time zones | Store UTC (`timestamptz`); display in user TZ (fallback org TZ); scheduling stores intended local time + zone; "contact's local time" sends computed per contact; DST transitions tested |
| Names | Single `first_name`/`last_name` plus optional `display_name`; no assumptions of order or presence; Unicode everywhere; collation-aware sorting (ICU collations in Postgres) |
| Phones | `libphonenumber-js`; store E.164; validate by country; display national/international format |
| Addresses | Free-form lines + country; format per country using an address-format library; postal address required for commercial email footers (CAN-SPAM) at org/brand level |
| Content | Localized templates: one content document with locale variants; fallback locale chain; landing pages per locale with `hreflang` |
| RTL | CSS logical properties; `dir` attribute per locale; editor previews RTL; email MJML `direction` |
| Country rules | `compliance_policies` data (not code): default consent model (opt-in vs opt-out allowed), double opt-in default, quiet hours, SMS sender rules, required footer elements — shipped as reviewed presets per region, editable by the org |

## 2. Privacy regulations: what the product provides

| Regulation | Key needs | Product mechanisms |
|---|---|---|
| GDPR / UK GDPR | Lawful basis, consent proof, rights (access, erasure, rectification, objection), minimisation, DPA, international transfers | Consent ledger with evidence; DSR tooling; retention policies; DPA + sub-processor list (legal, Phase 8); region choice (cells) |
| PECR (UK), ePrivacy (EU) | Consent for marketing email/SMS, soft opt-in for existing customers, cookie consent for tracking | Basis `soft_opt_in` per org policy; tracking script respects a consent signal (no tracking until consented when org enables "consent required"); configurable cookie-less mode |
| CAN-SPAM (US) | Physical address, clear unsubscribe honoured within 10 business days, accurate headers | Required footer address; unsubscribe processed in seconds; From/Reply-To validation |
| CASL (Canada) | Express/implied consent with expiry, identification, unsubscribe within 10 days | Basis `implied` with expiry date; consent expiry job |
| CCPA/CPRA (US-CA) | Right to know/delete/opt out of sale/sharing | DSR tooling; no data sale; "do not share" flag honoured for ad-audience features |
| Others (LGPD, PDPA, DPDP Act, POPIA, Spam Act AU) | Similar consent/rights | Policy presets per region; no hard-coding |

Gmail/Yahoo bulk-sender rules (SPF+DKIM aligned, DMARC, RFC 8058 one-click unsubscribe honoured within 2 days, complaint rate < 0.3%) are enforced as product rules for every org, regardless of volume.

## 3. Consent model

- Channels × purposes (topics); separate states per pair.
- Transactional vs marketing categories with different eligibility rules; transactional messages cannot carry promotional content (lint warning) and still respect hard suppression.
- Marketing consent is never inferred from the existence of a record [§18]. Imports require a basis attestation per import; contacts imported without basis are stored as not marketable.
- Every send path (campaigns, journeys, tests to non-members, API sends) calls the same eligibility function.
- Preference centre: per topic and channel; localized; tokenised links valid without login; changes recorded with evidence.

## 4. Data residency (D-01 accepted: initial cell AWS Mumbai `ap-south-1`)

- Launch: one cell in **AWS Mumbai (`ap-south-1`)**, chosen for cost efficiency; every resource region-parameterised (rules in [ADR-0011](../decisions/ADR-0011-hosting.md)).
- The steps and infrastructure changes for an EU cell are in [EU_REGION_PLAN.md](../deployment/EU_REGION_PLAN.md).
- Customers are told where their data is hosted (Settings → Organization shows the data region), and the sub-processor list names the region.
- Model: **regional cells** (complete stack per region); each org pinned to a cell at sign-up (`organizations.data_region`); no cross-region replication of customer data except encrypted backups within the same jurisdiction.
- Global services kept minimal: sign-up router (directs to cell), status page, marketing site. Hub's identity layer will need the same treatment (ecosystem topic).
- Candidate cells: ap-south-1 (India/APAC), eu-central-1 (EU), us-east-1 (Americas), me-central-1 (UAE, later).
- Email provider regions follow the cell (SES is regional).
