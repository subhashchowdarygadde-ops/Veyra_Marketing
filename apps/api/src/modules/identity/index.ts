/**
 * identity module: users, credentials, sessions, email verification, password reset, TOTP MFA.
 * Public interface for other modules and the app composition root. See README.md.
 */
export { IdentityService, type IdentityConfig, type ClientInfo } from "./application/identity-service.js";
export { identityRoutes, isTimeZone } from "./presentation/routes.js";
export { noBreachCheck, type BreachedPasswordCheck } from "./domain/password-policy.js";
export { codeForStep, stepAt } from "./domain/totp.js";
