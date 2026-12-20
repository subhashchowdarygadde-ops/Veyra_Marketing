/**
 * analytics module: email performance across campaigns and journeys, and marketing health
 * (Phase 7). Reads other modules' tables as declared in scripts/check-boundaries.mjs. See README.md.
 */
export {
  AnalyticsService,
  DEFINITIONS,
  type AnalyticsPorts,
  type Period,
} from "./application/analytics-service.js";
export { analyticsRoutes } from "./presentation/routes.js";
export { healthScore, healthSigns, type HealthSign, type HealthStatus } from "./domain/health.js";
export { ConversionService, type ConversionInput, type Credited } from "./application/conversion-service.js";
export { attribute, ATTRIBUTION_WINDOW_DAYS, type Touch } from "./domain/attribution.js";
