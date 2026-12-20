# Relay image (06 §5.1): one origin serves the API, the WebSocket hub and the PWA.
# Base image pinned by digest (multi-arch index of node:24-bookworm-slim,
# resolved 2026-12-20; ADR 0011). Bump the tag and the digest together.
ARG NODE_IMAGE=node:24-bookworm-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202

FROM ${NODE_IMAGE} AS build
WORKDIR /repo
ENV CI=true
RUN corepack enable pnpm \
  && corepack install --global pnpm@11.11.0+sha512.4463f65fd80ed80d69bc1d4bf163ee94f605c7380fc318bb5b2ebe15f8cd12d49c51a4d59e951b401e764d3b6ca751cbf51bc50ed7001a6bcb4935e684c34882

# Dependency layer: only the lockfile and workspace manifest, so source edits keep it cached.
COPY pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm fetch

COPY . .
RUN pnpm install --frozen-lockfile --offline

# The relay bundles the workspace packages (tsdown); npm dependencies stay external.
RUN pnpm --filter @remote-control/relay --filter @remote-control/web --if-present run build
RUN pnpm --filter @remote-control/relay deploy --prod --legacy /out/relay \
  && mkdir -p /out/relay/public \
  && if [ -f apps/web/dist/index.html ]; then cp -R apps/web/dist/. /out/relay/public/; fi

FROM ${NODE_IMAGE} AS runtime
# Refresh the base digest for OS fixes. Keep npm and Corepack out of the runtime.
RUN rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack
ENV NODE_ENV=production \
    RC_PUBLIC_DIR=/app/public
WORKDIR /app
# Root-owned and read-only for the runtime user: the process cannot rewrite its own code.
COPY --from=build /out/relay ./
USER node
EXPOSE 3000
CMD ["node", "dist/server.js"]
