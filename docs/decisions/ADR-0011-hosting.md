# ADR-0011: Hosting on AWS ECS Fargate + RDS

Status: **Proposed** (17 Dec 2026). Region is [Open] D-01. Nothing is provisioned [§41].

**Options.** (a) Lightsail containers + Lightsail database. (b) ECS on Fargate + RDS PostgreSQL + S3 + CloudFront. (c) EKS.

**Decision.** (b) for staging and production; local Docker Compose for development.

**Reasoning.** Marketing needs a long-running worker scaled on queue depth, private networking to RDS, IAM roles for SES/S3, SNS webhooks, and per-service autoscaling. Lightsail containers lack IAM task roles and fine-grained autoscaling and would need a migration exactly when sending volume grows. EKS is operationally heavy for one team. Fargate on ARM (Graviton) cuts compute cost ~20%.

**Region.** Single region at launch with everything region-parameterised (IaC variables, S3 buckets, SES identities). Data residency is handled later by deploying additional regional *cells* (full stacks), with an org pinned to a cell; no cross-region database. See DEPLOYMENT.md for costs and D-01 for the region choice.
