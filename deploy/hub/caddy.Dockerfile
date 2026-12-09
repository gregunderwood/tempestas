# Built by the Deploy hub workflow with the repository root as its context.
FROM node:22.23.5-bookworm-slim AS build
WORKDIR /workspace
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY nx.json tsconfig.base.json ./
COPY libs/domain libs/domain
COPY apps/hub-web apps/hub-web
RUN NX_DAEMON=false NX_NO_CLOUD=true npx nx build hub-web

FROM caddy:2.11.7-alpine
COPY --from=build /workspace/dist/apps/hub-web/browser /srv
