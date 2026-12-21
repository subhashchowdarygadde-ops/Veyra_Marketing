# AWS Staging Cost Estimate

Last updated: 2026-12-21. **Status: Pending External Approval.** Nothing has been provisioned, no paid resource exists, and no infrastructure change will be made without your explicit approval.

Region: Mumbai `ap-south-1`. Prices are on-demand USD from public AWS price lists (December 2026), before tax. Confirm in the AWS Pricing Calculator before approving. The full topology and the production and growth estimates are in [DEPLOYMENT.md](../deployment/DEPLOYMENT.md) §1–§4.

## 1. Staging, monthly

| Item | Size | Always on | Scheduled off outside working hours |
|---|---|---|---|
| Compute (ECS Fargate, ARM) | web, api, worker: 1 task each, 0.25 vCPU / 0.5 GB | ≈ $20 | ≈ $8 |
| Database (RDS PostgreSQL 16) | db.t4g.micro, single-AZ, 20 GB gp3, 7-day backups | ≈ $18 | ≈ $10 (storage still billed) |
| Application Load Balancer | 1 | ≈ $20 | ≈ $20 |
| VPC endpoints instead of a NAT gateway | S3 (free), ECR, Secrets, Logs | ≈ $15 | ≈ $15 |
| CloudFront + WAF (managed rules) | low traffic | ≈ $10 | ≈ $10 |
| S3 + data transfer | assets, imports | ≈ $2 | ≈ $2 |
| CloudWatch logs, metrics, alarms | 14-day log retention | ≈ $10 | ≈ $8 |
| Secrets Manager, KMS key, ECR | | ≈ $5 | ≈ $5 |
| Amazon SES | sandbox, test emails only | < $1 | < $1 |
| **Total** | | **≈ $85–100** | **≈ $50–60** |

Not included: domain registration (≈ $10–15 a year), AWS support plan (Basic is free), Sentry and the status page (free plans), public IPv4 addresses ($3.65 each a month; the design avoids them).

## 2. One-off and usage costs

- One SES test email: a small fraction of a cent.
- External penetration test (R-01): USD 3,000–8,000, not AWS.
- Data transfer out of AWS beyond the free monthly allowance is billed per GB; staging traffic is expected to stay inside it.

## 3. Cost guardrails proposed for the staging account

1. AWS Budgets alerts at USD 75 and USD 120 a month (budget alerts cost nothing or close to it; confirm on the Budgets page).
2. Cost anomaly detection on (free).
3. A separate AWS account for staging, so production and staging bills never mix.
4. The scheduler that stops tasks and the database outside working hours (§1).

## 4. Initial production, for reference

≈ USD 400–450 a month on the same design with Multi-AZ RDS (db.t4g.medium), two tasks per service and a NAT gateway; see DEPLOYMENT.md §3. Not requested now.

## 5. Approval

| Decision | Status |
|---|---|
| Approve staging at ≈ USD 85–100 a month (or ≈ 50–60 scheduled) | Pending External Approval |
| Provide an AWS account for staging (separate from production) | Pending External Input |
| Then: infrastructure code written in `infrastructure/aws/` and applied only after a second approval of the plan output | Not Started |
