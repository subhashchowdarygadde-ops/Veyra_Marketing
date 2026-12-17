# consent

**Responsibility.** Subscription topics, the append-only consent ledger and current subscription state per contact, suppressions, and the rule that decides who may receive marketing.

| Layer | Files |
|---|---|
| Domain | `domain/marketability.ts` (`channelState`: opt-in, reachable, not suppressed) |
| Application | `consent-service.ts` (record, history, `recordInTx` (with `keep_opt_out` for imports) and `summaries` for other modules, `snapshot` / `mergeInto` / `restore` / `recordCount` for merges, `dataSubjectRecords` for access exports, `countMarketable`), `topic-service.ts`, `suppression-service.ts` (`addInTx` for imports and providers) |
| Presentation | `presentation/routes.ts` (`/contacts/{id}/consent`, `/subscription-topics`, `/suppressions`) |
| Tests | `apps/api/test/consent.test.ts`, `brand-isolation.test.ts`, `tenant-isolation.test.ts`, `unit/audience-rules.test.ts` |

**Owns tables:** `subscription_topics`, `consent_records`, `contact_subscriptions`, `suppressions`. Reads `contacts` and `contact_identifiers` (addresses for eligibility and linking suppressions) and `brands`.

**Rules.**
- Opt-in everywhere by default: without a recorded opt-in a contact is not marketable, in any country.
- An opt-in needs a basis (consent, legitimate interest, contract, legal obligation) and, when recorded by a person, the `compliance.manage` permission; an opt-out needs only `contacts.write`.
- The ledger is append-only (the app role cannot update or delete it); identical repeated changes add nothing.
- A suppression wins over consent. It is stored as a per-organization, per-channel hash with a masked hint and survives the contact's erasure. Bounces and complaints are added by sending providers (Phase 3).
- Topics belong to one brand and one channel; topics of brands the caller cannot access answer `404`.

**Events:** `contact.consent_changed`, `contact.unsubscribed`, `contact.suppressed`.

Known limitations (slice 2a): the hosted preference centre and double opt-in come with forms (2d); compliance and retention policies come with DSR (2b).
