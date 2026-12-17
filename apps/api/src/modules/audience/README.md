# audience

**Responsibility.** Contacts and their identifiers, custom fields, tags, static lists, saved contact views, CSV imports, merging duplicates, and exports (including the data subject access export). The audience is organization-wide: every brand shares the same contacts, while lists can belong to one brand (ADR-0012).

| Layer | Files |
|---|---|
| Domain | `domain/custom-fields.ts` (types, validation of values, reserved keys), `domain/csv.ts` (mapping suggestion and validation, cell conversion, formula-safe CSV output) |
| Application | `contact-service.ts` (CRUD, upsert, search, bulk, erasure; `createInTx` / `upsertInTx` for imports and forms), `tag-service.ts`, `list-service.ts`, `custom-field-service.ts`, `view-service.ts`, `import-service.ts`, `merge-service.ts`, `export-service.ts`, `ports.ts` (`ConsentPort`, `FilesPort`) |
| Presentation | `presentation/routes.ts` (`/contacts`, `/tags`, `/lists`, `/custom-fields`, `/contact-views`, `/imports`, `/merges`, `/exports`) |
| Jobs | `audience_import:run`, `audience_export:run`, hourly `audience:cleanup`; handlers in `apps/api/src/jobs.ts`, run by `apps/worker` |
| Tests | `apps/api/test/audience.test.ts`, `imports.test.ts`, `brand-isolation.test.ts`, `tenant-isolation.test.ts`, `unit/audience-rules.test.ts`, `apps/worker/test/tasks.test.ts`, `apps/web/e2e/audience.spec.ts`, `imports.spec.ts` |

**Owns tables:** `contacts`, `contact_identifiers`, `custom_field_definitions`, `tags`, `contact_tags`, `lists`, `list_memberships`, `contact_views`, `imports`, `import_errors`, `contact_merges`, `exports`. Reads `brands` (a list's brand must be active) and `segments` / `segment_memberships` (the contacts list and exports filter by segment).

**Depends on:** `consent` through `ConsentPort` (marketing state, consent on import, merge and undo, data subject records) and `platform` files through `FilesPort`. Identifier normalisation is in the shared kernel (`shared/identifiers.ts`) so consent matches suppressions with the same rules.

**Rules.**
- A contact needs an email, a phone number (E.164) or an external id, and each identifier belongs to one contact per organization (`409` names the field otherwise). Upsert matches email, then phone, then external id, and changes only the fields given. `DELETE /contacts/{id}` erases the contact; consent proof and suppressions stay, hashed. Custom field keys and types never change; an option that contacts still use cannot be removed.
- **Imports** go through the same upsert as the API. Modes: upsert, create only, update only; empty cells keep or clear values. Opting contacts in needs `compliance.manage` and an attestation; an imported opt-in never overrides an opt-out. Batches of 500 rows, resumable; at most 10,000 row errors kept; the error report is rebuilt from the uploaded file and only its uploader can download it.
- **Merge** keeps the survivor's values and fills blanks; the merged contacts' identifiers become secondary identifiers of the survivor (still matched on import and upsert); tags, lists, consent records and suppressions move; per channel and topic an opt-out wins. Undo within 30 days, only while the survivor is unchanged.
- **Exports** are CSV with formula-injection escaping, built by the worker, visible and downloadable only by the requester, and deleted after 7 days. Lists of brands the requester cannot access are left out.

**Events:** `contact.created`, `contact.updated`, `contact.lifecycle_stage_changed`, `contact.deleted`, `contact.merged`, `contact.merge_undone`, `list.member_added`, `list.member_removed`, `import.finished`.

Known limitations (slice 2c): one primary email and phone per contact (others are kept as secondary identifiers after a merge); CSV only (no Excel files); no automatic duplicate suggestions; sorting is newest first only.
