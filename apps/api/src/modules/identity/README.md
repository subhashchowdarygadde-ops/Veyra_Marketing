# identity

**Responsibility.** Who the caller is: users (global, not tenant-owned), passwords (Argon2id), browser sessions (HTTP-only signed cookie + CSRF double submit), email verification, password reset, TOTP two-step verification with recovery codes. Implements the VEYRA *AuthProvider* contract locally; VEYRA Hub OIDC is a later provider.

| Layer | Files |
|---|---|
| Domain | `domain/totp.ts` (RFC 6238), `domain/password-policy.ts` |
| Application | `application/identity-service.ts`, `application/passwords.ts` |
| Presentation | `presentation/routes.ts` (`/auth/*`, `/me*`) |
| Tests | `apps/api/test/identity.test.ts`, `apps/api/test/unit/totp.test.ts`, `apps/api/test/unit/policies.test.ts` |

**Owns tables:** `users`, `user_tokens`, `mfa_factors`, `sessions` (all global, no RLS).
**Emails:** verification and password reset are enqueued as `system_email:send` jobs in the same transaction.
**Depends on:** shared kernel only. **Used by:** the app composition root (authentication hook) and `organization` (active organization on the session).

Security notes: login answers the same for unknown accounts and wrong passwords (with equal hashing time); accounts lock for `LOGIN_LOCKOUT_MINUTES` after `LOGIN_LOCKOUT_THRESHOLD` failures; sessions expire after `SESSION_TTL_HOURS` or `SESSION_IDLE_MINUTES` idle; a password reset signs out every session; MFA codes cannot be replayed.

Known limitations (Phase 1): sign-in events are logged to the application log but not to the organization audit log (they are not organization-scoped); the breached-password check is an interface with no network implementation yet; an organization policy that *requires* MFA is planned.
