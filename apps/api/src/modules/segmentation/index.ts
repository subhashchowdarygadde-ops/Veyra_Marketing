/**
 * segmentation module: saved segments (rule trees over contacts), live estimates and materialised
 * membership refreshed by the worker. Public interface for the composition root and later modules
 * (campaigns and journeys send to segments). See README.md.
 */
export {
  SegmentService,
  SEGMENT_REFRESH_TASK,
  SEGMENTS_SCHEDULE_TASK,
  type SegmentInput,
} from "./application/segment-service.js";
export {
  validateRules,
  STANDARD_FIELDS,
  OPERATORS,
  LIMITS,
  type Group,
  type Condition,
} from "./domain/rules.js";
export { segmentationRoutes, type SegmentationServices } from "./presentation/routes.js";
