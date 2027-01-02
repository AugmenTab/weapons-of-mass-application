# Capability inventory (phase 00 baseline)

Traced from the root `package.json` through `apps/api/src/main.ts`, `apps/worker/src/main.ts` and `apps/web/vite.config.ts` at fork `main` 887dd14. It lists every path that can act outside the machine or run work in the background, and how Record mode treats it. Record mode, the only mode a personal instance supports, is defined in [record-mode.md](record-mode.md).

## Startup paths

| Entry | What it did before phase 00 | Record mode |
|---|---|---|
| `pnpm dev` | Runs API, worker and the web dev server together. | Not used. `docker compose up -d` in `deploy/personal` starts only Postgres and the API, which serves the built web app. |
| `apps/api/src/main.ts` | Loads `.env`, requires the vault key and `SESSION_SECRET`, counts demo tenants and serves every route on all interfaces. | Starts only with `WMA_MODE=record`. Doesn't load `.env` or need the vault or Google, and binds to 127.0.0.1. Mounts only local routes. |
| `apps/worker/src/main.ts` | Constructs the model client, starts pg-boss, registers every job handler and schedule, starts the pending-job dispatcher and optionally the demo forms server. | Exits before constructing anything. A missing or unknown mode exits non-zero. The stop flag wins over any mode. |
| `apps/worker/src/personal/main.ts` | Added in phase 06. | Not part of Record mode. Starts only with `WMA_MODE=discover`, reads public job interfaces and the pages named in its settings, saves leads and judges them by fixed rules. Loads no `.env`, mail, model, browser or queue client. See [discovery.md](discovery.md). |
| `apps/worker/src/personal/apply-main.ts` | Added in phase 07. | Not part of Record mode. Starts only with `WMA_MODE=apply`. Opens the form of a verified lead, and sends a version the owner approved, or that a standing permission covers (off by default), once, through one connection it controls (`exit.ts`). Loads no `.env`, mail, model or queue client. See [applying.md](applying.md). |
| `apps/worker/src/personal/evaluation-main.ts` | Added in phase 09. | Not part of Record mode. Starts only with `WMA_MODE=read`. Has Codex read open public postings, and collected public pages about employers, inside a bounded permission the owner gave, and judges them again. See [inference.md](inference.md). |
| `apps/worker/src/personal/codex-main.ts` | Added in phase 09. | The Codex CLI behind a service with two questions, its sign-in, and the gate that lets it reach two addresses. |
| `apps/web/vite.config.ts` | Dev server on 5173 that proxies `/api`, `/auth`, `/confirm` and `/captcha` to the API. | Not used. The API serves the static build from the same loopback origin. |

## Background work (pg-boss, worker)

| Job or loop | Trigger | Effect |
|---|---|---|
| `daily-run.tick` (hourly), `daily-run`, `daily-run.cleanup` (03:30) | schedule | Discovery, posting fetch, model judging and submission handoff |
| `submit-application` | queue | Browser submission to ATS forms |
| `follow-up`, `follow-up.reconcile` (hourly :17) | queue / schedule | Outbound mail and status reconciliation |
| `mail-sync.tick` (hourly :07), `mail-sync` | schedule | Gmail polling |
| `book-interview`, `reminders`, `schedule-reminders` | queue | Calendar writes and outbound mail |
| `digest.tick` (hourly), `digest` | schedule | Outbound mail |
| `prep-plan`, `negotiation` | queue | Model calls and page fetches |
| `profile.build` | queue | Drive, LinkedIn and GitHub reads, plus model calls |
| `simulated-recruiter` | queue plus an interval timer | Writes to the demo mailbox |
| pending-job dispatcher | `setInterval` poll | Replays `pending_jobs` rows into pg-boss |
| demo forms server | `DEMO_FORMS_PORT` | Local HTTP server for demo forms |

In Record mode none of these are registered, scheduled or polled. Rows already in `pending_jobs` or pg-boss tables are left untouched and are never replayed.

## External clients

| Client | Constructed in | Guard |
|---|---|---|
| Codex CLI, the only model backend ([inference.md](inference.md)) | `packages/llm/src/{client,codex,live,service}.ts` | `model_call`, `cli_exec` |
| Google OAuth, Drive, Gmail, Calendar | `packages/google/src/*` | `account_change`, `external_read`, `outbound_email`, `calendar_write` |
| Discovery HTTP (job boards, company pages) | `packages/discovery/src/http.ts` | `external_read` |
| Playwright Chromium | `apps/worker/src/submission/browser.ts` | `browser_action` |
| pg-boss producers (API) | `apps/api/src/services/queue.ts` and other `getBoss` callers | `workflow_dispatch` |
| pg-boss consumer (worker) | `apps/worker/src/boss.ts` | `workflow_dispatch` |
| Demo forms server | `apps/worker/src/demo/forms-server.ts` | `demo_entry` |

Each constructor calls `assertExternalCapability`. Outside an explicitly opted-in legacy process (`WMA_MODE=legacy` without a personal configuration and without the stop flag), the call throws `CapabilityDeniedError` before any client exists.

## Public routes outside the session middleware (legacy app)

| Route | Purpose | Record mode |
|---|---|---|
| `GET /health` | Liveness | Kept. It returns only `status` and `mode`. |
| `/auth/google/*` | Google OAuth | Absent. Probes are audited by category. |
| `POST /auth/demo` | Demo sign-in with a token | Absent. Probes are audited. |
| `/captcha/*` | Single-use CAPTCHA hand-off page | Absent. Probes are audited. |
| `/confirm/*` | Single-use interview confirmation page | Absent. Probes are audited. |
| `POST /auth/signout` | Sign out | Kept in Record mode as part of local auth. |

Every legacy `/api/*` route family is also absent in Record mode: runs, search, admin, sources, profile, survey, companies, applications, board, interviews, settings, usage and me. That includes GET routes with side effects such as `/api/admin` queue triggers.
