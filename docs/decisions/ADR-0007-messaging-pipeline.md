# ADR-0007: One messaging pipeline with channel adapters

Status: **Proposed** (17 Dec 2026)

**Decision.** Campaigns and journeys create `MessageIntent`s (contact, channel, category, content version, context, idempotency key). The `messaging` module owns eligibility, rendering, rate limiting, sending and event normalisation. Channel adapters implement:

```ts
interface ChannelAdapter<C extends Channel> {
  capabilities(): ChannelCapabilities;            // max size, media, tracking support, batch size
  send(msg: RenderedMessage<C>, ctx: SendContext): Promise<ProviderResult>; // accepted | rejected(reason) | retryable(after)
  verifyWebhook(req: RawWebhook): boolean;
  parseWebhook(req: RawWebhook): NormalisedMessageEvent[];
}
```

Provider SDK types never leave adapters. Message states are a single state machine shared across channels; "delivered" is set only from provider delivery events [§10]. Channel availability per org is configuration (`channel_connections`), and country rules (sender ids, registration, quiet hours defaults) are data in `compliance_policies`, not code. No India-specific (or any country-specific) logic in the core [§11, §18].

**Consequences.** Adding a channel = an adapter + capability declaration + content type + tests; the campaign and journey engines do not change.
