# Production readiness review (MVP launch)

The MVP launches after Phase 4 (decision D-04). This review lists what must be true before real customers send real email, what is done, and what is still waiting. Last reviewed **20 December 2026**.

**Verdict: not ready to launch yet.** The product (Phases 1–7) is built and tested, and the hardening work that can be done without an AWS account is done. Launch still needs the items marked **Blocked** below, most of which need a decision, money or outside help.

## Done

| Area | Evidence |
|---|---|
| Features of Phases 1–4 tested | DEVELOPMENT_PROGRESS.md; API, worker, database and end-to-end suites in CI on every pull request |
| Sign-in and tenant isolation reviewed, findings fixed | [SECURITY_REVIEW_2026-12.md](../security/SECURITY_REVIEW_2026-12.md) |
| Phases 5–7 reviewed, findings fixed; key rotation | [SECURITY_REVIEW_2026-12b.md](../security/SECURITY_REVIEW_2026-12b.md), PR #34 |
| Browser security headers (CSP, HSTS, frame protection) | PR #27 |
| Backup and restore drill, local | [BACKUP_RESTORE.md](BACKUP_RESTORE.md): 13.2 million rows restored in 76 s, all checks passed |
| Alarms defined | [ALARMS.md](ALARMS.md), `infrastructure/aws/alarms.yaml` (lint-checked, not deployed) |
| Health metrics from the application | `ops:health` worker task, tested |
| Runbooks for sending, worker, API, database and security incidents | [RUNBOOKS.md](RUNBOOKS.md) |
| Sending safety | Sending mode refuses live sending until configured; automatic pause on bounces and complaints; send tiers; suppression; one-click unsubscribe |
| Load test at MVP scale | [LOAD_TEST.md](../testing/LOAD_TEST.md) |
| Dependency audit | No high or critical findings (CI gate); moderate ones accepted in the security review (A-4) |

## Open items

The launch checklist with every external dependency is in [PRODUCTION_LAUNCH_READINESS.md](../launch/PRODUCTION_LAUNCH_READINESS.md).

| # | Item | Status | Needs |
|---|---|---|---|
| R-01 | External penetration test of sign-in and tenant isolation | **Blocked** | A testing firm and budget (typically USD 3,000–8,000 for this scope). Runs against staging. |
| R-02 | Legal pages: Terms of Service, Acceptable Use Policy, Data Processing Agreement, Privacy Policy, sub-processor list | **Pending External Approval** | Drafts of Terms, Privacy Policy and DPA are at `/legal/*` and linked from the app footer, marked as drafts; acceptance is recorded and asked again when a version changes; organization closure deletes an organization's data after 30 days (launch readiness). A lawyer must review them; the Acceptable Use Policy is not drafted. See [LEGAL_AND_PRIVACY_READINESS.md](../launch/LEGAL_AND_PRIVACY_READINESS.md). |
| R-03 | Staging environment on AWS Mumbai | **Blocked** | Approval of the cost estimate in [DEPLOYMENT.md](../deployment/DEPLOYMENT.md) and an AWS account. Then the infrastructure code is written and applied. |
| R-04 | Amazon SES production access and a first real test email | **Blocked** | The test send was approved on 2026-12-21, but the AWS credentials in the build environment were rejected, so no email was sent. See [EMAIL_DELIVERY_READINESS.md](../launch/EMAIL_DELIVERY_READINESS.md). Production access: pending your approval, then AWS. |
| R-05 | Key rotation without losing sealed secrets (re-seal webhook secrets, authenticator secrets and DKIM keys under a new key) | **Done** (Phase 8) | Previous keys in configuration, `ops:reseal-secrets`, runbook K1; `key-rotation.test.ts`. |
| R-06 | Alarms deployed on staging and each one test-fired once | Waiting on R-03 | — |
| R-07 | Release rule: a migration that removes or renames something ships one release after the code stops using it, so rollbacks never need a database rollback | Adopted (all 20 migrations so far are additive) | Written into the release procedure when CI/CD to AWS exists. |
| R-08 | Restore drill on RDS (point-in-time restore to a new instance, timed) | Waiting on R-03 | — |
| R-09 | Public status page and support contact | Not Started | Recommendation: Better Stack free plan, driven by real monitors ([MONITORING_AND_INCIDENT_MANAGEMENT.md](../launch/MONITORING_AND_INCIDENT_MANAGEMENT.md) §2). Needs your choice and staging. |
| R-10 | On-call: who receives alarms, and the escalation order | Pending External Input | Table and severity levels written; names and contacts left for you to fill ([MONITORING_AND_INCIDENT_MANAGEMENT.md](../launch/MONITORING_AND_INCIDENT_MANAGEMENT.md) §4). |
| R-11 | Error tracking (Sentry, decision D-07) connected | Implemented, not connected | API, worker and browser reporting with scrubbing, tested. Needs a free Sentry account and its DSN in the environment's secrets. |
| R-12 | Certificates for customers' landing page domains (on-demand TLS at the pages edge, issued only for hosts verified in `page_domains`) | **Blocked** | Pages hosting in AWS (approval and budget). Domain verification and serving by host work and are tested; without certificates, customer domains serve only over plain http in tests. |

## How this review is updated

Re-run before launch: walk every open item, attach evidence (a link, a test run, a drill result) and change its status. Do not mark an item done without the evidence.
