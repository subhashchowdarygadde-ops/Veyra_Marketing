# analytics

**Responsibility.** Reports across the program (Phase 7): email performance for 7, 30 or 90 days against the period before, by day in the organization's time zone, by campaign and journey; and marketing health (ANL-04), six signs rated over the last 30 days with a score and advice.

| Layer        | Files                                                                                     |
| ------------ | ----------------------------------------------------------------------------------------- |
| Domain       | `domain/health.ts` (thresholds, score)                                                    |
| Application  | `application/analytics-service.ts` (`AnalyticsService`, metric definitions)              |
| Presentation | `presentation/routes.ts` (`/analytics/overview`, `/analytics/health`)                     |
| Tests        | `apps/api/test/unit/health.test.ts`, `apps/api/test/analytics.test.ts`, `apps/web/e2e/analytics.spec.ts` |

**Owns tables:** none yet. Reads `messages`, `message_events`, `campaigns`, `journeys`, `contacts`, `sending_domains` and `organizations`, as declared in `scripts/check-boundaries.mjs`; marketable contacts come from the consent module through a port.

**Permissions:** `analytics.read`. Members limited to some brands see only those brands' messages; contact and domain counts in the health view are organization-wide counts, not records.

**Rules.** Marketing emails only. Opens are a lower bound (privacy features); clicks leave out link scanners. A health sign needs 100 emails in 30 days (50 contacts with email for permission) to be rated.
