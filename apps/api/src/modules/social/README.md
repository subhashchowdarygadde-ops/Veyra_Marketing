# social

**Responsibility.** Social posts (SOC-01): one draft for LinkedIn, Facebook, Instagram and X, checked against each network's limits, sent for review, approved by someone else who may publish, and planned on a calendar.

| Layer        | Files                                                                                       |
| ------------ | ------------------------------------------------------------------------------------------- |
| Domain       | `domain/rules.ts` (per-network limits, how X counts links, `checkPost`)                     |
| Application  | `application/post-service.ts` (`PostService`: list by window, create, edit, review states)  |
| Presentation | `presentation/routes.ts` (`/social-posts`, `/social-networks`)                              |
| Tests        | `apps/api/test/unit/social-rules.test.ts`, `apps/api/test/social.test.ts`, `tenant-isolation.test.ts`, `apps/web/e2e/social.spec.ts` |

**Owns tables:** `social_posts`. Reads `brands` and `files` (uploaded asset images of the post's brand or shared).

**Permissions:** `social.read`, `social.write`, `social.publish` (approve and send back).

**Rules.**

- States: draft → in review → approved; editing a post in review or approved moves it back to draft. Archive and restore from any state.
- A post with issues (too long for a network, too many images, Instagram without an image, a deleted image) can be saved but not sent for review.
- The person who sent a post for review cannot approve it.
- Scheduled times must be in the future. Saves are optimistic (`version`).

**Not built yet.** Publishing needs connected accounts through each network's official API, and each network reviews the app first (see PRODUCTION_READINESS). Until then an approved post waits on the calendar and nothing is ever shown as published.
