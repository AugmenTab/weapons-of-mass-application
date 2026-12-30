# Personal instance (Record mode)

A private, local workspace for recording your own employment and commercial history. It runs on your machine, binds only to 127.0.0.1, and needs no Google account, model, mailbox, browser worker or profile. The app itself never applies, sends mail or contacts anyone, fetches nothing and runs no background work. Separate services do more, when you turn them on: one searches LinkedIn and Indeed and assesses what is open ([search.md](search.md)), and three have commands of their own: one reads public job sources ([discovery.md](discovery.md)), one has Codex read what the rules could not, inside a permission you give ([inference.md](inference.md)), and one sends an application you approved, or allowed in advance ([applying.md](applying.md)). Searching, reading job sources and applying can each be scheduled. See [record-mode.md](record-mode.md) for the guarantees, [capability-inventory.md](capability-inventory.md) for what is turned off, and [ledger.md](ledger.md) for recording, evidence and importing history, and [reports.md](reports.md) for reports, work-search logs and downloads. [screening.md](screening.md) describes the offline vacancy screen, [evaluation.md](evaluation.md) how leads you supply are judged with it, and [verification.md](verification.md) how you verify who is behind them. [profile.md](profile.md) covers your private profile, [employer-research.md](employer-research.md) what public pages say about an employer, and [release.md](release.md) what to check before a new version.

## Running it

With Docker Compose, in `deploy/personal`. The host needs nothing else. **[operating.md](operating.md) has every command**: starting, signing in, schedules, stop, backup, restore, upgrading, and moving an older installation that ran on the host.

```bash
cd deploy/personal
docker compose up -d --build
docker compose run --rm admin secret
```

## See it working: `pnpm personal:demo`

For development, like everything below: this and the tests need Node 22 or newer, pnpm 10.32.1 (`corepack enable`) and `pnpm install --frozen-lockfile`.

Runs the whole walkthrough in a browser, with synthetic data only, on a disposable instance with
its own project (prefix `woma-demo-`), ports and owner secret. Your own instance is not touched,
and the run fails if any request leaves the machine. It takes a few seconds after the containers
start and prints the path of an `index.html` to open:

1. Sign in (Record mode).
2. Record an application with a synthetic receipt, then an interview from it.
3. Import a synthetic history (preview first), then the employment and commercial histories.
4. Freeze an employment report for Dec 13–19, 2026.
5. Download the PDF, then a ZIP with the one receipt picked.
6. Enter the number of searches asked for, prepare the work-search log of the dates chosen and download it.
7. Correct the application with a reason; the report flags the change; prepare revision 2.
8. Prepare the separate commercial (private) report; list saved reports.
9. Add a reminder on the home page.

Each step has a screenshot and caption, and the downloaded files are kept in `files/` beside it.
The instance is removed at the end. To look around in it yourself, use
`pnpm personal:demo --keep`: it prints the address and where the owner secret is, and
`pnpm personal:demo --clean <root>` removes it later (the walkthrough itself is kept).

## Where things live

In Docker volumes named after the project (`woma_…`). Nothing is stored in the repository or in your home directory.

| Volume | Contents | Who can open it |
|---|---|---|
| `pgdata` | The database | `postgres` |
| `files` | Evidence and report files | `app`, `applications`, `admin` |
| `access` | The owner secret | `admin` |
| `db-owner`, `db-app` | The two database passwords | `postgres`, `init`, `admin`; all but `postgres` |
| `config` | Discovery settings | `discovery` (to read), `admin` |
| `run` | Stop, the pause for a backup, changes in progress | all but `postgres`; only `app` and `admin` can write |
| `backups` | Encrypted backups | `admin` |
| `key` | The backup key | `admin` |
| `codex` | The sign-in of the Codex CLI. In no backup | `codex` |

A backup covers the database and the whole file store, including private commercial terms. The key is not in it, and without the key nobody can read it.

### An interrupted backup

A backup that is killed can leave saving paused, and an unencrypted working copy (owner-only, inside the `backups` volume). Each run records what it makes before it makes it, so recovery removes exactly that and never a running backup's. It happens at the next backup, at the next start, and with `admin recover`. If the copy cannot be removed, it says `NOT YET REMOVED` with the reason and tries again the next time.

## Tests

- `pnpm db:test-up && pnpm db:test-reset` provides the isolated integration-test database. Set `TEST_DATABASE_URL=postgres://wma:wma@127.0.0.1:55432/wma_test`, then run `pnpm test`.
- `tests/compose/run.sh` checks the Compose stack itself, see [operating.md](operating.md#checks).
- `pnpm test:personal` starts everything from scratch, with the API as a process on the host:
  1. Checks the browser flows with an egress monitor, including ledger quick entry, every manual entry path, CSV import, reports, a work-search log, downloads and the separate commercial history.
  2. Restarts the instance twice. Imports a synthetic history with a linked receipt, then checks that the ledger and files are identical after another restart. Prepares and exports a report (PDF, CSV, JSON and a ZIP with one receipt) and checks the saved files are byte-identical after a restart.
  3. Backs it up, then checks that wrong keys, altered archives and invalid archives are refused, and that restoring in place is refused.
  4. Restores into a second instance and signs in to it. Checks that its ledger events, links, evidence and file hashes match the original, that the receipt downloads unchanged, and that the report and the files drawn from it match byte for byte.
  5. Removes the throwaway projects.

  Evidence, meaning screenshots, a status transcript and `summary.json`, stays in the printed temporary directory, outside the repository.
