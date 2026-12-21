/**
 * social module: social posts written once for several networks, checked against each network's
 * rules, reviewed, approved and planned on a calendar (SOC-01). See README.md.
 */
export { PostService, type PostInput, type PostStatus } from "./application/post-service.js";
export { socialRoutes } from "./presentation/routes.js";
export { PublishService, SOCIAL_PUBLISH_TASK } from "./application/publish-service.js";
export {
  overallStatus,
  type ConnectionStatus,
  type PublishInput,
  type PublishResult,
  type SocialPublisher,
} from "./domain/publishing.js";
export { NETWORKS, NETWORK_KEYS, checkPost, lengthFor, type Network } from "./domain/rules.js";
