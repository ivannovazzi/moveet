# syntax=docker/dockerfile:1
#
# Workspace-aware multi-stage build for the Moveet monorepo.
#
# The per-app Dockerfiles build from each app's own context and `npm install`
# their dependencies in isolation — which fails for local/branch builds because
# the apps depend on UNPUBLISHED workspace packages (@moveet/shared-types,
# @moveet/server-kit) referenced as "*". Building from the repo root with
# `npm ci` resolves them locally via npm workspaces.
#
# The simulator/adapter are bundled with esbuild into a single ESM file each
# (real npm deps kept external) and run on plain `node dist/...`. Bundling
# sidesteps the extensionless-ESM imports that tsc emits under moduleResolution
# "bundler" (which plain node can't resolve) without shipping a TS runtime.
# scripts/bundle-app.mjs externalizes real deps but INLINES the internal
# @moveet/* workspace packages (server-kit, shared-types), which also ship raw
# extensionless-ESM TypeScript that node cannot resolve at runtime. The simulator
# also bundles its pathfinding worker into dist/workers (PathfindingPool resolves
# the bundled path).
#
# Targets: `simulator`, `adapter`, `ui`. See docker-compose.yml. `scenario` is
# the headless scenario runner for CI (packages/cli); no compose service uses it.

# ── deps: install the whole workspace (cached on manifest changes) ──────────
FROM node:26-alpine AS deps
WORKDIR /repo
COPY package.json package-lock.json ./
COPY packages/shared-types/package.json packages/shared-types/
COPY apps/simulator/package.json apps/simulator/
COPY apps/adapter/package.json apps/adapter/
COPY apps/ui/package.json apps/ui/
COPY apps/network/package.json apps/network/
COPY packages/cli/package.json packages/cli/
# Install scripts are skipped, and the one that matters is run on its own.
#
# better-sqlite3 13.x ships a binding.gyp with no install script, so plain
# `npm ci` runs an implicit `node-gyp rebuild` — which needs Python and a C++
# toolchain that alpine does not have, and fails the whole install. It is also
# pointless: the package bundles prebuilt binaries for linuxmusl-x64 and
# linuxmusl-arm64, and its loader (lib/binding.js) falls back to them when no
# build/Release addon exists. (12.x fetched a prebuild in its install script
# instead, which is why 0.1.0's images built and 0.1.1's did not.)
#
# The other scripts npm would run are not needed here: protobufjs only prints
# a version-scheme warning and fsevents is macOS-only. esbuild's postinstall
# validates the platform binary the bundle step depends on, so it is rebuilt
# explicitly rather than trusted to the optional-dependency install alone.
RUN npm ci --ignore-scripts \
 && npm rebuild esbuild

# ── source: full workspace with the clean Linux node_modules ────────────────
FROM deps AS source
COPY . .

# ── simulator runtime (bundled, plain node) ─────────────────────────────────
FROM node:26-alpine AS osmium
# osmium-tool compiles maps built at runtime (POST /maps): the build child
# process runs the apps/network pipeline, which shells out to `osmium`. Alpine
# packages only libosmium (headers), not the tool, so it is built here from a
# pinned release and copied into the simulator image on its own.
ARG OSMIUM_TOOL_VERSION=1.19.0
RUN apk add --no-cache --virtual .build cmake make g++ curl \
      libosmium-dev protozero-dev nlohmann-json boost-dev expat-dev bzip2-dev zlib-dev lz4-dev \
 && curl -fsSL "https://github.com/osmcode/osmium-tool/archive/refs/tags/v${OSMIUM_TOOL_VERSION}.tar.gz" \
      | tar -xz -C /tmp \
 && cmake -S "/tmp/osmium-tool-${OSMIUM_TOOL_VERSION}" -B /tmp/build \
      -DCMAKE_BUILD_TYPE=Release -DBUILD_TESTING=OFF \
 && cmake --build /tmp/build -j"$(nproc)" --target osmium \
 && install -m 755 /tmp/build/src/osmium /usr/local/bin/osmium \
 && rm -rf /tmp/build "/tmp/osmium-tool-${OSMIUM_TOOL_VERSION}" \
 && apk del .build

FROM source AS simulator
# osmium's shared-library dependencies (the binary is built in the osmium stage).
RUN apk add --no-cache boost-program_options libexpat libbz2 zlib lz4-libs
COPY --from=osmium /usr/local/bin/osmium /usr/local/bin/osmium
RUN osmium --version
# Bundle the server (ESM) and the pathfinding worker (self-contained CJS).
# The worker is emitted as CommonJS into dist/workers/pathfinding-worker.cjs so
# it runs regardless of "type":"module"; PathfindingPool launches that .cjs. It
# inlines the shared A* cost/heap + OSM-parser modules the worker imports, which
# plain node cannot resolve from raw extensionless ESM specifiers. The same
# script bundles the map build child (dist/workers/map-build-child.mjs, the
# network pipeline inlined) that MapBuildRunner forks.
RUN node scripts/bundle-app.mjs apps/simulator/src/index.ts apps/simulator/dist/index.js \
 && node apps/simulator/scripts/build-worker.mjs
# Maps live in a library under MAPS_DIR (mount a volume there to keep them).
# An empty library is seeded from the bundled demo map in assets/default-map.
# HOST: the app binds loopback by default, which nothing outside the container
# can reach. Restrict access where the port is published instead.
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000 \
    MAPS_DIR=/data/maps
EXPOSE 3000
WORKDIR /repo/apps/simulator
CMD ["node", "dist/index.js"]

# ── ws-gateway runtime (bundled, plain node) ────────────────────────────────
# The scale-out WebSocket fan-out process: subscribes to the simulator's Redis
# broadcast channel and fans out to its own WS clients. Reuses the simulator's
# source tree (shares ClientFanout); only the entrypoint differs.
FROM source AS ws-gateway
RUN node scripts/bundle-app.mjs apps/simulator/src/ws-gateway.ts apps/simulator/dist/ws-gateway.js
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    WS_GATEWAY_PORT=5020
EXPOSE 5020
WORKDIR /repo/apps/simulator
CMD ["node", "dist/ws-gateway.js"]

# ── adapter runtime (bundled, plain node) ───────────────────────────────────
FROM source AS adapter
RUN node scripts/bundle-app.mjs apps/adapter/src/index.ts apps/adapter/dist/index.js
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=5011
EXPOSE 5011
WORKDIR /repo/apps/adapter
CMD ["node", "dist/index.js"]

# ── scenario: the headless scenario runner, one run per container ───────────
#   docker build --target scenario -t moveet-scenario .
#   docker run --rm -v "$PWD:/work" moveet-scenario my-scenario.json --junit junit.xml
FROM source AS scenario-build
RUN node packages/cli/build.mjs

FROM node:26-alpine AS scenario
COPY --from=scenario-build /repo/packages/cli/package.json /opt/moveet/
COPY --from=scenario-build /repo/packages/cli/bin /opt/moveet/bin
COPY --from=scenario-build /repo/packages/cli/dist /opt/moveet/dist
WORKDIR /work
ENTRYPOINT ["node", "/opt/moveet/bin/moveet.mjs", "run"]
CMD ["--help"]

# ── ui: static SPA built by vite, served by Caddy ───────────────────────────
# VITE_* vars are baked at build with localhost defaults; the browser reaches
# the simulator/adapter via their published host ports, so no build args needed.
#
# BUILD_ID is the exception. The UI bakes it in and also emits it to
# dist/version.json, which an open tab polls to detect that a new build is
# being served (see apps/ui/src/lib/versionCheck.ts). Left unset it defaults to
# a build timestamp, so every rebuild — including a no-op one — looks like a new
# version and nags open tabs. Pass the git sha so the prompt tracks real code
# changes: `docker build --build-arg BUILD_ID=$(git rev-parse --short HEAD)`.
FROM source AS ui-build
ARG BUILD_ID
ENV BUILD_ID=${BUILD_ID}
# Only for servers that set API_TOKEN. Readable by anyone who can load the UI.
ARG VITE_API_TOKEN
ARG VITE_ADAPTER_API_TOKEN
ENV VITE_API_TOKEN=${VITE_API_TOKEN} \
    VITE_ADAPTER_API_TOKEN=${VITE_ADAPTER_API_TOKEN}
RUN npm run build -w @moveet/ui

FROM caddy:2-alpine AS ui
COPY --from=ui-build /repo/apps/ui/dist /srv
RUN printf ':8080\n\nencode zstd gzip\ntry_files {path} /index.html\nfile_server\n' \
    > /etc/caddy/Caddyfile
EXPOSE 8080
CMD ["caddy", "run", "--config", "/etc/caddy/Caddyfile"]
