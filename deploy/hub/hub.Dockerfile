# Built by the Deploy hub workflow with the repository root as its context.
FROM node:22.23.5-bookworm-slim AS build
WORKDIR /workspace
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY nx.json tsconfig.base.json ./
COPY libs/domain libs/domain
COPY apps/hub apps/hub
RUN NX_DAEMON=false NX_NO_CLOUD=true npx nx build hub

FROM node:22.23.5-alpine
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /workspace/dist/apps/hub ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force
USER node
EXPOSE 7100
CMD ["node", "main.js"]
