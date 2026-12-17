# platform

**Responsibility.** Plan entitlements and usage metering, organization API keys, files and object storage, and the read side of the audit log.

| Layer | Files |
|---|---|
| Domain | `domain/plans.ts` (free, growth, pro, business, trial = Pro limits) |
| Application | `entitlement-service.ts` (implements the organization module's `PlanLimits`), `api-key-service.ts`, `file-service.ts`, `audit-service.ts` |
| Infrastructure | `infrastructure/storage.ts` (`S3Storage` with presigned URLs, `LocalStorage` for development and tests) |
| Presentation | `presentation/routes.ts` (`/usage`, `/api-keys`, `/audit-logs`, `/files`) |
| Tests | `apps/api/test/platform.test.ts`, plus the isolation suites |

**Owns tables:** `entitlements`, `usage_counters`, `api_keys`, `api_key_brands`, `files`, `audit_logs` (writes go through the shared `audit()` helper inside each module's transaction).

**API keys.** Format `vmk_<prefix>_<secret>`; the secret is returned once, only its SHA-256 is stored. A key's permissions must be available ones that its creator holds; it can be limited to brands and given an expiry. Revoked, expired and unknown keys all answer `401`. Keys cannot call user-only endpoints (`/me`, MFA).

**Files.** Create (metadata + where to upload) → upload → complete (size verified) → download (short-lived URL). Allowed types: PNG, JPEG, GIF, WebP, PDF, CSV, TXT, XLSX; SVG and HTML are refused. Storage keys contain no user input. Storage use counts against the plan's `storage_bytes`.

Known limitations (Phase 1): no malware scanning yet (planned with the asset library); pending uploads that never complete are not cleaned up yet; billing is not connected (D-09: metering only).
