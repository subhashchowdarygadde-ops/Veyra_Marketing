# Amazon SES Production Access: Draft Request

Status: **draft, not submitted.** Submitting it needs your approval (see [EMAIL_DELIVERY_READINESS.md](EMAIL_DELIVERY_READINESS.md) §3). Submit it only after the one SES test email is delivered and the legal documents are approved, so that the answers are true when AWS reads them. Replace every `[...]` before sending.

Where: AWS console, region **Asia Pacific (Mumbai) ap-south-1** → Amazon SES → Account dashboard → **Request production access**.

## Form fields

| Field | Suggested answer |
|---|---|
| Mail type | Marketing (the platform also sends transactional account emails) |
| Website URL | `https://[your domain]` (must show the product, Terms and Privacy Policy) |
| Preferred contact language | English |
| Expected daily volume at start | [for example 5,000 a day in the first month] |

## Use case description (paste and adjust)

> [Company legal name] operates VEYRA Marketing, a multi-tenant email marketing platform for businesses. Customers send newsletters and campaigns to their own contacts, and the platform sends account emails (sign-up confirmation, password reset, invitations).
>
> **How recipients are collected.** Customers collect contacts through our sign-up forms (with optional double opt-in), imports of lists they already hold with consent, and integrations. Our Terms and Acceptable Use Policy forbid purchased or rented lists. Every contact has a recorded consent status, and only subscribed contacts receive marketing email.
>
> **Bounces and complaints.** We use an SES configuration set with SNS notifications to an HTTPS endpoint that verifies the SNS signature. A hard bounce or complaint suppresses the address immediately for the whole organization. When an organization's 7-day hard bounce rate exceeds 5% or its complaint rate exceeds 0.3% (after a minimum volume), its marketing sending is paused automatically until we review the cause with the customer.
>
> **Unsubscribe.** Every marketing email has a visible unsubscribe link and the one-click `List-Unsubscribe` and `List-Unsubscribe-Post` headers. Unsubscribes take effect at once and are kept on a suppression list.
>
> **Volume controls.** New organizations start at a daily limit of 500 emails, which rises in steps (2,000, 10,000, 50,000, 200,000) only after several days of low bounce and complaint rates. Customers must verify their sending domain with DKIM and a custom MAIL FROM domain, and we check their SPF and DMARC records.
>
> **Content.** Templates are built in our editor; personalization uses a restricted template language, and no customer code is executed. Every link in a campaign is checked before sending, so broken links are caught.

## Before submitting, check each claim is still true

| Claim | Where it is implemented |
|---|---|
| SNS signature verification, suppression on hard bounce and complaint | `apps/api/src/modules/messaging/infrastructure/sns.ts`, runbooks S1–S5 |
| Automatic pause at 5% hard bounces or 0.3% complaints over 7 days | `apps/api/src/modules/messaging/domain/delivery.ts` (`pauseReason`) |
| Send tiers 500 → 1,000,000 a day, raised automatically up to 200,000 | `delivery.ts` (`SEND_TIERS`, `AUTO_MAX_TIER`) |
| One-click unsubscribe headers | `campaigns/application/dispatch-service.ts`, `journeys/application/engine.ts` |
| Double opt-in on forms | forms module |
| Acceptable Use Policy forbids purchased lists | **Not written yet**: needs the lawyer (see [LEGAL_AND_PRIVACY_READINESS.md](LEGAL_AND_PRIVACY_READINESS.md)). Remove the sentence or publish the policy first. |
| Links checked before sending | `apps/api/src/modules/campaigns/infrastructure/link-checker.ts` |
