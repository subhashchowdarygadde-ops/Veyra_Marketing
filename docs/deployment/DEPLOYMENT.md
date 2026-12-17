# Hosting Architecture and Cost Estimates

Status: **design for approval only.** No AWS resources are provisioned, no paid services are created, and no production credentials are used [§41]. All prices are on-demand USD estimates from public price lists and third-party price trackers (Dec 2026) and must be confirmed in the AWS Pricing Calculator before approval. Taxes not included.

**Region (accepted, D-01): AWS Mumbai `ap-south-1`** for staging and initial production, with a region-independent design so EU and other cells can be added later.

## 1. Target topology (per region cell) — [ADR-0011](../decisions/ADR-0011-hosting.md)

```mermaid
flowchart TB
  U[Browsers / contacts / integrations] --> CF[CloudFront + AWS WAF]
  CF --> ALB[Application Load Balancer]
  CF -->|static, landing pages cache| S3P[(S3 public runtime cache)]
  ALB --> WEB[ECS Fargate: web<br/>Next.js]
  ALB --> API[ECS Fargate: api]
  WRK[ECS Fargate: worker<br/>autoscale on queue lag] --> RDS
  API --> RDS[(RDS PostgreSQL 16<br/>Multi-AZ in prod)]
  API --> S3[(S3 private: assets, imports, exports)]
  WRK --> S3
  WRK --> SES[Amazon SES]
  SES --> SNS[SNS → HTTPS webhook] --> ALB
  API --> SM[Secrets Manager / KMS]
  WRK --> SM
  API & WRK & WEB --> CW[CloudWatch logs, metrics, alarms]
```

- Compute: ECS on Fargate, **ARM64 (Graviton)**, images in ECR, one image for api/worker (command differs).
- Database: RDS PostgreSQL 16, gp3 storage, automated backups + PITR, Performance Insights; Multi-AZ in production.
- Edge: CloudFront for the app's static assets, public runtime pages and tracking; WAF managed rules + rate rules.
- Network: private subnets for tasks and RDS; one NAT gateway per environment (prod: consider two for AZ resilience later) or VPC endpoints for S3/ECR/Secrets/CloudWatch to reduce NAT traffic.
- Secrets: Secrets Manager; KMS CMK per environment.
- IaC: Terraform or AWS CDK in `infrastructure/aws/` (written in Phase 8 or earlier on approval; never applied without approval).
- Environments: `development` (local Docker Compose: Postgres, Mailpit, MinIO, web, api, worker), `staging` (AWS, separate account), `production` (AWS, separate account).

## 2. Lightsail vs ECS Fargate

| Criterion | Lightsail containers + DB | ECS Fargate + RDS |
|---|---|---|
| Entry cost | Lower and flat (bundles) | Higher (ALB, NAT) |
| IAM task roles (SES/S3 without static keys) | No | Yes |
| Separate autoscaling for worker on queue depth | Limited | Yes |
| Private networking to DB, VPC endpoints | Limited | Yes |
| Multi-AZ DB, PITR, Performance Insights | Basic | Full |
| Migration later | Required as volume grows | None |

**Recommendation:** Fargate for staging and production. If staging cost is a concern, staging can run on a single small Fargate task set with a single-AZ micro DB and be **scheduled off outside working hours** (≈ 60% saving), instead of using a different platform.

## 3. Cost estimates (monthly, region ap-south-1 Mumbai; Frankfurt is ~0–5% different, N. Virginia ~10–25% cheaper)

Unit assumptions: Fargate ARM ≈ $0.034/vCPU-h and $0.0037/GB-h (Mumbai x86 ≈ $0.0426/$0.0047, ARM ~20% lower); RDS db.t4g.small ≈ $31/mo single-AZ (Mumbai); ALB ≈ $18/mo + LCUs; NAT gateway ≈ $41/mo + $0.056/GB; public IPv4 $3.65/mo each.

| Item | Development | Staging | Initial production | Growth (≈ 2k orgs, 50M sends/mo) |
|---|---|---|---|---|
| Compute (Fargate ARM) | $0 (local) | 3 tasks × 0.25 vCPU/0.5 GB ≈ $20 (≈ $8 if scheduled off-hours) | api 2×(0.5/1 GB), web 2×(0.25/0.5), worker 2×(0.5/1) ≈ $75 | api 4×(1/2), web 3×(0.5/1), worker 6×(1/2) ≈ $500 |
| Database (RDS PostgreSQL) | $0 | db.t4g.micro single-AZ + 20 GB ≈ $18 | db.t4g.medium Multi-AZ + 100 GB gp3 + backups ≈ $160 | db.r7g.large Multi-AZ + 1 TB + read replica ≈ $900 |
| Load balancer | — | ALB ≈ $20 | ALB ≈ $25 | ALB ≈ $60 |
| NAT / endpoints | — | none (VPC endpoints ≈ $15) | NAT ≈ $50 | 2 NAT + endpoints ≈ $150 |
| CloudFront + WAF | — | ≈ $10 | ≈ $30 | ≈ $150 |
| S3 + data transfer | — | ≈ $2 | ≈ $15 | ≈ $120 |
| CloudWatch logs/metrics/alarms | — | ≈ $10 | ≈ $40 | ≈ $200 |
| Secrets Manager, KMS, ECR | — | ≈ $5 | ≈ $10 | ≈ $25 |
| Error tracking (Sentry SaaS, D-07) | free tier | free tier | ≈ $0–30 | ≈ $100 |
| **AWS infrastructure total** | **≈ $0** | **≈ $85–100** (≈ $50 if scheduled) | **≈ $400–450** | **≈ $2,200–2,500** |

Compute savings plans (1-year) cut Fargate/RDS costs ~20–30% once usage is steady.

## 4. Usage-based messaging and service costs (separate from infrastructure)

| Service | Unit price (Dec 2026) | Example |
|---|---|---|
| Amazon SES email | $0.10 / 1,000 à la carte; Essentials plan (default for new accounts) $0.16 / 1,000 incl. deliverability dashboard; + $0.12/GB attachments/data | 1M emails ≈ $100–160; 50M ≈ $5,000–8,000 |
| SES dedicated IP | $24.95/IP/month (standard) or managed ($15/mo + $0.08/1,000) | Offer on Business plan; 2–4 IPs per pool |
| SMS | Varies widely by country and route (e.g. ≈ $0.0075–0.01/msg US; several × more in many countries) plus registration fees (10DLC in US, DLT in India, sender ID in others) | Pass through at cost-plus |
| WhatsApp Business | Meta per-message pricing by country and category (marketing vs utility) + BSP fee | Pass through |
| Social APIs | X API: ≈ $0.015 per post created, ≈ $0.20 per post containing a URL; Meta/LinkedIn/TikTok free but need app review | X support as paid add-on or omitted |
| AI (LLM) | Per-token pricing of chosen provider | Metered credits per plan; hard caps |
| CAPTCHA, link-safety, email validation | Per-call adapters | Optional |

## 5. Release procedure (planned)

CI green (lint, typecheck, unit, DB, API, E2E, audit) → images tagged with commit SHA → migrations as one-off task (expand → migrate → contract; backward compatible) → rolling deploy (web, api, worker) with health checks `/health/live`, `/health/ready` → smoke tests → automatic rollback on alarm. Database rollbacks are roll-forward migrations.

## 6. Backup and recovery

RDS automated backups with PITR (35 days in prod), daily snapshot copied to a second region within the same jurisdiction, S3 versioning on private buckets, quarterly restore drill measured against **RPO 5 min / RTO 1 h**, documented runbooks (Phase 8).
