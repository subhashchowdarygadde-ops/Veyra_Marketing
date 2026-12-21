# Email Delivery Readiness

Last updated: 2026-12-21. Region: AWS Mumbai `ap-south-1`.

Summary: the email pipeline is **implemented and tested** with automated tests and a local mail capture. The **one real SES test email has not been sent**: the AWS credentials available to the build environment were rejected by AWS, so no SES call beyond a read-only check was made. Customer-facing and bulk sending stay **off** (`SENDING_MODE=capture` by default, `live` is refused by the configuration until it is approved).

## 1. What exists in the product

| Area | Status | Evidence |
|---|---|---|
| SES v2 adapter (send, domain identities with "bring your own DKIM", MAIL FROM subdomain) | Implemented, tested | `apps/api/src/modules/messaging/infrastructure/ses.ts`; messaging tests |
| Sending modes: `capture` (Test inbox, nothing delivered), `allowlist` (SES, only to `SENDING_ALLOWLIST`), `live` (refused) | Implemented, tested | `apps/api/src/config/env.ts`; ADR-0010 |
| Domain verification: DKIM (2048-bit key per domain, sealed at rest), SPF include, DMARC record check, MAIL FROM | Implemented, tested | Domain settings page; `sending-domains` tests |
| Bounces and complaints through SNS → signed webhook, suppression list, automatic pause on high rates | Implemented, tested | `sns.ts`, runbooks S1–S5 |
| Unsubscribe link and one-click `List-Unsubscribe` header | Implemented, tested | public unsubscribe routes |
| Send tiers for new organizations (daily caps grow with good results) | Implemented, tested | `SEND_TIERS_REVIEW_TASK` |
| Real delivery through SES to a real inbox | **Not verified** | See §2 |

## 2. The one SES test email

**Status: Blocked (prerequisite missing).** Approval to send exactly one internal test email was given on 2026-12-21.

What was checked before sending anything:

1. A read-only `GetAccount` call to SES v2 in `ap-south-1` with the AWS keys present in the build environment.
2. AWS answered `UnrecognizedClientException: The security token included in the request is invalid.` The keys are expired, revoked, or not AWS keys for this account.

Because of that, no identity was checked, no DNS was inspected against SES, and **no email was sent** (no SES message ID exists). No workaround was attempted, as instructed.

Prerequisites still to confirm (none can be confirmed without working credentials):

| Prerequisite | Status |
|---|---|
| Valid credentials for an IAM user limited to the SES test policy (`veyra-ses-test`, see [SES_TEST_SEND.md](../deployment/SES_TEST_SEND.md)) | **Pending External Input** |
| Sender domain identity verified in SES `ap-south-1` (DKIM records published) | Not Started (needs the domain and DNS access) |
| SPF include for the MAIL FROM subdomain and a DMARC record (`p=none` to start) | Not Started |
| Recipient address verified in SES (the account is in the sandbox) | Not Started |
| SES account still in the sandbox (expected; nothing to change) | Unknown until credentials work |

How to finish it (either way sends exactly one email to an internal address):

- **A. From your Mac (recommended):** follow [SES_TEST_SEND.md](../deployment/SES_TEST_SEND.md). Your keys never leave your computer. About 20 minutes plus DNS time.
- **B. From this environment:** add the `veyra-ses-test` user's keys as environment secrets (not in chat, not in the repository). Then the check, the single send and the delivery check are run here and the message ID is recorded below.

Result record (to fill in when sent): SES message ID — *none yet*; delivered to — *Pending External Input*; DKIM / SPF / DMARC results from the received headers — *pending*.

Cost: one email costs a small fraction of a cent (USD 0.10 per 1,000). The sandbox, the identity and the IAM user are free.

## 3. SES production access

**Status: Pending External Approval.** No request has been made, and none will be made without your approval. AWS reviews the request (usually within a day) and asks for: the use case, how lists are collected (opt-in), how bounces and complaints are handled (automatic suppression and pause, §1), and how unsubscribes work. A draft of that answer can be written from this document when you decide to apply.

## 4. Before any customer-facing or bulk sending

All of these must be true; none is today:

1. One real SES test email delivered and recorded (§2).
2. SES production access granted (§3).
3. Staging on AWS with the SNS bounce and complaint topic connected and test-fired (R-03, R-06).
4. Terms, Privacy Policy, Acceptable Use Policy and DPA approved by a lawyer ([LEGAL_AND_PRIVACY_READINESS.md](LEGAL_AND_PRIVACY_READINESS.md)).
5. Your written approval to set `SENDING_MODE=live` in production.
