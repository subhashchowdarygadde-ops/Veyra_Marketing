/**
 * home module: what needs attention, the KPI strip and what is coming up (HOME-01 to HOME-03).
 * Public interface for the composition root. See README.md.
 */
export { HomeService } from "./application/home-service.js";
export type { HomePorts } from "./application/ports.js";
export { KPI_DEFINITIONS, PERIODS, sortAttention, type AttentionItem, type Kpi } from "./domain/home.js";
export { homeRoutes, type HomeServices } from "./presentation/routes.js";
