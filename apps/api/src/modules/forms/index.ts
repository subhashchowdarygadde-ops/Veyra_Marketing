/**
 * forms module: sign-up forms built in the app, their published versions, public submissions,
 * spam screening and double opt-in. Public interface for the composition root. See README.md.
 */
export { FormService } from "./application/form-service.js";
export { PublicFormService, type SubmitInput } from "./application/public-form-service.js";
export {
  validateForm,
  parseSubmission,
  needsDoubleOptIn,
  originOf,
  MAPPABLE_FIELDS,
  LIMITS as FORM_LIMITS,
  DEFAULT_DEFINITION,
  DEFAULT_SETTINGS,
  type FormDefinition,
  type FormField,
  type FormSettings,
} from "./domain/definition.js";
export { formsRoutes, type FormsServices } from "./presentation/routes.js";
