# Plan: adding an EU region (data residency)

Status: **design only**, nothing provisioned. Initial deployment is AWS Mumbai (`ap-south-1`) (D-01). This document lists what must exist so that an EU cell, for example Frankfurt (`eu-central-1`), can be added without restructuring the application, and what work the addition would take when a customer needs it.

## 1. Model: one complete stack per region ("cell")

Each cell has its own VPC, ECS services (web, api, worker), RDS PostgreSQL, S3 buckets, KMS keys, Secrets Manager entries, SES identities and configuration sets, CloudFront distribution and CloudWatch. An organization is pinned to exactly one cell by `organizations.data_region`. Customer personal data (contacts, events, messages, files, backups) never leaves its cell's jurisdiction.

```mermaid
flowchart LR
  User --> Router[Global sign-up / login router<br/>no contact data]
  Router -->|org.data_region = ap-south-1| IN[Cell ap-south-1<br/>web, api, worker, RDS, S3, SES]
  Router -->|org.data_region = eu-central-1| EU[Cell eu-central-1<br/>web, api, worker, RDS, S3, SES]
```

## 2. What Phase 1 builds now so this stays cheap later

| Built in Phase 1 | Why it matters for the EU cell |
|---|---|
| `CELL_ID` and `AWS_REGION` read from configuration; no region strings in application code (CI lint) | The same image runs in any region |
| `organizations.data_region` set at sign-up (default `ap-south-1`), shown in Settings | Every org already knows its home cell |
| Storage keys, queue names and URLs built from configuration, never from constants | Buckets and hosts differ per cell |
| UTC storage, time zone per org/user/contact | No dependency on server location |
| UUIDv7 ids (globally unique across cells) | Orgs can move between cells without id collisions |
| No cross-org or cross-cell queries anywhere | A cell is self-contained |

## 3. Infrastructure changes required when the EU cell is added

| # | Change | Notes / effort |
|---|---|---|
| 1 | Instantiate the IaC cell module with `region = eu-central-1`, `cell_id = eu1` | Same module as Mumbai; separate AWS account recommended |
| 2 | New RDS cluster, S3 buckets, KMS keys, Secrets Manager secrets in the EU | Backups and snapshot copies stay in the EU (e.g. second copy in `eu-west-1`) |
| 3 | SES in `eu-central-1`: production access request, domain identities, configuration sets, SNS/EventBridge event destinations to the EU cell's webhook endpoint; dedicated IPs if offered | Sending reputation is per region; EU customers warm up separately |
| 4 | Hostnames: `eu1.api.marketing.veyra.com` (cell-specific) and per-cell tracking/pages hosts; CloudFront distribution per cell | Customer CNAMEs point at their cell |
| 5 | **Global router**: a small service (or CloudFront function + lookup) that maps login/sign-up to the right cell. Stores only email → cell and org slug → cell | New component; the only cross-cell piece |
| 6 | Sign-up asks for "data location" (or derives it from billing country with an override) | UI + API change in onboarding |
| 7 | Third-party processors: confirm EU processing/endpoints for error tracking (Sentry EU region), AI provider, CAPTCHA, link scanning; update the sub-processor list | Some vendors need separate EU accounts |
| 8 | Operations: per-cell dashboards, alarms, on-call runbooks, deploy pipeline fans out to every cell | CI/CD change |
| 9 | Org migration runbook (Mumbai → EU) for existing customers: freeze, export/import by org, verify, switch `data_region`, purge source | Rare, audited, scripted |
| 10 | Legal: DPA region terms, records of processing, transfer assessments | Product owner / legal |

## 4. Cross-cell concerns to settle when the time comes

- **VEYRA Hub identity:** if Hub stores user identity centrally, its data location must be decided at ecosystem level.
- **VEYRA Sales integration:** events between Marketing and Sales must stay within the same region pairing, or the customer's DPA must cover the transfer.
- **Platform analytics for VEYRA staff:** aggregated, non-personal metrics only across cells.

## 5. Indicative cost

A second cell costs roughly the same as the first at the same size (see DEPLOYMENT.md §3: ≈ $400–450/month for an initial production cell in Mumbai; Frankfurt prices are within about 0–5%), plus the global router (≈ $10–30/month) and separate SES/dedicated IP costs.
