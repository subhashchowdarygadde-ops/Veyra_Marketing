# web

The VEYRA Marketing browser app (Next.js App Router, React 19). All screens are client components that call the API through `/api/v1`, which this app proxies to `API_INTERNAL_URL` at runtime.

Phase 1 screens: sign up, confirm email, sign in (with two-step verification), forgot / reset password, onboarding (organization + default brand), choose organization, accept invitation, Home (setup checklist from real data), Planned pages for modules on the roadmap, and Settings: Organization, Brands, Members (invitations, roles, brand access), Roles, API keys, Plan & usage, Audit log, Your account (profile, two-step verification, sessions).

Design tokens: `src/app/globals.css` (VEYRA Design System v1, Marketing accent `#5f3dc4`). Country, currency and time-zone lists come from the browser's `Intl` data; nothing defaults to one country.

End-to-end tests: `e2e/` (`pnpm --filter @veyra-marketing/web e2e`).
