# Phase 3 exit: one test email through Amazon SES

Phase 3 ends with one internal email sent through Amazon SES to an address on the allow list, approved by the product owner first. This runbook does it from your own computer, so your AWS keys stay with you. Expect about 20 minutes, plus however long your DNS takes to update.

Cost: SES charges about USD 0.10 per 1,000 emails, so one test costs a tiny fraction of a cent. The SES sandbox, DNS records and the IAM user cost nothing. Nothing is left running afterwards.

## What it proves

- The app registers a sending domain with SES, using its own DKIM key (SES "bring your own DKIM") and a MAIL FROM subdomain.
- The DNS records the app shows are the ones SES checks.
- A test email goes from the worker through SES to your inbox, signed with DKIM and passing SPF and DMARC.
- `SENDING_MODE=allowlist` refuses every address that is not on `SENDING_ALLOWLIST`.

## 1. AWS (once)

1. Sign in to the AWS console and switch the region to **Asia Pacific (Mumbai) ap-south-1**.
2. Open **Amazon SES → Identities → Create identity → Email address**, enter the address the test goes to (your own), and click the link SES emails you. A new SES account is in the *sandbox*, where it can only send to verified addresses. That is what we want for this test.
3. Open **IAM → Users → Create user** `veyra-ses-test` (no console access). Attach this inline policy and nothing else:

   ```json
   {
     "Version": "2012-10-17",
     "Statement": [
       {
         "Effect": "Allow",
         "Action": [
           "ses:CreateEmailIdentity",
           "ses:GetEmailIdentity",
           "ses:PutEmailIdentityMailFromAttributes",
           "ses:SendEmail",
           "ses:SendRawEmail"
         ],
         "Resource": "*",
         "Condition": { "StringEquals": { "aws:RequestedRegion": "ap-south-1" } }
       }
     ]
   }
   ```

4. Create an access key for that user (**Security credentials → Create access key → Local code**) and store it in a local profile. It never goes into the repository or a `.env` file:

   ```sh
   aws configure --profile veyra-ses-test   # region ap-south-1, output json
   ```

## 2. Run the app in allow-list mode

Follow [DEVELOPER_GUIDE.md](../development/DEVELOPER_GUIDE.md) to start PostgreSQL and Mailpit, then start the API and the worker with these settings added. Both need them, because the worker sends and the API registers the domain:

```sh
export AWS_PROFILE=veyra-ses-test
export AWS_REGION=ap-south-1
export SENDING_MODE=allowlist
export SENDING_ALLOWLIST=you@yourcompany.com   # the address verified in step 1.2
export DNS_TEST_DOMAINS=false

pnpm dev:api      # terminal 1
pnpm dev:worker   # terminal 2 (same exports)
pnpm dev:web      # terminal 3
```

The API refuses to start if `SENDING_ALLOWLIST` is empty in this mode. `SENDING_MODE=live` is refused in every case.

## 3. In the app

1. Sign up at http://localhost:3000 with the address from step 1.2 (it must be a member of the organization, because test sends only go to members), and create an organization.
2. **Settings › Sending domains**: add a subdomain you control, for example `mail.yourcompany.com`. Use a subdomain, so that your main domain's mail is not affected.
3. Publish the records the page shows at your DNS provider: the DKIM TXT record, the MAIL FROM MX and SPF records, and the DMARC record if you have none. Then click **Check now** until the domain shows **Verified**. The DNS check runs every hour on its own too.
4. **Settings › Sender addresses**: add `hello@mail.yourcompany.com`.
5. **Settings › Brands**: fill in the postal address, because marketing emails must show it.
6. **Content › Templates**: open a template (or create one from the starter), click **Send test**, and send it to your own address.
7. Check that:
   - the email arrives (look in spam the first time);
   - its headers show `dkim=pass` for `mail.yourcompany.com`, and `spf=pass` and `dmarc=pass`;
   - **Settings › Messages** shows the message as **Accepted**, with a provider message id;
   - a test send to an address that is not on the allow list is refused and never reaches SES.

Delivery and bounce reports from SES (through SNS) need a public HTTPS address for the API, so this local test doesn't cover them. They are tested with simulated events in capture mode and come with the AWS deployment.

## 4. Afterwards

1. Delete the access key, or the whole `veyra-ses-test` user, in IAM.
2. In SES, delete the `mail.yourcompany.com` domain identity and the verified email address, unless you want to keep them for later tests.
3. Remove the DNS records if you don't need them.
4. Tell me how it went. If everything passed, I'll mark the Phase 3 exit as done in `DEVELOPMENT_PROGRESS.md`.
