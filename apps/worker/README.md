# worker

Background jobs on Graphile Worker (PostgreSQL queue). Connects as the application role, so row-level security applies.

| Task | When | What |
|---|---|---|
| `system_email:send` | enqueued by the API in the same transaction as the change | Account emails (verification, password reset, invitation) over SMTP: Mailpit locally, SES SMTP in AWS once approved. Malformed payloads are dropped; send failures retry with back-off. |
| `maintenance:cleanup` | hourly (minute 17) | Deletes expired sessions (after 7 days), used or expired one-time tokens, idempotency keys older than 24 hours. |

Configuration: `apps/worker/src/config.ts` (`EMAIL_TRANSPORT=log` prints emails instead of sending, refused in production). Tests: `apps/worker/test`.
