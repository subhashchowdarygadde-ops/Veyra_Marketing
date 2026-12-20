/**
 * social module: social posts written once for several networks, checked against each network's
 * rules, reviewed, approved and planned on a calendar (SOC-01). See README.md.
 */
export { PostService, type PostInput, type PostStatus } from "./application/post-service.js";
export { socialRoutes } from "./presentation/routes.js";
export { NETWORKS, NETWORK_KEYS, checkPost, lengthFor, type Network } from "./domain/rules.js";
