# syntax=docker/dockerfile:1.7
# API, worker and migration images for VEYRA Marketing (one build, three targets).
#   docker build -f infrastructure/docker/node.Dockerfile --target api -t veyra-marketing-api .
#   docker build -f infrastructure/docker/node.Dockerfile --target worker -t veyra-marketing-worker .
#   docker build -f infrastructure/docker/node.Dockerfile --target migrate -t veyra-marketing-migrate .
# Images hold no configuration: region, cell, URLs and secrets come from the environment (ADR-0011).

FROM node:22-bookworm-slim AS base
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH CI=true
RUN corepack enable
WORKDIR /repo

FROM base AS build
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY apps/api/package.json apps/api/
COPY apps/worker/package.json apps/worker/
COPY apps/web/package.json apps/web/
COPY packages/contracts/package.json packages/contracts/
COPY packages/content-model/package.json packages/content-model/
COPY database/package.json database/
# Optional build secret "extra_ca": a corporate proxy CA bundle, for builds behind TLS-inspecting proxies.
RUN --mount=type=secret,id=extra_ca \
    if [ -f /run/secrets/extra_ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/extra_ca; fi; \
    pnpm install --frozen-lockfile
COPY tsconfig.base.json ./
COPY packages/contracts packages/contracts
COPY packages/content-model packages/content-model
COPY database database
COPY apps/api apps/api
COPY apps/worker apps/worker
RUN pnpm --filter @veyra-marketing/contracts build \
 && pnpm --filter @veyra-marketing/content-model build \
 && pnpm --filter @veyra-marketing/database build \
 && pnpm --filter @veyra-marketing/api build \
 && pnpm --filter @veyra-marketing/worker build
RUN pnpm --filter @veyra-marketing/api deploy --prod --legacy /out/api \
 && pnpm --filter @veyra-marketing/worker deploy --prod --legacy /out/worker \
 && pnpm --filter @veyra-marketing/database deploy --prod --legacy /out/database

FROM node:22-bookworm-slim AS runtime
ENV NODE_ENV=production
WORKDIR /app
USER node

FROM runtime AS api
COPY --from=build --chown=node:node /out/api ./
EXPOSE 4000
HEALTHCHECK --interval=15s --timeout=3s --retries=3 CMD ["node", "-e", "fetch('http://127.0.0.1:4000/health/live').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["node", "dist/server.js"]

FROM runtime AS worker
COPY --from=build --chown=node:node /out/worker ./
CMD ["node", "dist/main.js"]

# Runs pending migrations as the owner role (DATABASE_OWNER_URL) and sets the app role's password
# (DATABASE_APP_PASSWORD). One-off task before each deploy.
FROM runtime AS migrate
COPY --from=build --chown=node:node /out/database ./
CMD ["node", "dist/migrate.js", "up"]
