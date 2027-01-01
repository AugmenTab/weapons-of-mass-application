# Image of the personal instance (compose.yaml here). Built from the repository, and from nothing
# in it that Dockerfile.dockerignore does not name.
# The versions are fixed on purpose: Node by digest, pnpm by package.json, and the
# Playwright image has to be the version in pnpm-lock.yaml, since it brings the browser
# (packages/db/test/compose-files.test.ts checks that).
ARG NODE=node:22.24.0-bookworm-slim@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e
ARG PLAYWRIGHT=mcr.microsoft.com/playwright:v1.64.0-noble@sha256:06a9939e57531807f8d5fd76ce44b53165ffb7d7501d87ab10e285c20b1e971f

# The Codex CLI, for the `codex` service only. Its digest is the one the registry publishes. The
# program is one file; `accessFrom` and `codexArgs` in packages/llm were checked against this version.
FROM ${NODE} AS codex
ARG CODEX=0.157.0
ARG CODEX_SHA512=3TEPslRaNmlgJST5xMJJ9ZWXW1hr4RlVEpF0tO4NULNGj4b5naWlHa6PlSRiDpnMz322aJkz0uvyyKqc37rLJQ==
RUN node -e "const [v,want]=process.argv.slice(1);fetch('https://registry.npmjs.org/@openai/codex/-/codex-'+v+'-linux-x64.tgz').then((r)=>r.arrayBuffer()).then((b)=>{b=Buffer.from(b);const got=require('crypto').createHash('sha512').update(b).digest('base64');if(got!==want){console.error('wrong digest');process.exit(1)}require('fs').writeFileSync('/codex.tgz',b)})" "$CODEX" "$CODEX_SHA512" \
 && mkdir /x && tar -xzf /codex.tgz -C /x && install -m 755 "$(find /x -type f -name codex | head -1)" /codex \
 && install -m 755 "$(find /x -type f -name codex-code-mode-host | head -1)" /codex-code-mode-host && rm -rf /x /codex.tgz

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
COPY --from=codex /codex /usr/local/bin/codex
# The model calls its web search through this. It has the walls of the `codex` service around it.
COPY --from=codex /codex-code-mode-host /usr/local/bin/codex-code-mode-host
# What was shown to work was shown with this code and this CLI: `evaluation proof` goes by these.
RUN sha256sum /usr/local/bin/codex | cut -c1-64 >/app/codex.sha256 \
 && cd /app && { find apps packages -type f -not -path '*/node_modules/*' -print0 | LC_ALL=C sort -z | xargs -0 sha256sum; cat pnpm-lock.yaml codex.sha256; } | sha256sum | cut -c1-64 >/app/build.sha256
# A new volume takes over the owner and the mode of the folder it is mounted on. 999 is the group of
# the database server, which has to read its own password.
RUN install -d -o ${WOMA_UID} -g ${WOMA_GID} -m 700 /woma /woma/config /woma/files \
      /woma/access /woma/key /woma/backups /secrets/db-app /codex \
 && install -d -o ${WOMA_UID} -g 999 -m 2750 /secrets/db-owner \
 && install -d -o ${WOMA_UID} -g ${WOMA_GID} -m 710 /woma/run \
 && install -d -o ${WOMA_UID} -g ${WOMA_GID} -m 2770 /alerts
ENV NODE_ENV=production HOME=/tmp \
    PATH=/usr/local/bin:/usr/lib/postgresql/16/bin:/usr/bin:/bin
# So that a cleanup of unnamed images can tell these from those of something else.
LABEL project=woma
WORKDIR /app/packages/db
USER ${WOMA_UID}:${WOMA_GID}
