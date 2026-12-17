/**
 * audience module: contacts and their identifiers, custom fields, tags, static lists and saved
 * contact views, imports, merges and exports. Public interface for the composition root and later modules (imports, segments,
 * forms). See README.md.
 */
export {
  ContactService,
  LIFECYCLE_STAGES,
  type ContactInput,
  type ContactFilters,
} from "./application/contact-service.js";
export { TagService } from "./application/tag-service.js";
export { ListService, type ListInput } from "./application/list-service.js";
export { CustomFieldService, type CustomFieldInput } from "./application/custom-field-service.js";
export { ViewService } from "./application/view-service.js";
export { ImportService, IMPORT_TASK, MAX_IMPORT_ROWS } from "./application/import-service.js";
export { MergeService, UNDO_DAYS } from "./application/merge-service.js";
export { ExportService, EXPORT_TASK, EXPORT_FIELDS, EXPORT_TTL_DAYS } from "./application/export-service.js";
export type { ActivityPort, ConsentPort, FilesPort } from "./application/ports.js";
export { validateAttributes, RESERVED_KEYS } from "./domain/custom-fields.js";
export { csvLine } from "./domain/csv.js";
export { audienceRoutes, type AudienceServices } from "./presentation/routes.js";
