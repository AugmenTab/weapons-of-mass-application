# Operating WoMA with Docker Compose

Version 1, for the stack in `deploy/personal` with migration `0041_reply_issues`. This is the supported way to run a personal instance. The host needs Docker with the Compose plugin (2.24.4 or newer) and a checkout of this repository. It needs no Node, pnpm, Playwright or TypeScript.

Run every command in `deploy/personal`:

```bash
cd deploy/personal
docker compose up -d --build            # start, and upgrade
docker compose run --rm admin secret    # what to sign in with
```

Then open <http://127.0.0.1:4317>. The first build takes a few minutes and about 3.5 GB.

If WoMA ran on this machine before, do *An older installation* first.

## What runs

| Service | Runs | Can reach | Can write |
|---|---|---|---|
| `postgres` | always | nothing | the database |
| `app` | always, at 127.0.0.1 only | the database | records through its limited database role, files |
| `setup`, `init` | once at each start: passwords, migrations, the owner | the database | everything |
| `admin` | when you call it | the database and the app | everything |
| `discovery` | when you call it | the database, the web | records |
| `applications` | when you call it | the database, the web | records, files (receipts) |
| `evaluation` | when you call it | the database, `codex` | records |
| `codex`, `codex-gate` | always, but idle until `evaluation` asks | two addresses of OpenAI ([inference.md](inference.md#the-walls-around-the-cli)) | the sign-in of Codex |
| `discovery-schedule`, `search-schedule`, `applications-schedule` | always, but each does nothing until you turn it on | like the command it repeats | like it |

After the first start both schedules are off, there is no permission to send, and nothing is read or sent. The programs run without root, without capabilities and on a read-only image. With job alerts on, one more service copies your mail folder for discovery, also while the schedules are off, but never while stop is on; see [discovery.md](discovery.md). Only `init` and `admin` get the password of the database owner. No container can control Docker.

## Every day

| Command | |
|---|---|
| `docker compose ps` | What is running |
| `docker compose run --rm admin status` | Ready or not, stop, permissions, unclear attempts, backups |
| `docker compose run --rm discovery run` | Read the sources once |
| `docker compose run --rm discovery status` | The last runs |
| `docker compose run --rm evaluation status` | What Codex may read, and what waits. See [inference.md](inference.md) |
| `docker compose run --rm evaluation run` | Have Codex read open postings, inside the permission you gave |
| `docker compose run --rm evaluation research` | What is known about employers, and whether it counts. See [employer-research.md](employer-research.md) |
| `docker compose run --rm applications prepare LEAD_ID` | Read a form and prepare a version. Sends nothing |
| `docker compose run --rm applications send` | Send what you approved in the app, once |
| `docker compose run --rm applications status` | Attempts in short |
| `docker compose logs -f discovery-schedule` | What a schedule said |
| `docker compose down` | Stop everything, the schedules too. All data stays |

`admin` starts nothing, not even the database. If a command needs it and it is not running, it says so: `docker compose up -d --wait postgres` starts the database alone.

**Never add `-v` to `down`.** It deletes the database, the files, the backups and the key. No problem described here is solved by it.

After a restart of the machine, Docker brings back what was running, if Docker itself starts at boot. For rootless Docker that needs `loginctl enable-linger`.

## Stop and resume

```bash
docker compose run --rm admin stop      # from now on nothing is read or sent
docker compose run --rm admin resume
```

Both work while the database is down or still starting, and neither starts it. So does `admin schedule … off`. Turning one on needs the database, and a project that is set up. In an emergency run `admin stop` first and look for the cause afterwards: whatever Docker restarts then finds stop on. If even that command does not run, `docker compose down` ends everything.

Stop reaches a program that is at work before its next step. A form that is being filled in is not sent. A request that has already left cannot be called back; its attempt is *Received* or *Unclear*. The app stays usable. Stop survives restarts.

## Schedules

Both are off until you turn them on, and each is separate:

```bash
docker compose run --rm admin schedule discovery on       # reads the sources when the daily run is due
docker compose run --rm admin schedule search on          # has Codex search LinkedIn and Indeed, and assess
docker compose run --rm admin schedule applications on    # after a run, sends what your standing permission covers
docker compose run --rm admin schedule applications off
```

They stay as you set them through `down`, `up` and an upgrade. `admin status` shows them. Turning one off also ends what it is doing, like stop does: what it started may not send any more from the moment the command has answered, also if you turn the schedule on again at once. A request that has already left cannot be called back. Commands that you run yourself, such as `applications send`, do not depend on a schedule. With only `discovery` on, nothing is ever sent, also when a permission is on. `applications` without a permission (**Applications** in the app) does nothing. See [discovery.md](discovery.md) and [applying.md](applying.md).

## Settings

Keep the file in a private folder outside the repository, because it says what you look for:

```bash
mkdir -p -m 700 ~/woma-private
./save.sh ~/woma-private/discovery.json settings
docker compose run --rm -T admin set-settings < ~/woma-private/discovery.json
```

Before you have set any, the file holds `{}`, which stands for the defaults. Wrong settings are refused by name, and the old ones stay. Port, time zone and the mail folder are in `.env`; see `.env.example`.

## Sign-in

`admin secret` shows the owner secret. It is in no log. `admin new-secret` makes another and ends every session.

## Backup

```bash
mkdir -p -m 700 ~/woma-private
docker compose run --rm admin backup
docker compose run --rm admin verify               # decrypts and checks the newest
./save.sh ~/woma-private/woma.wbk export           # copy it out of Docker
./save.sh ~/woma-private/woma.key key
```

`save.sh` makes a file that only you can read, whatever your umask is. It appears when all of it is there. If anything fails, a file that was there before stays as it was. Do not use `>` for these: it makes the file readable first, and empties the old one before Docker has even started.

A backup that only exists in a Docker volume is lost with it, so always export. Keep the archive and the key apart. Without the key nobody can read the archive. The discovery settings are not in it: keep your `discovery.json` too. While a backup is made, saving pauses for a moment. A form that is being filled in just then is either not sent, or is in the backup as an attempt, so that a restored copy does not send it again.

If a backup breaks off, saving can stay paused. `admin recover` puts that right, and so does the next start.

`admin check-files` compares the stored files with their recorded hashes and deletes nothing.

## Restore

A restore fills a **new** project and never touches the old one. Give it a name and a port of its own, in every command:

```bash
export COMPOSE_PROJECT_NAME=woma-restored WOMA_PORT=4318
docker compose build
docker compose up -d --wait postgres      # only the database
docker compose run --rm -T admin import-key < ~/woma-private/woma.key
docker compose run --rm -T admin restore < ~/woma-private/woma.wbk
docker compose up -d
docker compose run --rm -T admin set-settings < ~/woma-private/discovery.json    # they are not in a backup
docker compose run --rm admin secret
```

A start and a restore of the same project never mix: the one that comes second waits, and a restore is refused when the project has been set up meanwhile. No schedule can be turned on during either, and a restore turns all of them off.

Afterwards stop is on, both schedules are off, every approval and permission is withdrawn, and earlier sessions are over. Attempts, unclear ones, receipts and the history are there as they were.

**Before `admin resume`: enter in the app every application that was sent after the backup.** The copy cannot know about them and could send them again. Your mail and the old project show them. Stop the old project for good, so that two do not send for you.

- *`another run is still going`*: the backup was made during a discovery run. The copy takes that run over at most 15 minutes after the backup; until then it starts no other.
- *A wrong key*: nothing is changed. Import the right one and repeat. That works as long as the project has no backup of its own and none is being made.
- *The restore breaks off*: that project refuses to start. Remove that new, half-filled project (`docker compose -p woma-restored down -v`, with that name and no other) and begin again. The archive and the old project are not affected.

## Upgrade and going back

```bash
docker compose run --rm admin backup && ./save.sh ~/woma-private/before.wbk export
git pull
docker compose up -d --build
```

`init` applies new migrations before anything else starts. If one fails, the database stays as it was, the app stays down and nothing can send. `docker compose logs init` says why. Check out the version before and start it again.

An earlier version refuses a newer database and changes nothing. To go back after a successful migration, check out the earlier version and restore the backup from before **into a new project**, as above, with the same care about what was sent since.

## An older installation

Until this version WoMA ran on the host (`pnpm personal:up`), with a systemd timer if you had installed it. This project does not take that over, change it or delete it. Two instances that both send could apply twice, so move in this order:

1. `./find-older.sh` lists what is there. It only looks. If the old one had its own `WMA_HOME`, `WMA_BACKUP_KEY_FILE`, `XDG_CONFIG_HOME` or `XDG_DATA_HOME`, set them for this command too. If it says **INCOMPLETE**, something could not be looked at: do not take the list for all there is.
2. If it shows a timer that runs now or starts by itself, switch it off: `systemctl --user disable --now woma-discover.timer`. Run step 1 again, and go on when it says *not running now, does not start by itself*. If systemd did not answer, find out first. Turn off the standing permission in the old app.
3. Give the new project a port of its own, since the old app has 4317 as well: write `WOMA_PORT=4318` into `deploy/personal/.env`. Then build, but do not start: `docker compose build`.
4. Make a backup of the old instance. Its database container has to be running.

   ```bash
   export COMPOSE_FILE=compose.yaml:compose.from-host.yaml
   export WOMA_OLD_HOME=~/.local/share/woma WOMA_OLD_KEY_DIR=~/.config/woma
   export WOMA_OLD_PROJECT=woma-personal-…    # its database container, without -postgres-1
   export WOMA_OLD_USER=0:0          # rootless Docker. Otherwise: $(id -u):$(id -g)
   docker compose run --rm from-host
   unset COMPOSE_FILE
   ```

5. Fill the new project with it. The archive is in `~/.local/share/woma/backups`.

   ```bash
   docker compose up -d --wait postgres
   docker compose run --rm -T admin import-key < ~/.config/woma/backup.key
   docker compose run --rm -T admin restore < ~/.local/share/woma/backups/woma-backup-….wbk
   docker compose up -d
   ```

6. Compare the two in the browser, the old one at port 4317 and the new one at 4318. Open one of them in a private window: a browser keeps one sign-in for 127.0.0.1, whatever the port. Then stop the old one's containers (`docker stop`, with the names from step 1) and its API process. Keep its folder, volume and key until you are sure. The new one can stay at 4318, or take 4317 now: change `.env` and run `docker compose up -d`.
7. The settings are not in a backup: `docker compose run --rm -T admin set-settings < ~/.local/share/woma/config/discovery.json`
8. `docker compose run --rm admin resume`, give the permission again if you want one, and turn on the schedules you want.

To go back before step 8, `docker compose down` and start the old containers. Nothing there was changed except for one more backup.

## When something is wrong

| What you see | What to do |
|---|---|
| `port is already allocated` | Set `WOMA_PORT` in `.env` |
| `all predefined address pools have been fully subnetted` | Docker has no networks left. Remove projects you do not use, or add pools to Docker's `daemon.json` |
| `app` is not running | `docker compose logs init`, then `docker compose logs app` |
| `the database is newer than this version` | *Upgrade and going back* |
| `not ready` from a command or a schedule | A migration did not go through: `docker compose logs init` |
| Saving says a backup is in progress, and none is | `admin recover` |
| `the database is not running` | `docker compose up -d`, or `docker compose up -d --wait postgres` before a restore |
| Job alerts cannot be read | `docker compose logs alerts-copy`. It reads the folder as you. If you deleted the folder and made it again, run `docker compose restart alerts-copy`. Without rootless Docker, say who you are in `.env`: `WOMA_ALERTS_USER=` with the numbers of `id -u` and `id -g`, such as `1000:1000`. Do not open the folder to others |

## Checks

`tests/compose/run.sh` runs this whole stack against made-up job boards in throwaway projects named `woma-ct-<run>-*`: first start, restarts, schedules, sending, stop, crash, backup, restore, upgrade, going back, and reading with a stand-in for Codex. It needs bash, curl and Docker. It removes only what that run made, and fails if any part does not get to its end.
