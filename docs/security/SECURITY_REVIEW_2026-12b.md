# Security review: Phases 5–7 additions (December 2026)

Part of Phase 8 hardening. An internal code review of what Phases 5–7 added since the first review ([SECURITY_REVIEW_2026-12.md](SECURITY_REVIEW_2026-12.md)). It is **not** the external penetration test, which stays a launch requirement (readiness item R-01).

## Scope

- Landing pages on customers' own domains, multi-step forms, website tracking and its public endpoints (Phase 5).
- Asset library, brand social links, social posts and review, SMS and WhatsApp templates with test sends, the AI writing assist (Phase 6).
- Analytics, the conversions API and attribution, A/B subject-line tests (Phase 7).
- Secret storage and key rotation (readiness item R-05).

## What holds

| Area | Finding |
|---|---|
| Tenant isolation | Every new table (`assets` folders, `social_posts`, `text_templates`, `captured_texts`, `conversions`) forces row-level security; the isolation suite covers every new `:id` route and list. The new `SECURITY DEFINER` function (`app_orgs_with_sealed_secrets`) has a fixed `search_path` and no `PUBLIC` execute right, which the suite checks for every such function. |
| Brand access | Analytics, health and revenue are narrowed to the caller's brands (`scopeToBrands`), and a `brand_id` filter the caller cannot access is refused. |
| Templates are data | SMS, WhatsApp and A/B subjects use the same LiquidJS sandbox as emails: allowed tags and filters only, own properties only, no file access, parse, time and memory limits. |
| Uploads | Images are PNG, JPEG, GIF or WebP only (no SVG); files are served with `nosniff` and a download disposition; public image links are signed. |
| Custom domains | A page is served on a host only after the domain's DNS verification; other hosts get nothing. |
| Text test sends | Go to the test inbox only, never to a phone; 50 an hour; deleted after 7 days. |
| AI assist | Off by default. Only the draft text, the brand name and the task are sent; never contacts. Suggestions that add variables or Liquid tags are dropped; nothing is applied without the author choosing it. |
| Social | Links must be https; nothing is posted to a network (no accounts are connected). |
| Conversions API | Needs an API key with `conversions.write`; idempotent; input bounded (value, currency, time within a year); 600 a minute. |

## Found and fixed in this review

| # | Finding | Risk | Fix |
|---|---|---|---|
| F-6 | `POST /conversions` answered with the matched `contact_id` and the credited campaigns, so a key that may only record conversions could test whether any email address is a contact. | Medium | The answer includes the contact only for callers with `contacts.read`, and the brand and credited emails only with `analytics.read`. Test: "records a won deal…" (a write-only key gets neither). |
| F-7 | Subject B of an A/B test was not checked like subject A, so an unknown variable was only found when sending, failing the campaign. | Low | Readiness blocks launch with `ab_subject_b_issues`. Test: "checks the settings and what the test needs before launch". |
| F-8 | Rotating `SESSION_SECRET` or `MFA_ENCRYPTION_KEY` made stored secrets unreadable and broke unsubscribe links in emails already sent (accepted item A-3 of the first review). | High (when rotating) | Previous keys can be configured; old links and secrets keep working; `ops:reseal-secrets` moves every sealed secret to the new keys. Runbook K1. Tests: `key-rotation.test.ts`. |

## Accepted for now

| # | Item | Why it is acceptable now | Revisit |
|---|---|---|---|
| A-5 | The AI assist is limited to 20 requests a minute per IP address, not per organization or per day. | It is off and cannot be switched on without the product owner's approval of the provider and its cost. | Add a per-organization daily cap before switching it on. |
| A-6 | A/B tests pick the higher rate without a significance test. | It only chooses which of two subjects the author wrote goes to the rest; the report shows both groups' numbers. | If customers ask for confidence levels. |
| A-4 | Moderate `pnpm audit` findings inside `mjml` (unchanged from the first review). | As before. | As before. |

## Not covered here

The external penetration test (R-01), edge rate limits (WAF), and the hosting account.
