# Security Architecture

Target checklist: OWASP ASVS 4.0 Level 2. Passing tests is not a security certification [§47]; an external penetration test is planned before general availability (Phase 8).

## 1. Threat model (top risks)

| # | Threat | Impact | Primary controls |
|---|---|---|---|
| T1 | Cross-tenant data access (IDOR, missing filter, job without context) | Critical: contact lists leak | App authorization + forced RLS, 404 on cross-org ids, route-table-driven isolation tests, jobs carry org |
| T2 | **Platform abused for spam/phishing** by a tenant | Critical: shared IP/domain reputation, legal exposure | Sign-up verification, new-tenant caps, domain authentication before bulk, content and link scanning, auto-pause on bounce/complaint thresholds, acceptable-use policy, ops review queue |
| T3 | Account takeover | High | Argon2id, breached-password check, MFA (required for owners/admins by policy), rate limiting, session revocation, login alerts |
| T4 | Stored XSS via templates, landing pages, form definitions | High | Content model (no raw HTML by default), sanitised HTML blocks, Liquid autoescape, strict CSP on app and runtime origins, runtime on a separate origin from app |
| T5 | Template injection / code execution | High | LiquidJS strict mode, no custom tags, whitelisted context, render time/size limits |
| T6 | SSRF via webhooks, link checks, image fetch | High | Outbound HTTP through an egress client that blocks private/link-local/metadata IPs, DNS-rebinding safe, timeouts |
| T7 | Forged provider webhooks (fake bounces/unsubscribes) | Medium | Signature verification, org resolved from our own message index |
| T8 | Leaked API keys | High | Hashed at rest, prefix shown, scoped, IP allow-list option, last-used, rotation, secret scanning partner prefix (`vm_live_`) |
| T9 | Form spam / contact pollution / list bombing | Medium | Honeypot, timing, rate limits, optional CAPTCHA adapter, double opt-in |
| T10 | Malicious uploads | Medium | Type sniffing, size limits, image re-encode, malware scan (ClamAV task or S3 scanning service), served from separate asset domain with `Content-Disposition` |
| T11 | Data exfiltration by insider/over-privileged user | Medium | Granular permissions (export separate from read), export audit, watermarking export metadata, notifications to owners on large exports |
| T12 | Secrets exposure | High | AWS Secrets Manager + KMS; provider and social tokens stored as secret refs; no secrets in logs, env dumps or error messages |

## 2. Controls

**Authentication and sessions.** Argon2id (memory ≥ 19 MiB), HIBP k-anonymity check, lockout with exponential backoff per account and IP, uniform responses, email verification, TOTP MFA + recovery codes, session cookies HTTP-only/Secure/SameSite=Lax, CSRF double-submit token on state-changing requests, idle 30 min / absolute 12 h (configurable), session list and revoke, re-authentication for sensitive actions (API keys, domain changes, role changes, org deletion, enabling live sending). Password reset tokens single-use, 30 min, hashed.

**Authorization.** Permission catalogue in code; roles map to permissions with scopes (`all`, `team`, `own`). Checked in application services (not only routes). Public runtime endpoints have their own narrow capability tokens.

**Input and output.** Zod validation at every boundary (API, jobs, webhooks, imports); parameterised queries only (Kysely); output encoding by React; HTML sanitisation allow-list; CSV export formula-injection escaping (`=`, `+`, `-`, `@` prefixed). Tracked events are limited in size (50 properties, 8 KB), age (30 days) and name count (500 per organization), and need an API key with `events.track`; a contact identifier only ever matches a contact of the key's own organization. Segment rules never become SQL text: fields come from an allow-list, custom field keys and every value are bound parameters, and the rule tree is limited in depth and size, with statement timeouts on estimates (10 s) and refreshes (300 s). Public forms: answers are validated against the published definition (unknown keys ignored, sizes limited), embedding is limited to the form's listed origins (CORS and a server-side check), spam is screened with a honeypot and a minimum fill time and answered like success, anonymous writes are rate-limited per address, and a public submission never overwrites an existing contact's values. Email content: Liquid runs with an allow-list of variables, filters and tags (no file includes, no prototype access) and limits on size, render time and memory, and values are HTML-escaped; rich text and HTML blocks are sanitised with an allow-list (no scripts, event handlers, forms or iframes; images only over https) on the server, and the editor cleans pasted text with DOMPurify; previews render in a sandboxed frame without scripts. Sending: emails leave the system only in `allowlist` mode (to approved addresses) until live sending is approved; `live` is refused at start-up. Every message is checked against hard suppression before it is handed to a provider. Test sends go only to the organization's members. Provider webhooks are accepted only with a valid SNS signature (certificates fetched from SNS hosts only), from the configured topic, and less than 2 hours old; subscription confirmations are followed only to SNS addresses. An automatic pause of marketing sending can be lifted only by an operator, with an audited note. DKIM private keys are sealed (AES-256-GCM, a key derived for this purpose only) and never returned by the API; SES is reached with the IAM role, never stored keys. Image assets used in emails are served at an HMAC-signed address, never by guessable id. Double opt-in and preference tokens are random (stored as SHA-256) or HMAC-signed, expire (7 and 30 days) and never appear in API URLs.

**Browser policy (web app).** Content-Security-Policy: scripts, styles, fonts, connections, forms and frames from the app's own origin only, no plugins, no framing of the app by other sites (`frame-ancestors 'none'`); images from anywhere, since email previews show the email's own images. Next.js still needs inline scripts, so `script-src` allows `'unsafe-inline'` until a nonce-based policy (Phase 8). HSTS (2 years, subdomains) in production; `nosniff`, `X-Frame-Options: DENY`, a strict referrer policy and a permissions policy everywhere. The API answers with `default-src 'none'`.

**Transport and storage.** TLS 1.2+ everywhere (HSTS on app domains; preload once the production domain is final), RDS and S3 encryption at rest with KMS, field-level encryption for MFA secrets and channel credentials, private S3 buckets with presigned URLs (≤ 15 min).

**Rate limiting.** Per IP and per principal at the edge (WAF) and in the app (Postgres-backed token buckets; Redis only if measured contention requires it).

**Audit.** Security-relevant and send-relevant actions logged with actor, subject, request id, redacted diffs: logins, MFA changes, role/permission changes, API keys, exports, imports, deletions, consent overrides, campaign launches, journey publishes, domain/sender changes, sending mode changes.

**Logging.** Structured JSON; PII minimised (emails hashed with a per-environment key; no message bodies; no tokens); logs retained 30 days hot.

**Supply chain.** Lockfile, `pnpm audit` in CI (fail on high/critical), Dependabot, pinned base images, SBOM per image, signed images (later).

## 3. Roles and permissions [Confirmed §37]

Permission codes (`module.action[.scope]`):

| Permission group | Codes |
|---|---|
| Contacts | contacts.read, contacts.write, contacts.import, contacts.export, contacts.delete, contacts.merge, contact_fields.manage (custom field definitions; needs all-brand access) |
| Segments & lists | segments.read, segments.write, lists.write, tags.write |
| Campaigns | campaigns.read, campaigns.write, campaigns.send, campaigns.approve |
| Journeys | journeys.read, journeys.write, journeys.publish |
| Content | content.read, content.write, assets.write, brand.manage |
| Forms & pages | forms.read, forms.write, forms.publish, pages.write, pages.publish |
| Social | social.read, social.write, social.publish, social.accounts.manage |
| Analytics | analytics.read, analytics.export |
| Integrations | developers.manage (API keys, webhooks), integrations.manage |
| Compliance | compliance.manage (suppression, consent policies, DSR, retention) |
| Organization | org.settings.manage, org.members.manage, org.roles.manage, org.audit.read, org.billing.manage, channels.manage, domains.manage |

| Role | Summary |
|---|---|
| Owner | Everything, including org deletion and live-sending enablement; at least one owner always |
| Admin | Everything except org deletion and ownership transfer |
| Marketing Manager | All marketing modules incl. send/publish/approve, compliance; no member/role management |
| Campaign Manager | Campaigns and journeys write + send/publish, segments, content; no approve when approvals are on; no export |
| Content Editor | Content, templates, assets, forms/pages write; no send/publish |
| Analyst | Read everything, analytics export; no write |
| Viewer | Read-only, no exports |

**System roles follow the code.** The permissions of the seven system roles are read from `default-roles.ts` at request time (not from the rows written at onboarding), so a permission added in a later release reaches every existing organization without a data migration. Custom roles keep exactly the permissions stored for them.

**Consent changes.** Recording an opt-in claims that a person agreed, so it needs `compliance.manage`; honouring an opt-out needs only `contacts.write`. Every change is appended to the consent ledger with its basis, source, actor and proof; the application role cannot update or delete ledger rows.

Approval workflows (org policy): campaigns above N recipients, journey publishes, landing-page publishes, social posts → require `*.approve` by someone other than the author.

## 4. Sending abuse prevention (multi-tenant ESP risk)

- New org: verified email, business details, sending limit tier 0 (e.g. 500/day), cannot bulk-send from free-mail From addresses, must authenticate a domain.
- Import attestation: user confirms lawful basis and source; lists with high role-account or invalid ratios are flagged.
- Limits rise automatically with good metrics; drop on bad ones.
- Auto-pause: org bounce rate > 5% or complaint rate > 0.3% in rolling 24 h (warning at 2% / 0.1%). Resume requires ops review.
- Content checks: links scanned against Safe Browsing-type lists (adapter), known phishing patterns, URL shorteners flagged.
- Built (Phase 3 slice 3c): campaign recipients need email consent and an address that is not suppressed; launching from 10,000 recipients asks for the count to be typed; optional four-eyes approval; every campaign email has a signed unsubscribe link and RFC 8058 one-click headers, and must show the brand's postal address. Unsubscribe tokens use their own HMAC key, carry no personal data in clear beyond ids, and the page needs a click (link scanners do not unsubscribe people).
- Built (Phase 3 slice 3c part 2): tracked links and the open pixel use signed tokens (HMAC key of their own, 96-bit tag) that name only ids; the address a click goes to is stored when the email is queued and looked up, so the redirect endpoint cannot be used as an open redirect, and a token that is not valid gets a plain page, never a redirect. Redirects send `Referrer-Policy: no-referrer` and `Cache-Control: no-store`; no cookies are set. Open tracking is off by default and labelled as unreliable. Clicks that look like link scanners are not counted. Both endpoints are rate limited per IP.
- Built (Phase 3 slice 3d part 5): link checks use the same SSRF-safe client as webhooks (public addresses only, pinned connection, each redirect hop checked again, at most 5 hops, 8 seconds, headers only), run only when a member asks, and check at most 50 links per campaign.
- Built (Phase 3 slice 3d part 4): send tiers. New organizations may send 500 marketing emails in any 24 hours; the limit rises one tier (2,000, 10,000, 50,000, 200,000) after 7 days with at least twice the current limit sent and hard bounces under 2% and complaints under 0.1%, and falls one tier when they reach those rates, at most once every 3 days and never while paused. 1,000,000 a day, and any change by hand, only by operators (`ops:set-send-tier`, audited). Sending domains of free mailbox providers are refused. Campaign readiness warns when an audience is over the daily limit.
- Built (Phase 3 slice 3d part 2): outbound webhooks go only to public `https` addresses. The address is checked when saved (no IP literals, `localhost`, credentials or fragments) and again at send time: the host is resolved, private, loopback, link-local (including cloud metadata), CGNAT, multicast and reserved addresses (IPv4 and IPv6) are refused, the connection is pinned to the checked address, redirects are not followed, the time limit is 10 seconds and only 1 KB of the answer is kept. Each endpoint has its own signing secret, shown once and stored sealed (AES-256-GCM, a key derived for this purpose only); bodies are signed with HMAC-SHA256 over the timestamp and body. Managing endpoints needs `developers.manage` on all brands, and every change is audited. `WEBHOOKS_ALLOW_PRIVATE` (tests only) is refused in production.
- Ops console for VEYRA staff: review queue, org sending status, kill switch per org.

## 5. Privacy and compliance support

**Contact data in files (built in Phase 2, slice 2b).** Import files and exports are private: an import file is visible only to the person who uploaded it (others with `contacts.import` see the import's counts, never its rows), and an export only to whoever requested it. Exports are stored as private objects, downloaded through a presigned URL that expires within minutes, audited (`export.requested`, `export.completed`, `export.downloaded`) and deleted after 7 days. Every CSV cell that starts with `=`, `+`, `-`, `@`, tab or carriage return gets a leading apostrophe, in exports and in import error reports. Imports never execute content: cells are parsed as text and validated like API input.

**Consent on import.** Recording an opt-in for imported contacts needs `compliance.manage` and an attestation (the consent wording and how it was collected), stored as evidence with every consent record the import creates. An imported opt-in never overrides an earlier opt-out. On merge, an opt-out on any of the merged contacts stays an opt-out.

See [GLOBAL_READINESS.md](GLOBAL_READINESS.md). The product provides mechanisms (consent ledger, preference centre, suppression, DSR, retention, audit); customers remain responsible for their lawful use. No marketing claims of "automatic compliance".

## 6. Security testing (see TESTING.md)

Latest internal review of sign-in and tenant isolation, with its fixes and accepted risks (including the moderate `pnpm audit` findings inside `mjml`): [SECURITY_REVIEW_2026-12.md](SECURITY_REVIEW_2026-12.md). Operations: [runbooks](../operations/RUNBOOKS.md), [alarms](../operations/ALARMS.md), [backup and restore](../operations/BACKUP_RESTORE.md), [production readiness](../operations/PRODUCTION_READINESS.md).


Route-table tenant isolation suite, RLS catalogue test, authz matrix tests per role, ZAP baseline scan in CI against staging, dependency audit, secret scanning, template-injection and XSS payload corpus against renderers, SSRF tests for egress client, annual third-party penetration test.
