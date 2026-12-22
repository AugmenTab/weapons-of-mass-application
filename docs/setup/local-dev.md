# Local development

Requires Node 22+, pnpm and Docker.

## Start Postgres

```bash
docker compose up -d
```

This starts Postgres 16 as `wma-postgres` on localhost:5432 (user `wma`, password `wma`, database `wma`). If a container with that name is already running, skip this step.

## Configure

Copy `.env.example` to `.env` and fill in the keys you have. `.env.example` sets `WMA_MODE=legacy`, the explicit opt-in the original app now requires. Without it the API and worker refuse to start. The personal instance does not use this file; see [docs/personal/README.md](../personal/README.md). `DATABASE_URL` defaults to `postgres://wma:wma@localhost:5432/wma`. `APP_DB_PASSWORD` (default `wma_app`) is the password of the non-owner application role created by the migration.

## Install and migrate

```bash
pnpm install
pnpm db:migrate
```

Migrations run as the owner `wma`. They create the tables, enable and force row-level security, and create the `wma_app` role. The application connects as `wma_app`; the owner is for migrations and test cleanup only.

Other database scripts:

- `pnpm db:generate` writes a new migration after a change to `packages/db/src/schema.ts`.
- `pnpm db:check` verifies the migration history is consistent.

## Run the checks

```bash
pnpm db:test-up            # disposable test Postgres (project woma-test, 127.0.0.1:55432, tmpfs)
pnpm db:test-reset         # drop, recreate and migrate wma_test inside it
export TEST_DATABASE_URL=postgres://wma:wma@127.0.0.1:55432/wma_test
pnpm typecheck
pnpm lint
pnpm test
```

`pnpm db:test-reset --help` lists its flags: `--keep` keeps an existing database, plus `--no-migrate`, `--db`, `--project` and `--container`. The reset refuses before opening any destructive connection unless all of these hold:

- The database name is `wma_test` or `wma_test_<suffix>`.
- The container carries the `woma.disposable=1` / `woma.role=test` labels from `deploy/test/compose.yaml`.
- The URL is loopback and resolves to that container's published port.
- Nothing points at a personal instance's port, owner role or database.

The legacy `wma-postgres` dev container has no such labels, so it is refused. `pnpm db:test-down` removes the test container, and its data with it. The database integration tests use `TEST_DATABASE_URL` and fail with a clear message if it has not been migrated.

## Run the apps

```bash
pnpm --filter @wma/api dev      # http://localhost:3000/health
pnpm --filter @wma/web dev      # http://localhost:5173 (proxies /api, /auth, /confirm and /captcha to the API; a production reverse proxy must route the same four prefixes)
pnpm --filter @wma/worker dev
```

## Vault master key

`VAULT_MASTER_KEY` is the base64 encoding of 32 random bytes; it wraps each tenant's data key, which in turn encrypts stored credentials (Google refresh tokens, ATS passwords). Generate one with `openssl rand -base64 32` and put it in `.env`. The api and worker call `assertVaultConfigured()` at startup and exit non-zero with `vault: VAULT_MASTER_KEY missing or not 32 bytes` if it is absent or the wrong length. Losing or changing the key makes existing stored secrets unreadable (reported as `corrupt`); rotating it is a manual runbook, not supported in the app. The db tests set their own fixed key and need nothing in `.env`.
