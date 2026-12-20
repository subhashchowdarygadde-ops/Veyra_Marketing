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

| # | Item | Status | Needs |
|---|---|---|---|
| R-01 | External penetration test of sign-in and tenant isolation | **Blocked** | A testing firm and budget (typically USD 3,000–8,000 for this scope). Runs against staging. |
| R-02 | Legal pages: Terms of Service, Acceptable Use Policy, Data Processing Agreement, Privacy Policy, sub-processor list | **Blocked** | A lawyer. The product links to them from sign-up and the footer once they exist. |
| R-03 | Staging environment on AWS Mumbai | **Blocked** | Approval of the cost estimate in [DEPLOYMENT.md](../deployment/DEPLOYMENT.md) and an AWS account. Then the infrastructure code is written and applied. |
| R-04 | Amazon SES production access and a first real test email | **Blocked** | The decision on the SES test send ([SES_TEST_SEND.md](../deployment/SES_TEST_SEND.md)); AWS approves production access after a request describing the use. |
| R-05 | Key rotation without losing sealed secrets (re-seal webhook secrets, authenticator secrets and DKIM keys under a new key) | **Done** (Phase 8) | Previous keys in configuration, `ops:reseal-secrets`, runbook K1; `key-rotation.test.ts`. |
| R-06 | Alarms deployed on staging and each one test-fired once | Waiting on R-03 | — |
| R-07 | Release rule: a migration that removes or renames something ships one release after the code stops using it, so rollbacks never need a database rollback | Adopted (all 20 migrations so far are additive) | Written into the release procedure when CI/CD to AWS exists. |
| R-08 | Restore drill on RDS (point-in-time restore to a new instance, timed) | Waiting on R-03 | — |
| R-09 | Public status page and support contact | Not started | A choice of status page service (free tiers exist). |
| R-10 | On-call: who receives alarms, and the escalation order | Not started | Names and phone numbers; with one engineer, the founder is the backup. |
| R-11 | Error tracking (Sentry, decision D-07) connected | Not started | A Sentry account (free tier first). The adapter is planned; no DSN is configured. |
| R-12 | Certificates for customers' landing page domains (on-demand TLS at the pages edge, issued only for hosts verified in `page_domains`) | **Blocked** | Pages hosting in AWS (approval and budget). Domain verification and serving by host work and are tested; without certificates, customer domains serve only over plain http in tests. |

## How this review is updated

Re-run before launch: walk every open item, attach evidence (a link, a test run, a drill result) and change its status. Do not mark an item done without the evidence.
