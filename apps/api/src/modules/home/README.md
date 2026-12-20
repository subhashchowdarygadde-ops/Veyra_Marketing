# home

**Responsibility.** Home (HOME-01 to HOME-03): what needs attention, the KPI strip for a period, and what is coming up. Everything is computed on request from real data.

| Layer | Files |
|---|---|
| Domain | `domain/home.ts` (attention items and their order, KPI definitions and periods) |
| Application | `application/home-service.ts` (rules, KPIs, upcoming), `application/ports.ts` |
| Presentation | `presentation/routes.ts` (`/home/attention`, `/home/kpis`, `/home/upcoming`) |
| Tests | `apps/api/test/home.test.ts`, `tenant-isolation.test.ts`, `brand-isolation.test.ts`, `apps/web/e2e/home.spec.ts` |

**Owns tables:** none yet. Reads `contacts`, `messages`, `campaigns`, `brands`, `sending_domains`, `imports`, `webhook_endpoints`.

**Depends on:** `messaging` (sending health) and `consent` (marketable contacts) through `HomePorts`, wired in `apps/api/src/app.ts`.

**Rules.**
- Each item and number needs its own permission; campaigns and emails are limited to the caller's brands.
- Most severe first. At most 5 items per campaign rule.
- A number that cannot be computed yet (conversions, leads) is marked not available, never shown as zero.

Known limitations: items cannot be dismissed or snoozed; no journeys or social posts yet.
