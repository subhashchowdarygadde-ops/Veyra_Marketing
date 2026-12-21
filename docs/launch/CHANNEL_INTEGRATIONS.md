# Channel Integrations: Social, SMS and WhatsApp

Last updated: 2026-12-21.

Social publishing, SMS and WhatsApp are **not required for launch**. The product is built so each provider plugs in through an adapter, and the app never shows a channel as working unless an adapter is installed and the account is connected. **No provider is connected today, nothing is posted to any network, and nothing is sent to any phone.**

## 1. What the user sees

**Settings → Channels** (`GET /api/v1/channels`) lists every channel with one of these states:

| State | Meaning |
|---|---|
| Available | The channel works in this environment. Email only: in `capture` mode it is "Available (Test inbox)", with a note that real delivery waits for SES production access. |
| Connected | A provider adapter is installed and the organization's account is connected. |
| Disconnected | An adapter is installed, but the account was disconnected or its token expired. Scheduling is refused. |
| Not configured | No provider adapter is installed. The message says plainly that nothing is posted or sent. |

Today every social network, SMS and WhatsApp show **Not configured**.

## 2. Social publishing lifecycle

Draft → In review → Approved (existing review flow) → **Scheduled → Publishing → Published / Partially published / Failed**.

- *Schedule* needs `social.publish`, an approved post, a future time, and **every** selected network connected. Otherwise the API answers `409 provider_not_connected` naming the network. The post is locked against edits and archiving while scheduled; *Unschedule* unlocks it.
- At the scheduled time the worker (`social:publish` job) moves each network to *Publishing* and calls its adapter.
- A network is marked **Published only when the provider confirms it** and returns a post ID. The database enforces this: `status = 'published'` requires `provider_post_id` and `published_at`.
- On failure the network is *Failed* with the provider's error code and message (a database check requires the message). Unexpected adapter errors are stored as `provider_error`; a job interrupted mid-publish is stored as `interrupted` and is not retried automatically, so nothing is posted twice.
- Every network keeps the provider's response (bounded to 8 KB), post ID, link, attempts and times in `social_publications`. Each outcome is written to the audit log.

Code: `apps/api/src/modules/social/application/publish-service.ts`, `domain/publishing.ts` (the `SocialPublisher` port). Tests: `apps/api/test/social-publishing.test.ts` (6 tests, using test adapters).

### Adding a network later

Implement `SocialPublisher` (`network`, `provider`, `connection(orgId)`, `publish(input)`) for the provider, store the organization's tokens sealed (like webhook secrets), and pass the adapter to `buildApp` / `createJobHandlers` (`socialPublishers`). Each provider needs its own developer app and review (Meta, LinkedIn, X; X charges per post). That is a commercial and approval decision for later.

## 3. SMS and WhatsApp (paid add-ons)

- Templates and AI writing help for SMS and WhatsApp exist (Phase 6). Sending does not.
- The `TextProvider` port (`apps/api/src/modules/messaging/domain/text-providers.ts`) defines `connection(orgId)` and `send()` for a future provider (for example Amazon SNS / Pinpoint SMS, Twilio, or a WhatsApp Business Solution Provider).
- No provider is installed, so both channels show **Not configured** and nothing can be sent.
- **Activating real SMS or WhatsApp sending needs your approval**: it incurs per-message provider charges, and India needs DLT sender and template registration; WhatsApp needs a Meta Business account and approved templates.

## 4. Status

| Item | Status |
|---|---|
| Adapter ports for social, SMS and WhatsApp | Implemented, tested |
| Connection status shown honestly (Settings → Channels, social page notice) | Implemented, tested |
| Social lifecycle with provider confirmation, IDs and errors kept | Implemented, tested (with test adapters) |
| Any real social network adapter | Not Started (not required for launch) |
| Real SMS / WhatsApp sending | Not Started; needs your approval and a provider |
