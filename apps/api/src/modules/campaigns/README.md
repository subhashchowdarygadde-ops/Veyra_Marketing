# campaigns

**Responsibility.** Email campaigns: the checklist (audience, sender, subject, content, UTM, schedule), the readiness check, test sends, approvals, launch with the typed recipient count, scheduling, pause, resume and cancel, and sending them through the messaging pipeline (CMP-01 to CMP-08, EML-03), with click and open tracking options and sending at each contact's local time (3c part 2).

| Layer | Files |
|---|---|
| Domain | `domain/campaign.ts` (state machine, exclusion reasons, UTM tagging), `domain/local-time.ts` (clock times across time zones), `domain/report.ts` (metric catalogue, rates, CSV cells) |
| Application | `application/campaign-service.ts` (checklist, readiness, approvals, launch, controls, settings), `application/dispatch-service.ts` (snapshot and batches, worker), `application/audience.ts` (who receives it, with reasons), `application/ports.ts` |
| Presentation | `presentation/routes.ts` (`/campaigns…`, `/campaign-settings`); the public unsubscribe routes are in `forms` next to the preference centre |
| Jobs | `campaigns:dispatch` (one step per run, queues the next); handler in `apps/api/src/jobs.ts`, run by `apps/worker` |
| Tests | `apps/api/test/campaigns.test.ts`, `tenant-isolation.test.ts`, `apps/worker/test/tasks.test.ts`, `apps/web/e2e/campaigns.spec.ts` |

**Owns tables:** `campaign_settings`, `campaigns`, `campaign_recipients`, `campaign_reviews`, `link_checks`. Reads `lists`, `segments`, their memberships and `contacts` (audience and personalization) `users` (reviewer names) and `organizations` (the time zone for contact-local sending).

**Depends on:** `content`, `consent` and `messaging` through `CampaignPorts` (`apps/api/src/campaign-ports.ts`).

**Rules.**
- Only drafts change; a change to a campaign in review returns it to draft, and any change clears an approval.
- Launch runs the readiness check; anything blocking refuses it. From `confirm_threshold` recipients the count must be typed.
- Who receives it is settled when sending starts. Each contact gets one email at most (idempotency key `campaign:{id}:{contact}`).
- Pause and cancel stop new emails at the next batch; emails already queued still go. An organization-wide sending pause pauses the campaign.
- Every email carries the unsubscribe link and RFC 8058 headers; the brand's postal address and the footer block are required.
- Link checks: on request, at most 50 links, each kept for 24 hours; broken links are a readiness warning only (`domain/links.ts`, `infrastructure/link-checker.ts`).
- Contact-local sending: the scheduled time, read in the organization's zone, is each contact's clock time in their own zone; it starts (and takes the snapshot) when that time reaches UTC+14. Each batch checks consent and suppression again and respects the organization's hourly limit.

Known limitations: no A/B tests (CMP-09, P1).
