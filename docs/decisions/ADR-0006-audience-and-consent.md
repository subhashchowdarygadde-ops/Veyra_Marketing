# ADR-0006: Unified audience model and consent ledger

Status: **Proposed** (17 Dec 2026)

**Decision.**
- **Contact** is the single person record per org. **Identifiers** (`email`, `phone`, `external_id`, `anonymous_id`, `veyra_sales_contact_id`) live in `contact_identifiers` with unique `(organization_id, type, normalised_value)`; email normalised to lowercase, phone to E.164.
- **Audience type** (lead, prospect, customer, subscriber, partner, custom) and **lifecycle stage** are separate, configurable attributes. Being a contact never implies being a subscriber [§9].
- **Custom fields** are defined in `custom_field_definitions` and stored in `contacts.attributes` JSONB keyed by field id (stable across renames), validated by type; fields flagged for segmentation get expression indexes.
- **Consent ledger** (`consent_records`) is append-only: channel × purpose × status (granted, withdrawn, pending_confirmation) × basis (consent, legitimate_interest, contract, imported_attested) × source × evidence × timestamp. Current state is derived into `contact_subscriptions` for fast eligibility checks.
- **Suppressions** are separate from consent: they block sending regardless of consent (bounces, complaints, legal requests, manual).
- **Eligibility** = channel identifier valid ∧ not suppressed ∧ (category = transactional ∨ active marketing consent/basis allowed by org compliance policy for the contact's country) ∧ frequency cap ∧ quiet hours. Implemented once, in `messaging`, used by campaigns and journeys.
- Erasure deletes the contact and events, keeping only a salted hash of the identifier in `suppressions` so the person is not re-imported and mailed.
