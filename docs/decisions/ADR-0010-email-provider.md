# ADR-0010: Email provider: Amazon SES behind an adapter

Status: **Accepted** (17 Dec 2026, product owner: D-05). The product owner applies for SES production access when Phase 3 starts.

**Options evaluated.**

| Provider | Price signal (Dec 2026) | Strengths | Concerns |
|---|---|---|---|
| Amazon SES | $0.10 per 1,000 à la carte; new accounts default to the Essentials plan ($0.16/1k first 10M, includes deliverability dashboard); standard dedicated IP $24.95/mo; managed dedicated IPs | Lowest cost, same AWS account/region, configuration sets + event destinations, tenant isolation features (Tenants on Enterprise plan) | Deliverability tooling is DIY; production access requires AWS review; sandbox limits until approved |
| Postmark | Higher per-message cost; strict on marketing via separate "broadcast" streams | Excellent deliverability reputation and tooling | Cost at marketing volumes; strict acceptable-use for bulk |
| SendGrid / Mailgun | Mid-range; tiered plans | Mature APIs, subaccounts per tenant | Shared-IP reputation variance, cost above SES |

**Decision.** SES as the first production adapter, accessed through `EmailAdapter`. Configuration set per org (or per sending pool), SNS → HTTPS webhook (or EventBridge) for delivery events. A `capture` adapter (writes to Mailpit/DB) is the default in development and staging. A second adapter (Postmark or Mailgun) is built only when a customer segment requires it.

**Safety switch.** `SENDING_MODE` = `capture` | `allowlist` | `live`. `live` requires an explicit owner action in the ops console and is never set by default. In `allowlist` mode only addresses on a configured allow-list receive mail. No real marketing email is sent without explicit authorisation [§42 Phase 3].

**Reputation protection.** New orgs start with daily caps that grow with good metrics; bulk sends require an authenticated sending domain; automatic pause at bounce > 5% or complaints > 0.3% (Gmail/Yahoo threshold); dedicated IP pools offered on higher plans.
