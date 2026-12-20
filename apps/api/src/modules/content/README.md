# content

**Responsibility.** Email content (templates built from blocks, saved sections, personalisation and previews) and landing pages (LP-01: the same blocks, published as frozen versions and served to visitors). Campaigns and journeys render recipients' emails through this module.

| Layer              | Files                                                                                                                                                                                                                                                                                                                               |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Model and renderer | `packages/content-model` (document schema, brand kit, variables, Liquid allow-list, sanitising, MJML compile, plain text), shared with the web editor                                                                                                                                                                               |
| Application        | `application/page-service.ts` (`PageService`: landing pages, publishing, versions, previews and the public page), `application/rendering.ts` (`EmailRendering`: loads the brand, kit, footer, custom fields and usable images, then validates and renders), `application/template-service.ts` (templates, saved sections, previews) |
| Presentation       | `presentation/routes.ts` (`/email-templates`, `/email-preview`, `/saved-sections`)                                                                                                                                                                                                                                                  |
| Tests              | `packages/content-model/test/render.test.ts`, `apps/api/test/content.test.ts`, `tenant-isolation.test.ts`, `apps/web/e2e/content.spec.ts`                                                                                                                                                                                           |

**Owns tables:** `email_templates`, `saved_sections`, `landing_pages`, `landing_page_versions`, `page_domains`. Reads `brands`, `organizations`, `files`, `custom_field_definitions`, `forms` (published forms of a page's brand) and `users` (who published a version), as declared in `scripts/check-boundaries.mjs`.

**Writing assist (AI-01).** `application/assist-service.ts` (`AssistService`, `WritingModel` port), `domain/assist.ts` (tasks, prompt, output filter), `infrastructure/claude-writer.ts` (Claude), `presentation/assist-routes.ts` (`/assist/status`, `/assist/suggestions`). Off unless `AI_PROVIDER` is set.

**Depends on:** `platform` (`FileService.publicImageUrl` for images in emails) and `audience` (`ContactService.get`, through the `PreviewContacts` port, for previews as a contact).

**Permissions:** `content.read`, `content.write` for email content; `forms.read`, `forms.write` for landing pages (Forms & Pages). The brand kit (`PUT /brands/{id}/kit`, `brand_kit.manage`) lives in `organization`.

**Rules.**

- A template belongs to one brand; members without access to it get 404. Names are unique per brand among active templates.
- Saves are optimistic (`version`); a stale save gets 409.
- A template with issues (bad links, missing images or logo, unknown variables, invalid Liquid) can be saved, and lists show how many there are.
- Liquid: allow-listed variables, filters and tags only; values are HTML-escaped. Rich text and HTML blocks are sanitised on the server.
- Images in emails use signed public addresses; only uploaded image assets of the organization are served.

Known limitations (slice 3a): no content versions yet (campaigns will freeze a copy when they send); no asset library or folders beyond file uploads (Phase 6); saved sections are whole sections, not single blocks; fonts are web-safe stacks only.
