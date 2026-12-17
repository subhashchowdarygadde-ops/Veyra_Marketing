/**
 * audience module: contacts and their identifiers, custom fields, tags, static lists and saved
 * contact views. Public interface for the composition root and later modules (imports, segments,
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
export type { ConsentPort } from "./application/ports.js";
export { validateAttributes, RESERVED_KEYS } from "./domain/custom-fields.js";
export { audienceRoutes, type AudienceServices } from "./presentation/routes.js";
