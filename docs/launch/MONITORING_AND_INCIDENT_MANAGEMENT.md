# Monitoring and Incident Management

Last updated: 2026-12-21.

## 1. Error monitoring (Sentry)

**Status: Implemented and tested; not connected.** No Sentry account exists yet and no DSN is configured, so nothing is sent anywhere.

| Part | What is reported | Code |
|---|---|---|
| API | Unhandled errors in requests (answered with a generic 500), unhandled promise rejections, uncaught exceptions. Expected client errors (4xx) are not reported. | `apps/api/src/shared/error-reporting.ts`, `src/app.ts`, `src/server.ts` |
| Worker | Failed jobs (with the task name), unhandled rejections, uncaught exceptions | `apps/worker/src/main.ts` |
| Browser | Uncaught errors and rejected promises in the web app | `apps/web/src/components/error-monitoring.tsx`, `src/lib/error-reporting.ts` |

**Scrubbing** (before anything leaves the process or browser):

- Sentry's own collection is turned off for user details, cookies, headers, bodies and query strings.
- Requests are reduced to method and path. Users are reduced to an id (API) or removed (browser).
- Email addresses, `Bearer`/`Basic` tokens, VEYRA API keys, webhook secrets and any 40+ character token in messages and breadcrumbs are masked. Values under keys such as `password`, `token`, `secret`, `cookie`, `authorization`, `api_key`, `card`, `cvv` are replaced with `[redacted]`. Local variables in stack frames are dropped. Browser console output and typed input are never included.
- Tests: `apps/api/test/error-reporting.test.ts` (scrubbing, a 500 reaches the reporter without request data, 4xx is not reported).

**Tags:** `environment` (development / staging / production), `release` (set to the git commit at deploy), `service` (api / worker / web).

**What you need to do:** create a free Sentry account (Developer plan: 1 user, 5,000 errors a month, 30-day retention; Team plan is USD 26–29 a month and is **not** needed now), create one project, and add its DSN as `SENTRY_DSN` and `NEXT_PUBLIC_SENTRY_DSN` in the environment's secrets. No paid plan will be bought without your approval. Choose the **EU or US data region** when creating the organization; the Privacy Policy must name it.

## 2. Status page

**Recommendation: Better Stack, free plan** (USD 0): 10 monitors and 1 public status page, with email and Slack alerts. Its status page is driven by its own monitors, so it only shows "operational" when checks actually pass, which meets the rule that the page must not claim all-operational without monitoring data.

- Monitors to create: `GET https://<api>/health/ready` (database reachable), `GET https://<web>/` and the tracking endpoint, each every 3 minutes.
- Custom domain `status.<your domain>`: confirm on sign-up whether it is in the free plan; extra status pages cost USD 12–15 a month.
- Alternative: Instatus (free Starter plan; Pro USD 15–20 a month).

**Status: Not Started** — needs your choice and an account (no cost on the free plan). It cannot show real data until staging or production exists.

## 3. Alarms and runbooks (existing)

- Alarm list with thresholds: [ALARMS.md](../operations/ALARMS.md) (API errors, latency, worker heartbeat, queue lag, failed jobs, bounce and complaint rates, database CPU/storage). Deployed and test-fired: **waiting on staging** (R-06).
- Runbooks: [RUNBOOKS.md](../operations/RUNBOOKS.md) — sending incidents (S1–S5), worker and jobs (W1–W5), API and database (A1, A2, D1–D3), security incidents and key rotation (X1, X2, K1).
- Health endpoints: `/health/live`, `/health/ready`.

## 4. On-call and escalation

All names and contact details below are **Pending External Input**. None have been invented.

| Role | Name | Phone | Email | Hours |
|---|---|---|---|---|
| Primary on-call | Pending External Input | Pending External Input | Pending External Input | Pending External Input |
| Secondary / backup | Pending External Input | Pending External Input | Pending External Input | Pending External Input |
| Escalation (founder / owner) | Pending External Input | Pending External Input | Pending External Input | Pending External Input |
| AWS support plan | Pending External Input (Basic is free; check current prices for paid plans) | — | — | — |
| Customer support contact (shown on the status page) | Pending External Input | — | Pending External Input | — |

Severity levels (proposed):

| Level | Example | First response | Who is told |
|---|---|---|---|
| SEV-1 | App down, data exposure, email sent to wrong recipients | 15 minutes, any hour | Primary, then escalation; status page incident; customers if data is affected |
| SEV-2 | Sending paused for many organizations, worker stuck, high error rate | 1 hour in working hours | Primary; status page if customers see it |
| SEV-3 | One feature broken for one organization | Next working day | Ticket |

After a SEV-1 or SEV-2: a written review within five working days, using the runbook's checklist.
