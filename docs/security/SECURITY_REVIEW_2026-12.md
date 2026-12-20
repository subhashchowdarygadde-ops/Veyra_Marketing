# Security review: sign-in and tenant isolation (December 2026)

Part of the MVP launch hardening slice. An internal code review of authentication, sessions and tenant isolation, done before launch. It is **not** the external penetration test, which stays a launch requirement (Production readiness review, item R-01).

## Scope

- Sign-up, email verification, sign-in, lockout, password reset, sessions, CSRF, two-step verification (TOTP and recovery codes), API keys.
- The request pipeline (`apps/api/src/app.ts`): how a request becomes a principal and a tenant context.
- Tenant isolation in the database: forced row-level security, the application role, `SECURITY DEFINER` functions.
- Invitations and membership checks.

## What holds

| Area | Finding |
|---|---|
| Secure by default | Every route needs a principal unless marked `public`; public form routes ignore credentials entirely, so a cookie neither helps nor trips CSRF. |
| Passwords | Policy checks length and the email, then a breached-password check. Unknown accounts take the same time to refuse as wrong passwords (dummy hash). |
| Lockout | Failed sign-ins lock the account for a while after the configured number of attempts, and sign-in routes are rate limited per IP. |
| Sessions | Random tokens, only a hash stored; absolute and idle timeouts; revocable from the account page; all revoked on password reset. Cookies are `HttpOnly`, `SameSite=Lax`, and `Secure` outside local development. |
| CSRF | Token bound to the session by HMAC, checked on every unsafe method for cookie sessions. |
| Two-step verification | Secrets sealed at rest; codes cannot be replayed (last used step stored); recovery codes are single-use and stored hashed; a session waiting on its code can reach nothing but the code endpoint. |
| One-time links | Stored hashed, single use, with expiry; reset answers the same for unknown emails. |
| Invitations | Accepted only by a signed-in user whose verified email matches the invitation. |
| Membership | Checked on every request; a removed or suspended member loses access at once, not at their next sign-in. |
| API keys | Stored hashed, scoped to one organization, checked through a narrow lookup function. |
| Tenant isolation | Every table with `organization_id` forces row-level security with a tenant policy; the application role cannot bypass it; cross-tenant reads only through `SECURITY DEFINER` functions. The isolation suite tests every `:id` route against another organization's ids, list endpoints, API keys, writes into another tenant and the append-only audit log. |
| Browser policy | Content Security Policy, `frame-ancestors 'none'`, HSTS in production (PR #27). |

## Found and fixed in this review

| # | Finding | Risk | Fix |
|---|---|---|---|
| F-1 | Wrong two-step codes were limited only by the per-IP rate limit, so someone with the password could keep guessing codes from many addresses within one session. | Medium | After 5 wrong codes the waiting session is revoked and the password is needed again (migration 0020, `sessions.mfa_failures`). Test: "signs the session out after five wrong codes". |
| F-2 | The session token stayed the same after the second factor, so a token captured before the code was entered became fully signed in afterwards. | Low | Completing the second factor now replaces the session with a new token and revokes the old one. Test: "gives the session a new token once the second factor is done". |
| F-3 | Completing a password reset left the account's other reset links usable until they expired. | Low | A completed reset now marks every other open reset link of the account as used. Test: "a completed reset cancels every other reset link". |
| F-4 | Nothing checked that every `SECURITY DEFINER` function has a fixed `search_path` and no `PUBLIC` execute right; one missing `REVOKE` would have opened a cross-tenant read to any database role. All 23 were correct. | Low (preventive) | The isolation suite now fails if any such function lacks either. |
| F-5 | Logical backups as the owner role fail because of forced row-level security. | Operational | Documented in [BACKUP_RESTORE.md](../operations/BACKUP_RESTORE.md): a dedicated `BYPASSRLS` backup role or `pg_dump --enable-row-security` for logical exports; RDS snapshots are unaffected. |

## Accepted for now

| # | Item | Why it is acceptable now | Revisit |
|---|---|---|---|
| A-1 | A locked account answers "Too many failed attempts", which tells a guesser that the email has an account. | The lock only starts after several wrong passwords for that email, and sign-up already says when an email is taken. | When sign-up confirms by email instead of answering at once. |
| A-2 | Lockout can be used to lock someone out for its duration. | Short duration; the person can still reset their password. | With per-account anomaly alerts (Phase 8). |
| A-3 | Rotating `SESSION_SECRET` or `MFA_ENCRYPTION_KEY` makes sealed values (webhook secrets, authenticator secrets, DKIM keys) unreadable, because there is no re-seal procedure yet. | Rotation is only needed after a leak; runbook X2 says what breaks. | **Resolved in Phase 8** (R-05, [second review](SECURITY_REVIEW_2026-12b.md) F-8, runbook K1). |
| A-4 | 7 moderate `pnpm audit` findings, all inside `mjml` (`css-what` through `cheerio`; `glob` and `minimatch` through `mjml-cli`). | `mjml-cli` is never run. `css-what` parses CSS selectors that our renderer generates from the structured content model; customers cannot supply selectors or raw MJML. `css-what` 8 is ESM-only and `mjml` 4 cannot load it. CI fails on high or critical findings. | When `mjml` 5 is stable, or if any finding becomes high. |

## Not covered here

The external penetration test (R-01), rate limits at the edge (WAF, configured with the AWS environment), and the security of the hosting account itself.
