# ADR-0011: Hosting on AWS ECS Fargate + RDS

Status: **Accepted** (17 Dec 2026, product owner: D-01). Initial region **AWS Mumbai (`ap-south-1`)**, chosen for cost efficiency. Nothing is provisioned [§41]; staging and production are created only after a separate cost approval.

**Options.** (a) Lightsail containers + Lightsail database. (b) ECS on Fargate + RDS PostgreSQL + S3 + CloudFront. (c) EKS.

**Decision.** (b) for staging and production; local Docker Compose for development.

**Reasoning.** Marketing needs a long-running worker scaled on queue depth, private networking to RDS, IAM roles for SES/S3, SNS webhooks, and per-service autoscaling. Lightsail containers lack IAM task roles and fine-grained autoscaling and would need a migration exactly when sending volume grows. EKS is operationally heavy for one team. Fargate on ARM (Graviton) cuts compute cost ~20%.

**Region.** Single region at launch with everything region-parameterised (IaC variables, S3 buckets, SES identities). Data residency is handled later by deploying additional regional *cells* (full stacks), with an org pinned to a cell; no cross-region database. See DEPLOYMENT.md for costs and D-01 for the region choice.

## Region-independence rules (so an EU cell needs no restructuring)

1. **No region literals in code.** Region, bucket names, SES identities, KMS keys, domains and endpoints come from configuration (`AWS_REGION`, `CELL_ID`, …). A CI grep fails on hard-coded region strings outside `infrastructure/`.
2. **Infrastructure as a module per cell.** IaC takes `region` and `cell_id` as inputs; a new cell is a new instance of the same module.
3. **Org pinned to a cell.** `organizations.data_region` is set at sign-up (default `ap-south-1`) and never changes silently; moving an org between cells is an explicit, audited export/import runbook.
4. **No cross-cell data dependencies.** Each cell has its own database, buckets, queues and email configuration. Only a thin global layer (sign-up router, status page; later Hub identity) is shared, and it stores no contact data.
5. **Region-aware integrations.** SES, S3 and KMS clients are created per configured region; provider webhooks point at the cell's own hostname (`{cell}.api.marketing.veyra.com`, aliased for the first cell).
6. **Backups stay in-jurisdiction.** Cross-region backup copies go to a region in the same jurisdiction as the cell (for Mumbai: Hyderabad `ap-south-2`, subject to cost approval).
7. **Time and locale never derive from the server region.** Everything is stored in UTC and displayed in the user/org/contact time zone.

The infrastructure changes needed to add an EU cell are listed in [EU_REGION_PLAN.md](../deployment/EU_REGION_PLAN.md).
