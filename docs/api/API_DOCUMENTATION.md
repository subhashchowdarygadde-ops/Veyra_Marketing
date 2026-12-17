# API Conventions and Core Endpoints

VEYRA Marketing follows the ecosystem **API Standards v0.1** published by VEYRA Sales (`docs/integration-contracts/api-standards.md`). This document restates the rules that matter here and lists the planned endpoints. The OpenAPI 3.1 document will be generated from Zod schemas in `packages/contracts` and served at `/api/v1/openapi.json`; this file is the human index.

## 1. Conventions

| Topic | Rule |
|---|---|
| Base URL | `https://api.marketing.veyra.com/v1` (app's own calls go through `/api/v1` on the web origin) |
| Format | JSON UTF-8; snake_case fields; UUID string ids; timestamps ISO 8601 UTC (`2026-12-17T09:30:00Z`); money as decimal string + currency |
| Auth | Browser: session cookie + CSRF header. Integrations: `Authorization: Bearer vm_live_…` API keys (scoped) or Hub OAuth tokens (later). Public runtime: publishable keys (`vm_pub_…`, origin-locked) or signed tokens |
| Tenant | Always from the principal. Never from a header or body field alone |
| Versioning | Major in path; additive changes non-breaking; breaking → `/v2` with ≥ 6 months overlap, `Deprecation` and `Sunset` headers |
| Actions | `POST /{resource}/{id}/{action}`: `/campaigns/{id}/schedule`, `/journeys/{id}/publish` |
| Envelope | `{ "data": …, "meta": { "request_id", "next_cursor", "has_more" } }` |
| Errors | `{ "error": { "code", "message", "details": [{ "field", "code", "message" }], "request_id" } }` with the standard codes (`validation_failed` 422, `unauthenticated` 401, `forbidden` 403, `not_found` 404, `conflict` 409, `invalid_state_transition` 409, `idempotency_mismatch` 422, `rate_limited` 429, `internal_error` 500); Marketing adds `sending_not_allowed` (409, readiness/consent/reputation block) and `limit_exceeded` (402, plan limit) |
| Pagination | Cursor: `?limit` (default 25, max 100), `?cursor` |
| Filtering/sorting | `?filter[field]=v`, `?filter[field][gte]=…`, `?sort=-created_at,name` (whitelisted per resource) |
| Idempotency | `Idempotency-Key` header required on POSTs that create contacts in bulk, send, schedule, track events; stored 24 h with request hash |
| Concurrency | `version` field or `If-Match` ETag on updates of editable aggregates → 409 on mismatch |
| Rate limits | Per API key and per org: default 100 req/s burst, 20 req/s sustained for REST; 1,000 events/s for `/track` batch; headers `RateLimit-Limit/Remaining/Reset` |
| Bulk | Bulk endpoints accept ≤ 1,000 items synchronously; larger work returns `202` with a job resource (`/jobs/{id}`) |
| Webhooks | See §4 |

## 2. Core endpoints (v1)

`P0` unless marked. Permissions in brackets come from the permission catalogue (SECURITY.md §3).

### Identity and organization (app API only)
| Method | Path | Notes |
|---|---|---|
| POST | `/auth/signup`, `/auth/login`, `/auth/logout`, `/auth/mfa/verify`, `/auth/password/forgot`, `/auth/password/reset`, `/auth/email/verify` | Rate-limited, uniform responses to avoid account enumeration |
| GET/PATCH | `/me`, `/me/sessions`, `DELETE /me/sessions/{id}` | |
| POST/GET/PATCH | `/organizations`, `/organization` (current) | [org.settings.manage] |
| GET/POST/PATCH/DELETE | `/members`, `/invitations`, `/roles`, `/teams`, `/brands` | [org.members.manage], [org.roles.manage] |
| GET | `/audit-logs` | [org.audit.read] |
| GET/POST/DELETE | `/api-keys` | [developers.manage] |
| GET | `/usage`, `/entitlements` | |

### Audience
| Method | Path | Notes |
|---|---|---|
| GET/POST | `/contacts` | List with search/filter; create (upsert by identifier with `?upsert=true`) [contacts.read/write] |
| GET/PATCH/DELETE | `/contacts/{id}` | DELETE = erase (DSR) [contacts.delete] |
| POST | `/contacts/bulk` | ≤ 1,000 upserts, idempotent |
| POST | `/contacts/{id}/merge` | body: `merge_ids[]` |
| GET | `/contacts/{id}/timeline`, `/contacts/{id}/consents`, `/contacts/{id}/journeys`, `/contacts/{id}/messages` | |
| POST | `/contacts/{id}/consents` | Record consent/withdrawal with basis and evidence |
| POST | `/contacts/{id}/export` | DSR access export (job) |
| GET/POST/PATCH | `/custom-fields`, `/tags`, `/lists`, `/lists/{id}/members` | |
| POST | `/imports` → `/imports/{id}/mapping` → `/imports/{id}/start`; GET `/imports/{id}`, `/imports/{id}/errors` | Upload via presigned URL from `/files/uploads` |
| GET/POST/PATCH | `/segments`, `/segments/{id}` | |
| POST | `/segments/estimate` | Rule JSON → count + sample (no save) |
| GET | `/segments/{id}/members` | |
| GET/POST | `/suppressions`, `DELETE /suppressions/{id}` | [compliance.manage] |
| GET/POST/PATCH | `/subscription-topics` | |
| POST | `/exports` | Contacts/segment export job [contacts.export] |

### Tracking (public/integration)
| Method | Path | Auth |
|---|---|---|
| POST | `/track` (single or batch ≤ 500) | API key (server) or publishable key (browser, P1) |
| POST | `/identify` | Links `anonymous_id` to a contact identifier |
| GET/POST | `/event-definitions` | |

### Forms
| Method | Path | Notes |
|---|---|---|
| GET/POST/PATCH | `/forms`, `/forms/{id}`, `POST /forms/{id}/publish` | |
| GET | `/forms/{id}/submissions` | |
| POST | `/public/forms/{public_key}/submit` | Public runtime; origin allow-list, spam checks, idempotent per submission token |
| GET | `/public/confirm/{token}` | Double opt-in confirmation |

### Content
| Method | Path |
|---|---|
| GET/POST/PATCH | `/templates`, `/saved-blocks`, `/content/{id}/versions` |
| POST | `/content/render-preview` (document + contact id → HTML) |
| GET/POST/DELETE | `/assets`, `/asset-folders` (P1), `/brand-kits` (P1) |

### Campaigns and messaging
| Method | Path | Notes |
|---|---|---|
| GET/POST/PATCH | `/campaigns`, `/campaigns/{id}` | |
| POST | `/campaigns/{id}/duplicate`, `/test-send`, `/readiness`, `/submit-for-review`, `/approve`, `/reject`, `/schedule`, `/send-now`, `/pause`, `/resume`, `/cancel`, `/archive` | State transitions validated by domain; `schedule`/`send-now` require `Idempotency-Key` and the `expected_recipient_count` echo for large sends |
| GET | `/campaigns/{id}/report`, `/campaigns/{id}/recipients`, `/campaigns/{id}/links` | |
| GET/POST | `/sending-domains`, `POST /sending-domains/{id}/verify`, `/sender-identities` | |
| GET/POST/PATCH | `/channels` (connections) | [channels.manage] |
| POST | `/webhooks/providers/{provider}/{connection_id}` | Provider callbacks; signature verified; stored then processed |
| GET | `/r/{token}` (click), `/o/{token}.gif` (open), `/u/{token}` (unsubscribe GET page), `POST /u/{token}` (RFC 8058 one-click) | Public runtime |

### Journeys
| Method | Path |
|---|---|
| GET/POST/PATCH | `/journeys`, `/journeys/{id}` (draft definition) |
| POST | `/journeys/{id}/validate`, `/publish`, `/pause`, `/resume`, `/archive`, `/test-run` |
| GET | `/journeys/{id}/versions`, `/journeys/{id}/report`, `/journeys/{id}/runs?status=failed`, `/journey-runs/{id}` (trace) |
| POST | `/journey-runs/{id}/retry`, `/journey-runs/{id}/cancel` |
| GET | `/playbooks` |

### Analytics, Home, integrations
| Method | Path |
|---|---|
| GET | `/analytics/overview`, `/analytics/campaigns`, `/analytics/audience`, `/analytics/journeys`, `/analytics/forms`, `/metric-definitions` |
| GET/POST | `/saved-reports` (P1) |
| GET | `/home/attention`, `/home/upcoming` |
| GET/POST/PATCH/DELETE | `/webhook-subscriptions`, GET `/webhook-subscriptions/{id}/deliveries`, POST `/webhook-deliveries/{id}/replay` |
| GET/POST | `/app-connections` (VEYRA Sales, P2) |
| POST | `/inbound/veyra/{app}` | Signed ecosystem events |
| GET | `/jobs/{id}`, `/search?q=` |

## 3. Example: create or update a contact with consent

```http
POST /v1/contacts?upsert=true
Authorization: Bearer vm_live_…
Idempotency-Key: 6b1e…
Content-Type: application/json

{
  "email": "ana@example.de",
  "first_name": "Ana",
  "country": "DE",
  "locale": "de-DE",
  "time_zone": "Europe/Berlin",
  "attributes": { "plan_interest": "pro" },
  "consents": [
    { "channel": "email", "topic": "newsletter", "status": "granted",
      "basis": "consent", "source": "api", "evidence": { "text": "Yes, send me the newsletter", "captured_at": "2026-12-17T09:30:00Z" } }
  ]
}
```

```json
{ "data": { "id": "0193f3c2-…", "email": "ana@example.de", "created": true, "marketable": { "email": true } },
  "meta": { "request_id": "req_01…" } }
```

## 4. Webhooks

**Outbound** (to customer endpoints and VEYRA apps): ecosystem envelope ([EVENT_CATALOG.md](../integration-contracts/EVENT_CATALOG.md)); header `X-Veyra-Signature: t=<unix>,v1=<hex HMAC-SHA256 of "t.body">`; receivers reject skew > 5 min; at-least-once; retries with exponential backoff and jitter for 72 h (1 m, 5 m, 30 m, 2 h, 6 h, 12 h…); subscription auto-disabled after 72 h of continuous failure with an alert; delivery log 30 days; manual replay.

**Inbound provider webhooks:** verified with the provider's mechanism (SNS signature for SES, HMAC for others), stored raw in `inbound_webhooks` before any processing, processed by idempotent jobs keyed on provider event id, retained 14 days.

**Inbound VEYRA events:** same signature scheme with a per-connection secret; deduped on `event_id`.
