#!/usr/bin/env bash
# Drops, recreates and migrates the integration-test database inside the disposable woma-test
# Postgres (start it with `pnpm db:test-up`). All safety checks live in
# packages/db/src/ops/test-db-cli.ts and run before any destructive statement: approved test
# database name, disposable test container marker, loopback URL resolving to that container,
# and never a personal instance. `--help` lists the options.
set -euo pipefail
cd "$(dirname "$0")/.."
exec pnpm --silent -F @wma/db test-db "$@"
