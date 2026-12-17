# audience

**Responsibility.** Contacts and their identifiers, custom fields, tags, static lists and saved contact views. The audience is organization-wide: every brand shares the same contacts, while lists can belong to one brand (ADR-0012).

| Layer | Files |
|---|---|
| Domain | `domain/custom-fields.ts` (types, validation of values, reserved keys) |
| Application | `contact-service.ts` (CRUD, upsert, search, bulk, erasure; `createInTx` / `upsertInTx` for imports and forms), `tag-service.ts`, `list-service.ts`, `custom-field-service.ts`, `view-service.ts`, `ports.ts` (`ConsentPort`) |
| Presentation | `presentation/routes.ts` (`/contacts`, `/tags`, `/lists`, `/custom-fields`, `/contact-views`) |
| Tests | `apps/api/test/audience.test.ts`, `brand-isolation.test.ts`, `tenant-isolation.test.ts`, `unit/audience-rules.test.ts`, `apps/web/e2e/audience.spec.ts` |

**Owns tables:** `contacts`, `contact_identifiers`, `custom_field_definitions`, `tags`, `contact_tags`, `lists`, `list_memberships`, `contact_views`. Reads `brands` (a list's brand must be active).

**Depends on:** `consent` through `ConsentPort` (marketing state shown with each contact). Identifier normalisation is in the shared kernel (`shared/identifiers.ts`) so consent matches suppressions with the same rules.

**Rules.** A contact needs an email, a phone number (E.164) or an external id, and each identifier belongs to one contact per organization (`409` names the field otherwise). Upsert matches email, then phone, then external id, and changes only the fields given. `DELETE /contacts/{id}` erases the contact; consent proof and suppressions stay, hashed. Custom field keys and types never change; an option that contacts still use cannot be removed.

**Events:** `contact.created`, `contact.updated`, `contact.lifecycle_stage_changed`, `contact.deleted`, `list.member_added`, `list.member_removed`.

Known limitations (slice 2a): one email and one phone per contact; imports, merge, exports and segments arrive in slices 2b and 2c; sorting is newest first only.
