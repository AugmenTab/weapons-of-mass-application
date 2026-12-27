# Personal instance (Record mode)

A private, local workspace for recording your own employment and commercial history. It runs on your machine, binds only to 127.0.0.1, and needs no Google account, model, mailbox, browser worker or profile. The app itself never applies, sends mail or contacts anyone, fetches nothing and runs no background work. Two separate commands do more, when you start or schedule them: one reads public job sources ([discovery.md](discovery.md)), the other sends an application you approved, or allowed in advance ([applying.md](applying.md)). See [record-mode.md](record-mode.md) for the guarantees, [capability-inventory.md](capability-inventory.md) for what is turned off, and [ledger.md](ledger.md) for recording, evidence and importing history, and [reports.md](reports.md) for reports, weekly logs and exports. [screening.md](screening.md) describes the offline vacancy screen, [evaluation.md](evaluation.md) how leads you supply are judged with it, and [verification.md](verification.md) how you verify who is behind them. [profile.md](profile.md) covers your private profile, and [inference.md](inference.md) why no model runs.

## Prerequisites

- Linux with Node 22 or newer and Docker with the Compose plugin. Rootless Docker works.
- pnpm 10.32.1, as pinned in `package.json`. Run `corepack enable`, or `npm i -g pnpm@10.32.1`.
- No GPU, model download, provider credentials or `.env` file. The personal instance ignores `.env`.

## First run

```bash
pnpm install --frozen-lockfile
pnpm personal:up
```

`personal:up` does the following:

1. Checks Node and Docker.
2. Creates owner-only settings once: generated database passwords, free loopback ports and a compose project name derived from the storage root.
3. Starts Postgres 16 on 127.0.0.1 in its own compose project and volume, and applies migrations.
4. Creates the single local owner with an owner-only sign-in secret.
5. Builds the web app and starts the API, which serves it, on 127.0.0.1.
6. Prints the URL and the secret file's location. The secret itself is never printed.

Open the URL, then paste the contents of the secret file into the sign-in form.

Repeated `personal:up` runs reuse the settings, data and secret. Nothing is reset or regenerated.

## Commands

| Command | What it does |
|---|---|
| `pnpm personal:up` | Start, or confirm running: preflight, settings, Postgres, migrations, owner, API. |
| `pnpm personal:status` | Mode, API readiness, database readiness and binding, storage permissions, stop and backup flags, and effective listeners (warns on any non-loopback address). Exits 0 only when healthy. |
| `pnpm personal:down` | Stops this instance's API (only the process recorded for this storage root), then its Postgres. Data is kept, and the volume is never removed. |
| `pnpm personal:backup [--out DIR]` | Pauses new writes and waits for changes in progress to be saved, then takes a consistent snapshot of the database and the file store. Encrypts it with your backup key and writes `woma-backup-<UTC>.wbk` (with `-2`, `-3`… if that name exists; nothing is ever overwritten), with per-file SHA-256 and the schema revision inside. One backup of an instance runs at a time; a second one waits for the first. The lock is held in the instance's database and is released if a backup is interrupted; what the interrupted run left behind is undone as described under *Failures and recovery*. An existing `--out` folder keeps its own permissions (the archive itself is 0600); a missing one is created 0700. |
| `pnpm personal:backup --verify ARCHIVE` | Decrypts and checks an archive without restoring it. |
| `pnpm personal:backup --recover` | Undoes what an interrupted backup left: resumes writes and removes its unencrypted staging folder. See *An interrupted backup*. |
| `pnpm personal:restore ARCHIVE --target NEW_DIR` | Verifies the archive, then restores it into a new, separate instance: new storage root, compose project, volume, ports, credentials and owner secret. Refuses the current instance or any non-empty directory. Live sessions are not carried over. |
| `pnpm personal:discover <run\|due\|status\|timer>` | Reads public job sources and saves what it finds as leads. See [discovery.md](discovery.md). |
| `pnpm personal:apply <prepare LEAD\|send\|auto\|status>` | Prepares an application from your approved profile, and sends it once after you approved it in the app. See [applying.md](applying.md). |
| `pnpm personal:rotate-secret` | Issues a new owner secret and ends every session. Use it after losing the secret file, or as routine rotation. |
| `pnpm personal:reconcile-files` | Compares stored evidence files with their recorded hashes. Marks missing or damaged ones, and deletes nothing. |
| `pnpm test:personal` | Fresh synthetic end-to-end run in throwaway directories, projects and ports. |
| `pnpm personal:demo` | The walkthrough, automated: a captioned screenshot of every step. See below. |

## See it working: `pnpm personal:demo`

Runs the whole walkthrough in a browser, with synthetic data only, on a disposable instance with
its own project (prefix `woma-demo-`), ports and owner secret. Your own instance is not touched,
and the run fails if any request leaves the machine. It takes a few seconds after the containers
start and prints the path of an `index.html` to open:

1. Sign in (Record mode).
2. Record an application with a synthetic receipt, then an interview from it.
3. Import a synthetic history (preview first), then the employment and commercial histories.
4. Freeze an employment report for Dec 13–19, 2026.
5. Export a PDF, then a ZIP with the CSV and the one receipt picked.
6. Enter a weekly requirement, select two actions by hand, prepare and export the weekly log.
7. Correct the application with a reason; the report flags the change; prepare revision 2.
8. Prepare the separate commercial (private) report; list saved reports.
9. Add a reminder on the home page.

Each step has a screenshot and caption, and the exported files are kept in `files/` beside it.
The instance is removed at the end. To look around in it yourself, use
`pnpm personal:demo --keep`: it prints the address and where the owner secret is, and
`pnpm personal:demo --clean <root>` removes it later (the walkthrough itself is kept).

## Where things live

Paths are relative to your home directory. `WMA_HOME` overrides the storage root; use an absolute path or `~/…`.

| Path | Contents | Mode |
|---|---|---|
| `~/.local/share/woma/config/personal.env` | Generated settings and database passwords | 0600 |
| `~/.local/share/woma/config/owner-secret` | Owner sign-in secret | 0600 |
| `~/.local/share/woma/files/` | Evidence and report files | 0700 |
| `~/.local/share/woma/run/` | API pid and log, backup flag and run records, count of changes in progress | 0700 |
| `~/.local/share/woma/backups/` | Encrypted backups | 0700 |
| `~/.config/woma/backup.key` | Backup key (`WMA_BACKUP_KEY_FILE` overrides); its folder keeps its own permissions | 0600 |
| Docker volume `<project>_pgdata` | The database | – |

A backup covers the database and the whole file store, including private commercial terms. That's everything the instance is authorized to hold.

**Keep the backup key separate from the backups.** The first backup creates the key. Copy it to a password manager or offline media. Without it no archive can be decrypted, and nobody can recover it for you.

## Failures and recovery

| Message | Meaning and fix |
|---|---|
| `Docker is not available` | Start the Docker daemon, or install Docker. |
| `port 127.0.0.1:N is taken by another program` | Another program holds the port. Stop it, or change `WMA_PG_PORT` / `WMA_API_PORT` in the settings file, then run `up` again. |
| `the API did not become ready` | The last log lines are shown, and the full log is in `run/api.log`. Postgres stays up. Fix the cause and rerun `up`, which is safe to repeat. |
| `the owner secret file … is missing` | Run `pnpm personal:rotate-secret`. |
| `the stop flag … is present` | Someone deliberately created `<WMA_HOME>/STOP`. Remove it to start. |
| `this archive was encrypted with a different key` / `damaged or was altered` | Wrong key file, or a corrupted archive. Nothing was restored. |

If startup stops partway, `personal:up` can always be rerun. `personal:down` stops whatever parts are running.

### An interrupted backup

A backup that is killed or crashes partway (Ctrl-C twice, a closed terminal, a power cut) can
leave two things behind:

- **Writes paused.** Its maintenance flag stays in `run/maintenance`, so saving anything in the
  app answers "A backup is in progress". `personal:status` shows `backup flag present` and a
  `backup run` line.
- **Unencrypted data.** Its staging folder, `.staging-<run token>` inside the backup's output
  folder (the instance's `backups/` or the `--out` folder), still holds the plain database dump
  and a copy of the file store. It is owner-only (0700), but it is not encrypted.

Each run records its token, its exact staging folder and the identity of its output folder in
`run/backup-runs/<token>.json` before it creates anything, so recovery removes exactly what that
run made: never another run's or another instance's staging folder in the same output folder.
Recovery happens:

1. **Automatically** at the start of the next backup, and on `pnpm personal:up`.
2. **On demand** with `pnpm personal:backup --recover`. It says what it removed, or "no
   interrupted backup found". If a backup is still running it refuses and changes nothing; let
   that backup finish (it cleans up after itself).

Writes always resume: an interrupted run's maintenance flag is lowered even when its files
cannot be cleaned up yet.

**If the output folder is unavailable** (a disconnected drive, a renamed or read-only folder, or
an empty mount point where the drive used to be), the staging folder cannot be verified or
removed. Recovery then reports `NOT YET REMOVED: unencrypted staging folder …` with the reason
and keeps that run's record, and `--recover` exits with status 1. Reconnect the drive or fix the
folder's permissions, then run `pnpm personal:backup --recover` again (it is also retried on every
backup and start). The record is removed only once the folder is verifiably gone. The same
applies if a backup's own cleanup fails at the end: it says so, and the next recovery retries.

All three take the backup lock first, so recovery can never interfere with a backup that is
actually running. Do not delete `run/maintenance` or a `.staging-*` folder by hand while a
backup might be running.

## Stop flag

Creating `<WMA_HOME>/STOP` (or setting `WMA_STOP=1`) blocks every external action and worker start, whatever the configuration. `personal:up` refuses to start while it is present.

## Rollback

Turn off the standing permission and remove the timer first. Stop the instance with `personal:down`, keep its encrypted backup, then check out the earlier code in a separate worktree. Do not go back to a backup from before the last application: it does not know that it was sent. Prefer a corrected version over an earlier one. Code from before verification cannot see supporting pages in a newer database, so it cannot take them for listings. That was tried for reading leads from a newer database, and for nothing else. Never point a legacy worker at the personal database, never remove the personal volume, and there is no automatic fallback to the legacy mode.

## Tests

- `pnpm db:test-up && pnpm db:test-reset` provides the isolated integration-test database. Set `TEST_DATABASE_URL=postgres://wma:wma@127.0.0.1:55432/wma_test`, then run `pnpm test`.
- `pnpm test:personal` starts everything from scratch:
  1. Checks the browser flows with an egress monitor, including ledger quick entry, every manual entry path, CSV import, reports, a weekly log, exports and the separate commercial history.
  2. Restarts the instance twice. Imports a synthetic history with a linked receipt, then checks that the ledger and files are identical after another restart. Prepares and exports a report (PDF, CSV, JSON and a ZIP with one receipt) and checks the saved files are byte-identical after a restart.
  3. Backs it up, then checks that wrong keys, altered archives and invalid archives are refused, and that restoring in place is refused.
  4. Restores into a second instance and signs in to it. Checks that its ledger events, links, evidence and file hashes match the original, that the receipt downloads unchanged, and that the saved report and its export files match byte for byte.
  5. Removes the throwaway projects.

  Evidence, meaning screenshots, a status transcript and `summary.json`, stays in the printed temporary directory, outside the repository.
