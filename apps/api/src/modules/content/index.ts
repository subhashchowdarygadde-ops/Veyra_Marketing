/**
 * content module: email templates and saved sections built from the block document
 * (packages/content-model, ADR-0009), their validation, previews and rendering with a brand's kit.
 * Public interface for the composition root and, from slice 3b, the messaging module. See README.md.
 */
export {
  TemplateService,
  type TemplateInput,
  type PreviewContact,
  type PreviewContacts,
} from "./application/template-service.js";
export {
  PageService,
  slugify,
  type PageInput,
  type PageUpdate,
  type PagesConfig,
} from "./application/page-service.js";
export { AssetService, type AssetPorts, type AssetUsage } from "./application/asset-service.js";
export { assetRoutes } from "./presentation/asset-routes.js";
export { imageSize } from "./domain/image-size.js";
export {
  PageDomainService,
  normalizeHost,
  type PageDomainsConfig,
  type TxtLookup,
} from "./application/page-domain-service.js";
export { EmailRendering, formatAddress, type PreparedEmail } from "./application/rendering.js";
export { contentRoutes, publicPageRoutes, type ContentServices } from "./presentation/routes.js";
export { AssistService, type WritingModel, type WritingResult } from "./application/assist-service.js";
export { assistRoutes } from "./presentation/assist-routes.js";
export { ClaudeWriter } from "./infrastructure/claude-writer.js";
export { acceptSuggestions, assistPrompt, ASSIST_TASKS, type AssistTask } from "./domain/assist.js";
