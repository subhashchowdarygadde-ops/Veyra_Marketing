# messaging

**Responsibility.** Sending: sending domains with DNS authentication, sender addresses, and the messaging pipeline that hands each message to an email provider under the sending mode (ADR-0007, ADR-0010). Campaigns and journeys (3c, Phase 4) will create messages through this module.

| Layer | Files |
|---|---|
| Domain | `domain/domains.ts` (domain names, expected DNS records, record checks, allow-list matching), `domain/delivery.ts` (SES events, status ranking, quiet hours, pause thresholds) |
| Application | `application/domain-service.ts` (domains, DKIM keys, checks), `application/sender-service.ts` (sender addresses), `application/messaging-service.ts` (test sends, delivery, message log, test inbox), `application/delivery-service.ts` (provider webhooks, simulated events, suppression), `application/policy-service.ts` (frequency cap, quiet hours, pause), `application/providers.ts` (`EmailProvider`) |
| Infrastructure | `infrastructure/capture.ts` (test inbox), `infrastructure/ses.ts` (Amazon SES v2, raw MIME, bring-your-own DKIM), `infrastructure/node-dns.ts`, `infrastructure/sns.ts` (SNS signature verification) |
| Presentation | `presentation/routes.ts` (`/sending/status`, `/sending-domains`, `/sender-identities`, `/email-templates/{id}/test-send`, `/messages`, `/captured-emails`) |
| Jobs | `messaging:send` (one message), `messaging:process_webhook` (one stored provider event), hourly `messaging:check_domains` and `messaging:maintenance`; handlers in `apps/api/src/jobs.ts`, run by `apps/worker` |
| Ops | `ops/resume-sending.ts`: operators resume sending after an automatic pause |
| Tests | `apps/api/test/messaging.test.ts`, `delivery.test.ts`, `tenant-isolation.test.ts`, `apps/worker/test/tasks.test.ts`, `apps/web/e2e/sending.spec.ts` |

**Owns tables:** `sending_domains`, `sender_identities`, `messages`, `message_payloads`, `message_events`, `captured_emails`, `sending_policies`, `send_reputation_daily`, `inbound_webhooks`. Reads `contacts` and `organizations` (time zones for quiet hours).

**Depends on (ports, wired in `app.ts`):** `content` (rendered template for a test), `organization` (member addresses), `consent` (hard suppression; suppression on bounces and complaints).

**Permissions:** `channels.manage` (domains, senders, message log), `content.write` (test sends), `content.read` (read domains and senders, test inbox).

**Configuration:** `SENDING_MODE` (`capture` default, `allowlist`, `live` refused), `SENDING_ALLOWLIST`, `SES_CONFIGURATION_SET`, `SES_EVENTS_TOPIC_ARN`, `AWS_REGION` (SES region and the MAIL FROM MX), `DNS_TEST_DOMAINS` (development only).

**Rules.**
- A domain is verified when DKIM and the return path (MX and a single SPF record including SES) are published; DMARC is reported separately. Records that disappear turn a verified domain to failed.
- A sender address must be at a sending domain; sending needs that domain verified and the sender active, and a brand's sender cannot be used for another brand.
- Every message is checked against hard suppression, then the sending mode, before the provider. A message is sent at most once (its status is locked and checked in the worker).
- Test sends: at most 5 members of the organization, template without issues, sample personalisation, "[Test]" subject prefix.

- Delivery events: "delivered" only from the provider; outcomes never move back; each webhook is applied once. Hard bounces and complaints suppress at once.
- Marketing only: automatic pause, frequency cap, quiet hours (contact's time zone, else the organization's). Hard suppression applies to every message.

Known limitations: no send-rate limiting per provider yet (comes with campaign dispatch, 3c); opens and clicks come with our tracking domain (3c); `messages` is not partitioned yet (3c); unsubscribe links in test emails use sample addresses until campaigns (3c).
