# ADR-0004: Ecosystem event envelope and transactional outbox

Status: **Proposed** (17 Dec 2026)

**Context.** The brief proposes event names such as `marketing.contact.created` [§31] and an envelope with event id, type, org id, source, timestamp, schema version and payload [§32]. VEYRA Sales already implements the ecosystem *Event Standards v0.2*: CloudEvents-compatible envelope with `event_id`, `event_type` (`entity.verb_past`), `event_version`, `source` (app id), `org_id`, `occurred_at`, `actor`, `subject`, `correlation_id`, `data`, a transactional outbox, and a checked catalogue.

**Decision.** Adopt the existing standard unchanged. Marketing events use `source: "veyra-marketing"` and names like `contact.created`, `lead.qualified`, `campaign.completed`. Consumers route on `(source, event_type)`. The brief's names map one-to-one (see EVENT_CATALOG.md).

**Reasoning.** Two apps with two envelope conventions would force Hub and every consumer to translate. The `source` field already disambiguates `contact.created` from Marketing vs Sales.

**Consequences.** `packages/contracts` defines every event payload as a closed Zod schema; the outbox writer validates before insert; a CI test fails if the generated catalogue differs from the docs. Delivery is at-least-once; consumers dedupe on `event_id`.
