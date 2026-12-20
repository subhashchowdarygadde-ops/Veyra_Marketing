# Runbooks

What to do when an alarm fires ([ALARMS.md](ALARMS.md)) or a customer reports a problem. Each runbook says how to confirm the problem, how to stop the damage first, how to fix it and how to close it. Commands assume the operator is on a machine that can reach the environment's database through the bastion or a Session Manager tunnel. **No AWS environment exists yet** (docs/deployment/DEPLOYMENT.md): these runbooks have been walked through against a local environment only, and are reviewed again on staging before launch.

General rules:

- **Stop the damage before finding the cause.** Pausing sending is always safe and reversible; deleting data is never a first step.
- **Write it down as you go** in the incident channel: time, what you saw, what you did. The post-incident note is built from it.
- **Customer data stays where it is.** Do not copy contacts, addresses or message content into tickets, chat or logs. Use organization ids and counts.
- **Never send on a customer's behalf** to test a fix. Use a test organization and the capture provider, or an SES simulator address.
- Severity: **SEV1** platform-wide outage, data exposure or SES account at risk; **SEV2** one feature down for many customers, or one large customer's sending stopped; **SEV3** everything else. SEV1 pages the on-call engineer and the founder at once.

Useful local commands:

```bash
# Platform health right now (the same numbers the alarms watch)
psql "$DATABASE_URL" -c "SELECT * FROM app_ops_health()"
# Last health lines from the worker
grep '"msg":"ops_health"' worker.log | tail -5
```

---

## Sending incidents

### S1. An organization's sending was paused automatically

**Alarm:** `sending-paused`. **Cause:** the organization's 7-day hard-bounce rate went over 5% or its complaint rate over 0.3% (sending policy, MSG-06). The customer also sees it on Home and in Settings › Sending.

1. **Confirm.** Find the organization and its numbers:
   ```sql
   SELECT organization_id, paused_at, pause_reason FROM sending_policies WHERE paused_at IS NOT NULL;
   SELECT day, accepted, bounced_hard, complained FROM send_reputation_daily
    WHERE organization_id = '<org id>' ORDER BY day DESC LIMIT 7;
   ```
2. **Contain.** Nothing to do: the pause already stops campaign and journey emails for that organization. Transactional system emails (sign-in, password reset) are not affected.
3. **Find the cause with the customer.** Usual causes: an old or bought list imported recently (check imports of the last 14 days and their consent source), a list without double opt-in, a misleading subject line. Ask them to remove the source and run a smaller campaign to engaged contacts first.
4. **Resume** only after the review, with a note that is kept in the audit log:
   ```bash
   DATABASE_URL=... pnpm --filter @veyra-marketing/api run ops:resume-sending -- <org id> "Reviewed with customer: removed imported list X, next send to 30-day engaged only"
   ```
   If the numbers were bad, also lower the send tier so the next days are limited:
   `pnpm --filter @veyra-marketing/api run ops:set-send-tier -- <org id> <tier> "<note>"`.
5. **Close.** Watch the organization's next send in the campaign report. If it pauses again, keep it paused and escalate to SEV2.

### S2. Platform bounce rate high (or SES bounce reputation high)

**Alarms:** `platform-bounce-rate` (over 3% today), `ses-reputation-bounce` (SES account over 4%; SES puts accounts under review at 5% and may pause at 10%). **Severity:** SEV1 if the SES alarm fires; one bad sender can put every customer's sending at risk.

1. **Confirm and find the senders.** Platform totals are in `app_ops_health()`. Organizations behind them:
   ```sql
   SELECT organization_id, accepted, bounced_hard, round(100.0 * bounced_hard / NULLIF(accepted, 0), 2) AS pct
     FROM send_reputation_daily WHERE day = current_date ORDER BY bounced_hard DESC LIMIT 10;
   ```
2. **Contain.** For each organization clearly over 5% that was not paused automatically yet (the automatic pause looks at 7 days, so a single large bad send can lag), pause it now:
   ```sql
   -- as the owner role; written to the audit log by the resume script later
   UPDATE sending_policies SET paused_at = now(), pause_reason = 'operator: bounce spike <date>' WHERE organization_id = '<org id>';
   ```
   Campaigns of that organization stop at their next batch.
3. **If the SES account itself is under review:** open the SES console's reputation dashboard, answer AWS's notice within its deadline with what was paused and why, and keep sending for other organizations unless AWS has paused the account (then follow S4).
4. **Fix.** As S1, step 3, with each paused organization.
5. **Close** when the SES bounce rate is back under 2% and the platform alarm has been OK for 24 hours. Post-incident note within 2 working days.

### S3. Complaint rate high (platform or SES)

**Alarms:** `platform-complaint-rate` (over 0.08% today), `ses-reputation-complaint` (over 0.08%; SES reviews at 0.1% and may pause at 0.5%). Complaints come back through SNS and suppress the contact automatically.

Same steps as S2, using `complained`. Complaints point at consent problems more than at list hygiene: check that the organization's unsubscribe link and RFC 8058 one-click header were present (they are added to every campaign email; confirm in the message log that the email was a campaign email and not a test send), and that the contacts had consent with a recorded source. If consent cannot be shown, keep the organization paused and escalate under the acceptable use policy.

### S4. Amazon SES paused or throttled the account

**Signs:** sends fail with `AccountSendingPausedException` or throttling errors; `jobs-failed` or `queue-lag` fire; customers see campaigns stuck in Sending.

1. **Confirm** in the SES console (account dashboard) and in the worker logs (`messaging:send` errors).
2. **Contain.** Message sends are retried with backoff, so nothing is lost while the account is paused. If the pause will last more than an hour, tell customers through the status page that sending is delayed. Do not move sending to another account or provider: that is against AWS terms and moves the problem.
3. **Fix.** Throttling: confirm the sending quota in SES and the platform's per-second rate in the sending settings; lower the rate or request a quota increase. Pause: follow AWS's notice (usually S2 or S3 first), then request reinstatement.
4. **Close** when the queue has drained (`jobs_due` back to normal, `queue-lag` OK). Check failed jobs (W3): sends that used all attempts are marked failed on the message and are not retried by themselves.

### S5. Delivery webhooks stuck

**Alarm:** `delivery-webhooks-stuck` (a provider webhook has waited more than 15 minutes). Bounces and complaints are recorded late, so suppression and the automatic pause lag behind.

1. **Confirm:** `SELECT count(*), min(received_at) FROM inbound_webhooks WHERE processed_at IS NULL;`
2. **Check the worker** (W1, W2): webhook processing is a normal job (`messaging:process_webhook`).
3. **Check for a poison webhook:** `SELECT id, result FROM inbound_webhooks WHERE processed_at IS NULL ORDER BY received_at LIMIT 5;` and the matching failed jobs. A webhook that fails every attempt keeps its row; fix the cause and re-queue it with the id.
4. **Check SNS:** if no webhooks arrive at all (count 0 but SES shows bounces), the SNS subscription may be unconfirmed or the endpoint refused. The webhook endpoint refuses unsigned or wrongly signed messages by design.

---

## Worker and jobs

### W1. Worker heartbeat missing

**Alarm:** `worker-heartbeat-missing` (no `ops_health` line for 5 minutes). Nothing scheduled runs: sends, journeys, imports, segments, system emails.

1. Check the ECS service: running task count, recent stops and their reason (out of memory, failed health check, image pull).
2. If tasks restart in a loop, read the first error in the task log. Common: the database is unreachable (the worker waits up to a minute, then exits), a missing environment variable (the config check names it), a migration not yet applied.
3. Roll back to the previous task definition if a release caused it. Jobs wait in the queue and run when the worker is back; nothing is lost.

### W2. Queue lag

**Alarm:** `queue-lag` (a due job has waited more than 5 minutes for 10 minutes).

1. Which jobs are waiting: `SELECT t.identifier, count(*), min(j.run_at) FROM graphile_worker._private_jobs j JOIN graphile_worker._private_tasks t ON t.id = j.task_id WHERE j.is_available AND j.run_at <= now() GROUP BY 1 ORDER BY 2 DESC;`
2. A large campaign creates many `messaging:send` jobs on purpose; lag during a launch is expected if the per-second rate limit is the bottleneck. It is a problem when system emails (`system_email:send`) or journey steps wait behind it.
3. Scale the worker service out (more tasks) or raise `WORKER_CONCURRENCY` within the database connection budget (D1). Check worker memory.

### W3. Jobs used all their attempts

**Alarm:** `jobs-failed`.

1. List them: `SELECT t.identifier, j.last_error, j.created_at FROM graphile_worker._private_jobs j JOIN graphile_worker._private_tasks t ON t.id = j.task_id WHERE j.attempts >= j.max_attempts ORDER BY j.id DESC LIMIT 20;`
2. Fix the cause (a bug: release a fix; a provider error: S4; bad data in one organization: tell the customer).
3. Retry a fixed job: `UPDATE graphile_worker._private_jobs SET attempts = 0, run_at = now(), last_error = NULL WHERE id = <id>;`, or remove it if the work is no longer wanted. Sends are idempotent (one message per contact and campaign), so a retried send never sends twice.

### W4. A campaign stays "Testing subject lines" (A/B test)

**Report:** a customer's campaign shows the testing notice long after the decision time.

1. Look at it: `SELECT status, ab_decide_at, ab_winner, ab_result FROM campaigns WHERE id = '<id>';` (as the app role with the tenant set, or through the campaign page) and its job: `SELECT run_at, attempts, last_error FROM graphile_worker.jobs WHERE key = 'campaign:<id>';`.
2. No job, or a failed one: the decision runs in the dispatch job. Fix the cause (W3), then requeue it by pausing and resuming the campaign in the app (resume schedules the next step). The decision and the release of the held recipients happen together in one transaction, so a retry never sends twice.
3. The winner is chosen from delivered emails only: if few test emails were delivered (S2), the reason says so and subject A goes out. That is expected, not a fault.

### W5. Conversions are not being credited

**Report:** Analytics shows conversions but none credited to email.

1. Credit needs a click on a campaign or journey email by the same contact within the 30 days before the conversion. Check that the recording system sends `contact.email`, `contact.id` or `contact.external_id`, and that click tracking was on for the emails.
2. A key that only has `conversions.write` does not see the contact or the credit in the answer (by design, security review F-6); give the integration `analytics.read` if it needs to.
3. Conversions are credited when recorded and never re-credited later.

---

## API and database

### A1. API errors or unhealthy targets

**Alarms:** `api-5xx`, `api-unhealthy`.

1. Errors carry a `request_id`; search the api log group for `"unhandled error"` and group by route.
2. `/health/ready` checks the database. If it fails on every task, go to D1.
3. If a release caused it, roll back the service to the previous task definition. Migrations so far only add columns, tables and functions, so the previous release runs on the new schema and a rollback does not need a database rollback. Keep it that way: a migration that removes or renames something ships one release after the code stops using it (Production readiness review, item R-07).

### A2. API slow

**Alarm:** `api-latency-p95`. Check database CPU and connections (D1) and Performance Insights' top queries; large exports and segment refreshes run in the worker, not in requests, so a slow request usually means a missing index or a lock.

### D1. Database CPU or connections high

1. Performance Insights: top SQL by load. Kill a runaway query only if it is a report or export: `SELECT pg_cancel_backend(<pid>);`.
2. Connections: api pools are sized by `DB_POOL_MAX` and worker pools by `WORKER_CONCURRENCY + 2`; more tasks multiply them. Scale in a runaway service before raising the database's limit.

### D2. Database storage low

1. Find the biggest tables: `SELECT relname, pg_size_pretty(pg_total_relation_size(oid)) FROM pg_class WHERE relkind IN ('r','p') ORDER BY pg_total_relation_size(oid) DESC LIMIT 10;`
2. Contact event partitions older than the retention period are dropped by the tracking maintenance task; confirm it runs. Raise allocated storage (RDS storage autoscaling should be on; this alarm means it reached its maximum).

### D3. Database failover or restore

**Failover** (Multi-AZ, production): automatic, 1–2 minutes. The api and worker reconnect by themselves; check W1 and A1 afterwards.

**Restore** (data lost or corrupted): follow [BACKUP_RESTORE.md](BACKUP_RESTORE.md). Decide the restore point first (the last moment the data was right), restore to a **new** instance, check it, then switch the services' `DATABASE_URL`. Never restore over the running database.

---

## Security incidents

### X1. Suspected account takeover or data exposure

**SEV1.** 1. Revoke the user's sessions (`UPDATE sessions SET revoked_at = now() WHERE user_id = '<id>' AND revoked_at IS NULL`) and their organization's API keys if they may be affected (the owner can also do this in Settings). 2. Keep the audit log as it is (it is append-only for the application). 3. Find what was read or changed from the audit log by actor and time. 4. Tell the customer what happened and what was affected, and follow the data-breach notification duties of the customer's jurisdiction (DPDP Act in India, GDPR 72-hour rule in the EU) with legal input.

### X2. A secret leaked (session secret, provider key, database password)

Rotate it in Secrets Manager and redeploy. Know what each key protects before rotating:

- `SESSION_SECRET` signs session cookies (everyone is signed out), and keys derived from it sign unsubscribe, preference, tracking and image links in emails, and seal customers' outbound webhook secrets. Rotate it with K1 so those keep working.
- `MFA_ENCRYPTION_KEY` seals authenticator secrets and DKIM private keys. Rotate it with K1, or two-step verification and DKIM signing break.
- Database passwords and provider keys can be rotated at any time with a redeploy.
- `ANTHROPIC_API_KEY` (only when the writing assist is on): revoke it in the Claude Console, set the new key and redeploy the API. Nothing is stored with it.

### K1. Rotate SESSION_SECRET or MFA_ENCRYPTION_KEY (R-05)

Routine (yearly) or after a leak (X2). Nothing is lost and no customer has to act; everyone is signed out once when SESSION_SECRET changes.

1. Generate the new value (`openssl rand -base64 48` for SESSION_SECRET, `openssl rand -base64 32` for MFA_ENCRYPTION_KEY).
2. In Secrets Manager, put the current value at the front of `SESSION_SECRET_PREVIOUS` (or `MFA_ENCRYPTION_KEY_PREVIOUS`), comma-separated, and set the new value. API and worker get the same values.
3. Redeploy the API and the worker. New secrets and links use the new value; old links and secrets still verify and open with the previous ones.
4. Run `pnpm --filter @veyra-marketing/api run ops:reseal-secrets` with the same configuration (a one-off task in the API's task definition). It prints counts only. `unreadable` must be empty; if not, the rows listed were sealed with a key that is no longer configured: put that key back in the previous list and run again. It is safe to run more than once.
5. MFA_ENCRYPTION_KEY: once step 4 reports no rows resealed on a second run, remove the old key from `MFA_ENCRYPTION_KEY_PREVIOUS` and redeploy.
6. SESSION_SECRET: keep the old value in `SESSION_SECRET_PREVIOUS` for at least 90 days, because unsubscribe links in emails already sent must keep working (they do not expire). After a leak, shorten this only with legal advice: a forged unsubscribe link can only unsubscribe someone, never read data.
7. Note the rotation in the security log with the date and the reason.
