# forms

**Responsibility.** Sign-up forms: building them, publishing versions, the public runtime (hosted page and embed script), spam screening, submissions and double opt-in. Landing pages (Phase 5) will join this module.

| Layer | Files |
|---|---|
| Domain | `domain/definition.ts` (field types, settings, `validateForm`, `parseSubmission`, `needsDoubleOptIn`, `originOf`, `isShown` for steps and conditional fields) |
| Application | `application/form-service.ts` (members: list, create, update, publish, status, submissions, CSV export), `application/public-form-service.ts` (anonymous: definition, submit, confirm, origin check) |
| Presentation | `presentation/routes.ts` (`/forms…`, `/contacts/{id}/preference-link`, `/public/forms…`, `/public/double-opt-in`, `/public/preferences…`) |
| Web | `apps/web/src/app/(app)/forms-pages`, `components/form-builder.tsx`, hosted `app/f/[key]`, `app/confirm`, `app/preferences`, `public/embed.js` |
| Tests | `apps/api/test/forms.test.ts`, `unit/form-rules.test.ts`, `tenant-isolation.test.ts`, `brand-isolation.test.ts`, `apps/web/e2e/forms.spec.ts` |

**Owns tables:** `forms`, `form_versions`, `form_submissions`, `double_opt_in_tokens`. Reads `brands`, `contacts`, `lists`, `tags`, `subscription_topics`, `custom_field_definitions` (declared in `scripts/check-boundaries.mjs`).

**Depends on:** `audience` through `ContactService` (match, `fillMissingInTx`, lists, tags, `markPrimaryEmailVerifiedInTx`), `consent` through `ConsentService.recordInTx` and `PreferenceService` (signed preference links; the preference centre itself belongs to `consent`).

**Rules.**
- A form belongs to one brand and may use that brand's topics and lists of that brand or shared ones. It needs an email or phone field; a consent box needs the matching identifier field.
- Public pages serve only the published version. Unpublishing, archiving the form or archiving its brand takes it offline.
- A submission is validated first (422 by field), then screened: a filled honeypot or less than 1.5 s to fill is stored as spam and answered like success.
- A new contact gets source `form`; an existing contact only gets values it lacks, never overwritten. Lists and tags apply at once.
- A ticked consent box records its channel and, if set, its topic, with evidence (wording, form version, page, hashed address, user agent). With double opt-in the consent waits until the emailed link (7 days) is confirmed with a click.
- Embedding works only from the form's `allowed_origins` (CORS and a server-side check); the hosted page always works.

Known limitations: no CAPTCHA, file uploads, conditional logic or multi-step forms; confirmation email wording is English only; submissions follow the contact's lifecycle (no separate retention setting yet).
