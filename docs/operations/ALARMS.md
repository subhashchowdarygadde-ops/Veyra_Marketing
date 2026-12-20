# Alarms

Status: **prepared, not applied.** The alarms are defined in [`infrastructure/aws/alarms.yaml`](../../infrastructure/aws/alarms.yaml) (CloudFormation, checked with `cfn-lint`). No AWS environment exists yet and the template must not be deployed without approval ([DEPLOYMENT.md](../deployment/DEPLOYMENT.md)). Every alarm notifies one SNS topic per environment; subscribe the on-call email (and later a chat integration) to it. Each alarm names its runbook in [RUNBOOKS.md](RUNBOOKS.md).

## Where the numbers come from

- **AWS metrics:** load balancer (5xx, latency, unhealthy targets), ECS (memory), RDS (CPU, storage, connections, write latency) and SES account reputation.
- **Application health line:** the worker task `ops:health` runs every minute and prints one JSON line, for example
  `{"msg":"ops_health","jobs_due":0,"jobs_oldest_due_secs":0,"jobs_failed":0,"webhooks_unprocessed":0,"webhooks_oldest_secs":0,"orgs_sending_paused":0,"accepted_today":1234,"bounced_hard_today":3,"complained_today":0,"bounce_rate_pct":0.243,"complaint_rate_pct":0}`.
  CloudWatch metric filters turn its fields into metrics. It reads the job queue directly and everything else through the `SECURITY DEFINER` function `app_ops_health()`, which returns platform totals only: no organization ids, names or addresses are logged. Rates are null below 200 accepted messages a day, so a quiet day does not alarm on one bounce.

## Alarm list

| Alarm | Fires when | Runbook |
|---|---|---|
| worker-heartbeat-missing | No health line for 5 minutes | W1 |
| queue-lag | A due job waited over 5 minutes, for 10 minutes | W2 |
| jobs-failed | Any job used all its attempts | W3 |
| delivery-webhooks-stuck | A provider webhook waited over 15 minutes, for 15 minutes | S5 |
| sending-paused | Any organization's sending is paused automatically | S1 |
| platform-bounce-rate | Hard bounces today over 3% of accepted | S2 |
| platform-complaint-rate | Complaints today over 0.08% of accepted | S3 |
| ses-reputation-bounce | SES account bounce rate over 4% (AWS reviews at 5%) | S2 |
| ses-reputation-complaint | SES account complaint rate over 0.08% (AWS reviews at 0.1%) | S3 |
| api-5xx | Over 2% of api responses are 5xx (with at least 50 requests), for 10 minutes | A1 |
| api-latency-p95 | api p95 over 1.5 s for 15 minutes | A2 |
| api-unhealthy | An api target fails its readiness check for 5 minutes | A1 |
| api-memory, worker-memory | Memory over 85% for 15 minutes | W2 |
| db-cpu | Database CPU over 80% for 15 minutes | D1 |
| db-storage | Free storage under the set number of bytes (about 15%) | D2 |
| db-connections | Over 80 connections for 10 minutes | D1 |
| db-write-latency (production) | Write latency over 50 ms for 10 minutes | D3 |

Thresholds are starting points. Review them after the first month of real traffic on staging.

## Verified

- `ops:health` is covered by the worker suite (`apps/worker/test/tasks.test.ts`): it runs as the application role, writes one line, holds no tenant fields, and computes rates only above the minimum volume.
- `app_ops_health()` is covered by the API isolation suite's check that every `SECURITY DEFINER` function has a fixed `search_path` and no `PUBLIC` execute right.
- The template passes `cfn-lint`. It has not been deployed, so the metric filters and alarms themselves are untested.
