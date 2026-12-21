# social

**Responsibility.** Social posts (SOC-01): one draft for LinkedIn, Facebook, Instagram and X, checked against each network's limits, sent for review, approved by someone else who may publish, and planned on a calendar.

| Layer        | Files                                                                                       |
| ------------ | ------------------------------------------------------------------------------------------- |
| Domain       | `domain/rules.ts` (per-network limits, how X counts links, `checkPost`); `domain/publishing.ts` (`SocialPublisher` port, `overallStatus`) |
| Application  | `application/post-service.ts` (`PostService`: list by window, create, edit, review states); `application/publish-service.ts` (`PublishService`: connections, schedule, unschedule, the `social:publish` job) |
| Presentation | `presentation/routes.ts` (`/social-posts`, `/social-networks`)                              |
| Tests        | `apps/api/test/unit/social-rules.test.ts`, `apps/api/test/social.test.ts`, `apps/api/test/social-publishing.test.ts`, `tenant-isolation.test.ts`, `apps/web/e2e/social.spec.ts` |

**Owns tables:** `social_posts`, `social_publications`. Reads `brands` and `files` (uploaded asset images of the post's brand or shared).

**Permissions:** `social.read`, `social.write`, `social.publish` (approve and send back).

**Rules.**

- States: draft → in review → approved; editing a post in review or approved moves it back to draft. Archive and restore from any state.
- A post with issues (too long for a network, too many images, Instagram without an image, a deleted image) can be saved but not sent for review.
- The person who sent a post for review cannot approve it.
- Scheduled times must be in the future. Saves are optimistic (`version`).

**Publishing.** An approved post with a future time can be scheduled only when every one of its networks has a connected provider adapter (`409 provider_not_connected` otherwise). It is locked until unscheduled. At the time, the worker publishes each network through its adapter; a network is `published` only with the provider's post ID, and failures keep the provider's error. See docs/launch/CHANNEL_INTEGRATIONS.md.

**Not built yet.** No provider adapter ships: each network needs its own developer app and review. Until one is added every network is "Not configured" and nothing is ever posted or shown as published.
