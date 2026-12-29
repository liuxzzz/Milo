FROM node:24.22.3-bookworm-slim AS base
ENV PNPM_HOME=/pnpm
ENV PATH=$PNPM_HOME:$PATH
ENV NEXT_TELEMETRY_DISABLED=1
RUN npm install --global pnpm@10.34.9
WORKDIR /app

FROM base AS build
ENV npm_config_store_dir=/pnpm/store
COPY pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
# Keep completed downloads when a registry request interrupts the build.
RUN --mount=type=cache,id=milo-pnpm,target=/pnpm/store,sharing=locked pnpm fetch --frozen-lockfile
COPY . .
RUN --mount=type=cache,id=milo-pnpm,target=/pnpm/store,sharing=locked pnpm install --prefer-offline --frozen-lockfile
RUN pnpm build

FROM build AS agent-deploy
# Package from the shared lockfile without changing the development symlinks.
RUN --network=none --mount=type=cache,id=milo-pnpm,target=/pnpm/store,sharing=locked \
    pnpm --filter @milo/agent-service --config.inject-workspace-packages=true \
    --config.offline=true deploy --prod /output/agent

FROM node:24.22.3-bookworm-slim AS agent
ENV NODE_ENV=production
ENV AGENT_HOST=0.0.0.0
ENV AGENT_PORT=4111
WORKDIR /app
COPY --from=agent-deploy --chown=node:node /output/agent ./
RUN install -d -o node -g node -m 0700 /home/node/model
USER node
EXPOSE 4111
CMD ["node", "dist/main.js"]

FROM node:24.22.3-bookworm-slim AS web
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV HOSTNAME=0.0.0.0
ENV PORT=3000
WORKDIR /app
COPY --from=build --chown=node:node /app/apps/web/.next/standalone ./
COPY --from=build --chown=node:node /app/apps/web/.next/static ./apps/web/.next/static
COPY --from=build --chown=node:node /app/apps/web/public ./apps/web/public
RUN install -d -o node -g node -m 0700 /home/node/ledger-auth
USER node
EXPOSE 3000
CMD ["node", "apps/web/server.js"]
