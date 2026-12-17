# segmentation

**Responsibility.** Segments: saved rules over the organization's contacts, a live estimate, versions, and a materialised membership with `segment.entered` / `segment.exited` events. Campaigns and journeys (Phases 3 and 4) will send to segments through this module.

| Layer | Files |
|---|---|
| Domain | `domain/rules.ts` (rule tree types, standard fields, operators per value kind, limits, `validateRules`) |
| Application | `application/compiler.ts` (rules → one SQL condition on `contacts`, bound values only, dates in the organization's time zone), `application/segment-service.ts` (CRUD, versions, estimate, members, refresh, hourly schedule) |
| Presentation | `presentation/routes.ts` (`/segments`, `/segments/estimate`, `/segments/{id}/…`) |
| Jobs | `segments:refresh` (one segment) and hourly `segments:schedule`; handlers in `apps/api/src/jobs.ts`, run by `apps/worker` |
| Tests | `apps/api/test/segments.test.ts`, `unit/segment-rules.test.ts`, `brand-isolation.test.ts`, `tenant-isolation.test.ts`, `apps/worker/test/tasks.test.ts`, `apps/web/e2e/segments.spec.ts` |

**Owns tables:** `segments`, `segment_versions`, `segment_memberships`, `segment_refreshes`. Reads `contacts`, `contact_tags`, `list_memberships`, `tags`, `lists`, `subscription_topics`, `custom_field_definitions`, `organizations` (time zone) and `brands`, as declared in `scripts/check-boundaries.mjs`.

**Depends on:** `consent` for consent conditions (`consentCondition`), so the meaning of "marketable" lives in one module.

**Rules.**
- Groups (`all` / `any`) nest up to 3 levels, with at most 20 conditions per group and 50 in all. Conditions: standard fields, custom fields that are active and marked segmentable, tags, lists and consent per channel or topic. Errors name the condition by path (`rules.conditions.1.value`).
- Rules never become SQL text: columns come from an allow-list, custom field keys and all values are bound parameters.
- A segment is shared (only members with every brand create one) or belongs to one brand, and then uses only shared lists and topics and those of its brand. Hidden segments answer 404.
- Saving changed rules creates a new version and queues a refresh. A refresh replaces the membership in one transaction and logs entered and exited counts; one that fails keeps the previous membership and is shown as failed.
- Segments refresh on save, on request, and hourly when their rules depend on the date or they are over an hour old. Estimates stop after 10 s, refreshes after 300 s.

**Events:** `segment.entered`, `segment.exited` (`segment_id`, `contact_id`).

Known limitations (slice 2c): no conditions on messages, form submissions or custom events yet (2d, Phase 3); membership is refreshed periodically, not on every contact change, until outbox delivery exists; no expression indexes on custom fields yet (the 1M-contact load test in 2d decides).
