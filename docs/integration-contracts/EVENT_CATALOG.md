# Event Catalogue (v0.1, proposed)

Envelope and rules: VEYRA **Event Standards v0.2** (as implemented by VEYRA Sales). `source` is always `veyra-marketing`. Names are `entity.verb_past`. All payloads are closed objects defined in `packages/contracts/src/events.ts` and published as JSON Schema; the outbox writer rejects anything that does not match. Payloads carry ids and business facts, not full PII dumps: consumers fetch details through the API with their own authorisation.

```json
{
  "event_id": "0193f3d0-7c1e-7a40-9f6e-2b1d4b0c9a11",
  "event_type": "lead.qualified",
  "event_version": 1,
  "source": "veyra-marketing",
  "org_id": "0193a1b2-…",
  "occurred_at": "2026-12-17T09:30:00Z",
  "actor": { "type": "system", "id": "journey:0193…" },
  "subject": { "type": "contact", "id": "0193…" },
  "correlation_id": "req_01…",
  "data": { }
}
```

Actor types: `user`, `system` (jobs, journeys), `api_key`, `contact` (preference centre, form, unsubscribe), `integration` (inbound VEYRA event).

## 1. Integration events (published to the outbox; available to webhooks and VEYRA apps)

Outbound webhooks (built in Phase 3 slice 3d part 2) deliver every event below in this envelope, signed as described in [API_DOCUMENTATION.md §4](../api/API_DOCUMENTATION.md). `webhook.test`, sent by Send test, uses the same envelope with `subject` the endpoint and `data.message`; it never reaches the outbox.

| Event | Subject | When | `data` (v1) | Phase |
|---|---|---|---|---|
| `contact.created` | contact | A contact was created by any path | `contact_id`, `source`, `audience_type`, `lifecycle_stage`, `email_present`, `phone_present`, `country` | 2 |
| `contact.updated` | contact | Standard or custom attributes changed | `contact_id`, `changed_fields[]` | 2 |
| `contact.merged` | contact | Duplicates merged into the subject (the surviving contact) | `contact_id` (survivor), `merged_ids[]` (1–10; these ids no longer exist) | 2 |
| `contact.merge_undone` | contact | A merge was undone; the merged contacts exist again with their old ids | `contact_id`, `restored_ids[]` | 2 |
| `contact.deleted` | contact | Erased (DSR or user) | `contact_id`, `reason` (user_request, data_subject_request, retention) | 2 |
| `contact.consent_changed` | contact | Consent granted or withdrawn | `contact_id`, `channel`, `topic_id`, `status`, `basis`, `source` | 2 |
| `contact.unsubscribed` | contact | Unsubscribed from all marketing on a channel | `contact_id`, `channel`, `via` (link, one_click, preference_centre, api, manual) | 2 |
| `contact.suppressed` | contact | Added to suppression (only when a contact uses the address) | `contact_id`, `channel`, `reason` | 2 |
| `contact.lifecycle_stage_changed` | contact | Stage changed | `contact_id`, `from`, `to` | 2 |
| `list.member_added` / `list.member_removed` | list | | `list_id`, `contact_id` | 2 |
| `import.finished` | import | A contact import completed, failed or was cancelled | `import_id`, `status`, `created`, `updated`, `skipped`, `failed` | 2 |
| `segment.entered` / `segment.exited` | segment | Membership changed at refresh | `segment_id`, `contact_id` | 2 |
| `form.submitted` | form | Valid submission accepted (built) | `form_id`, `submission_id`, `contact_id`, `form_version`, `status` (accepted, pending_confirmation), `created` | 2 |
| `form.confirmed` | form | Double opt-in confirmed (built) | `form_id`, `submission_id`, `contact_id` | 2 |
| `campaign.scheduled` | campaign | | `campaign_id`, `channel`, `scheduled_at`, `estimated_recipients` | 3 |
| `campaign.started` | campaign | Dispatch began | `campaign_id`, `recipients`, `excluded` | 3 |
| `campaign.completed` | campaign | All intents resolved | `campaign_id`, `recipients`, `accepted`, `failed` | 3 |
| `campaign.cancelled` | campaign | | `campaign_id`, `stage` (scheduled, sending), `sent_before_cancel` | 3 |
| `message.opened` | message | First open of an email with open tracking (built, 3c part 2). Privacy proxies open emails without a person: a hint, not proof | `message_id`, `contact_id`, `source_type`, `source_id` | 3 |
| `message.clicked` | message | First click on each tracked link of an email (built, 3c part 2); clicks that look like link scanners are left out | `message_id`, `contact_id`, `source_type`, `source_id`, `link_id`, `url` | 3 |
| `message.delivered` / `message.bounced` / `message.complained` / `message.unsubscribed` | message | Normalised provider/tracking events | `message_id`, `contact_id`, `channel`, `campaign_id?`, `journey_id?`, plus `bounce_type` / `url_id` where relevant | 3 |
| `contact.tag_added` | contact | A tag was added to a contact (by hand, import, form or journey; built, 4a) | `contact_id`, `tag_id` | 4 |
| `contact.event_tracked` | contact | An event sent to the tracking API was recorded for a known contact; not for anonymous visitors or duplicates, and without its properties (built, 4d) | `contact_id`, `event`, `contact_event_id` | 4 |
| `journey.published` | journey | New version published (built, 4a) | `journey_id`, `version` | 4 |
| `journey.entered` / `journey.goal_reached` | journey_run | A contact entered the journey / met its goal and left (built, 4a) | `journey_id`, `version`, `run_id`, `contact_id` | 4 |
| `journey.exited` | journey_run | A contact left: reached the end, an exit step or condition, or was cancelled (built, 4a) | `journey_id`, `version`, `run_id`, `contact_id`, `outcome` (completed, exited, cancelled), `reason` | 4 |
| `journey.step_failed` | journey_run | A step failed for good and the run stopped as failed (built, 4a) | `journey_id`, `run_id`, `contact_id`, `node_id`, `error` | 4 |
| `lead.qualified` | contact | Contact met qualification rule or was handed off | `contact_id`, `qualification` (rule, score, manual, form), `score?`, `first_touch` and `last_touch` (`campaign_id`, `channel`, `utm`) | 7 (contract now) |
| `conversion.recorded` | contact | A conversion was recorded (form goal, event, or from Sales) | `contact_id`, `conversion_id`, `type`, `value?`, `currency?`, `source` | 7 |
| `page.published` | landing_page | | `page_id`, `version`, `url` | 5 |
| `social_post.published` / `social_post.failed` | social_post | Network confirmed / gave up | `post_id`, `network`, `external_post_id?`, `error_code?` | 6 |

## 2. Mapping from the brief's proposed names [§31]

| Brief | Ecosystem name |
|---|---|
| `marketing.contact.created` | `contact.created` (source `veyra-marketing`) |
| `marketing.contact.updated` | `contact.updated` |
| `marketing.lead.qualified` | `lead.qualified` |
| `marketing.campaign.completed` | `campaign.completed` |
| `marketing.contact.converted` | `conversion.recorded` (a contact can convert many times) |
| `sales.lead.created` | `lead.created` (source `veyra-sales`) — exists in Sales catalogue |
| `sales.opportunity.won` | `deal.won` (source `veyra-sales`) — exists |
| `sales.customer.created` | `company.created` / `contact.created` (source `veyra-sales`) — exist; `lead.converted` also useful |

## 3. Internal activity events (contact timeline, not published by default)

Stored in `contact_events` with a `type` from this list or a custom event name: `contact.created`, `form.submitted`, `page.viewed`, `message.sent`, `message.delivered`, `message.opened` (estimated), `message.clicked`, `message.bounced`, `message.unsubscribed`, `journey.entered`, `journey.exited`, `segment.entered`, `segment.exited`, `consent.changed`, `lead.qualified`, `sales.lead_created`, `sales.deal_won`, and customer custom events (`order_completed`, `trial_started`, …) defined in `event_definitions`.

## 4. Versioning and delivery

Additive fields keep `event_version`; removing or renaming bumps it and both versions are published during migration. Delivery is at-least-once; ordering is not guaranteed; consumers dedupe on `event_id` and use `occurred_at`.
