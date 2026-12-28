# Image of the personal instance (compose.yaml here). Built from the repository, and from nothing
# in it that Dockerfile.dockerignore does not name.
# The versions are fixed on purpose: Node by digest, pnpm by package.json, and the
# Playwright image has to be the version in pnpm-lock.yaml, since it brings the browser
# (packages/db/test/compose-files.test.ts checks that).
ARG NODE=node:22.24.0-bookworm-slim@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e
ARG PLAYWRIGHT=mcr.microsoft.com/playwright:v1.64.0-noble@sha256:06a9939e57531807f8d5fd76ce44b53165ffb7d7501d87ab10e285c20b1e971f

FROM ${NODE} AS build
ENV COREPACK_HOME=/corepack CI=true
RUN corepack enable
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
RUN pnpm fetch --frozen-lockfile
COPY apps ./apps
COPY packages ./packages
RUN pnpm install --frozen-lockfile --offline && pnpm --filter @wma/web build

# One image for every service. What a service may do comes from its command, its mode, its volumes
# and its networks in compose.yaml. With one image nothing can be left over from another version,
# and Compose has one thing to build: several at once crash the builder of rootless Docker 29.
FROM ${PLAYWRIGHT}
ARG WOMA_UID=1000
ARG WOMA_GID=1000
# pg_dump and pg_restore of the server's major version.
RUN apt-get update && apt-get install -y --no-install-recommends postgresql-client-16 \
 && rm -rf /var/lib/apt/lists/*
COPY --from=build /usr/local/bin/node /usr/local/bin/node
COPY --from=build /app /app
# A new volume takes over the owner and the mode of the folder it is mounted on. 999 is the group of
# the database server, which has to read its own password.
RUN install -d -o ${WOMA_UID} -g ${WOMA_GID} -m 700 /woma /woma/config /woma/files \
      /woma/access /woma/key /woma/backups /secrets/db-app \
 && install -d -o ${WOMA_UID} -g 999 -m 2750 /secrets/db-owner \
 && install -d -o ${WOMA_UID} -g ${WOMA_GID} -m 710 /woma/run \
 && install -d -o ${WOMA_UID} -g ${WOMA_GID} -m 2770 /alerts
ENV NODE_ENV=production HOME=/tmp \
    PATH=/usr/local/bin:/usr/lib/postgresql/16/bin:/usr/bin:/bin
WORKDIR /app/packages/db
USER ${WOMA_UID}:${WOMA_GID}
