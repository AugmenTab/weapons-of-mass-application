# Operating WoMA with Docker Compose

Version 1, for the stack in `deploy/personal` with migration `0038_spent_passes`. This is the supported way to run a personal instance. The host needs Docker with the Compose plugin (2.24.4 or newer) and a checkout of this repository. It needs no Node, pnpm, Playwright or TypeScript.

Run every command in `deploy/personal`:

```bash
cd deploy/personal
docker compose up -d --build            # start, and upgrade
docker compose run --rm admin secret    # what to sign in with
```

Then open <http://127.0.0.1:4317>. The first build takes a few minutes and about 3 GB.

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
| `discovery-schedule`, `applications-schedule` | always, but each does nothing until you turn it on | like the command it repeats | like it |

After the first start both schedules are off, there is no permission to send, and nothing is read or sent. The programs run without root, without capabilities and on a read-only image. Only `init` and `admin` get the password of the database owner. No container can control Docker.

## Every day

| Command | |
|---|---|
| `docker compose ps` | What is running |
| `docker compose run --rm admin status` | Ready or not, stop, permissions, unclear attempts, backups |
| `docker compose run --rm discovery run` | Read the sources once |
| `docker compose run --rm discovery status` | The last runs |
| `docker compose run --rm applications prepare LEAD_ID` | Read a form and prepare a version. Sends nothing |
| `docker compose run --rm applications send` | Send what you approved in the app, once |
| `docker compose run --rm applications status` | Attempts in short |
| `docker compose logs -f discovery-schedule` | What a schedule said |
| `docker compose down` | Stop everything, the schedules too. All data stays |

**Never add `-v` to `down`.** It deletes the database, the files, the backups and the key. No problem described here is solved by it.

After a restart of the machine, Docker brings back what was running, if Docker itself starts at boot. For rootless Docker that needs `loginctl enable-linger`.

## Stop and resume

```bash
docker compose run --rm admin stop      # from now on nothing is read or sent
docker compose run --rm admin resume
```

Stop reaches a program that is at work before its next step. A form that is being filled in is not sent. A request that has already left cannot be called back; its attempt is *Received* or *Unclear*. The app stays usable. Stop survives restarts.

## Schedules

Both are off until you turn them on, and each is separate:

```bash
docker compose run --rm admin schedule discovery on       # reads the sources when the daily run is due
docker compose run --rm admin schedule applications on    # after a run, sends what your standing permission covers
docker compose run --rm admin schedule applications off
```

They stay as you set them through `down`, `up` and an upgrade. `admin status` shows them. Turning one off also ends what it is doing, like stop does. With only `discovery` on, nothing is ever sent, also when a permission is on. `applications` without a permission (**Applications** in the app) does nothing. See [discovery.md](discovery.md) and [applying.md](applying.md).

## Settings

```bash
docker compose run --rm -T admin settings > discovery.json
docker compose run --rm -T admin set-settings < discovery.json
```

Wrong settings are refused by name, and the old ones stay. Port, time zone and the mail folder are in `.env`; see `.env.example`. Keep `discovery.json` out of the repository; it says what you look for.

## Sign-in

`admin secret` shows the owner secret. It is in no log. `admin new-secret` makes another and ends every session.

## Backup

```bash
docker compose run --rm admin backup
docker compose run --rm admin verify                                 # decrypts and checks the newest
docker compose run --rm -T admin export > ~/woma.wbk                 # copy it out of Docker
docker compose run --rm -T admin key > ~/woma.key && chmod 600 ~/woma.key
```

A backup that only exists in a Docker volume is lost with it, so always export. Keep the archive and the key apart. Without the key nobody can read the archive. The discovery settings are not in it: keep your `discovery.json` too. While a backup is made, saving pauses for a moment. A form that is being filled in just then is either not sent, or is in the backup as an attempt, so that a restored copy does not send it again.

If a backup breaks off, saving can stay paused. `admin recover` puts that right, and so does the next start.

`admin check-files` compares the stored files with their recorded hashes and deletes nothing.

## Restore

A restore fills a **new** project and never touches the old one. Give it a name and a port of its own, in every command:

```bash
export COMPOSE_PROJECT_NAME=woma-restored WOMA_PORT=4318
docker compose build
docker compose run --rm -T admin import-key < ~/woma.key
docker compose run --rm -T admin restore < ~/woma.wbk
docker compose up -d
docker compose run --rm -T admin set-settings < discovery.json    # they are not in a backup
docker compose run --rm admin secret
```

Afterwards stop is on, both schedules are off, every approval and permission is withdrawn, and earlier sessions are over. Attempts, unclear ones, receipts and the history are there as they were.

**Before `admin resume`: enter in the app every application that was sent after the backup.** The copy cannot know about them and could send them again. Your mail and the old project show them. Stop the old project for good, so that two do not send for you.

- *A wrong key*: nothing is changed. Import the right one and repeat.
- *The restore breaks off*: that project refuses to start. Remove that new, half-filled project (`docker compose -p woma-restored down -v`, with that name and no other) and begin again. The archive and the old project are not affected.

## Upgrade and going back

```bash
docker compose run --rm admin backup && docker compose run --rm -T admin export > ~/before.wbk
git pull
docker compose up -d --build
```

`init` applies new migrations before anything else starts. If one fails, the database stays as it was, the app stays down and nothing can send. `docker compose logs init` says why. Check out the version before and start it again.

An earlier version refuses a newer database and changes nothing. To go back after a successful migration, check out the earlier version and restore the backup from before **into a new project**, as above, with the same care about what was sent since.

## An older installation

Until this version WoMA ran on the host (`pnpm personal:up`), with a systemd timer if you had installed it. This project does not take that over, change it or delete it. Two instances that both send could apply twice, so move in this order:

1. `./find-older.sh` lists what is there. It only looks.
2. If it shows a timer that is ON, switch it off: `systemctl --user disable --now woma-discover.timer`. Turn off the standing permission in the old app.
3. Build, but do not start, the new project: `docker compose build`.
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
   docker compose run --rm -T admin import-key < ~/.config/woma/backup.key
   docker compose run --rm -T admin restore < ~/.local/share/woma/backups/woma-backup-….wbk
   docker compose up -d
   ```

6. Compare the two in the browser. Then stop the old one's containers (`docker stop`, with the names from step 1) and its API process. Keep its folder, volume and key until you are sure.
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
| Job alerts cannot be read | The programs run as user 1000. With rootless Docker that is not your account, so let others read that one folder (`chmod o+rX`, and `o+x` on the folders above it) |

## Checks

`tests/compose/run.sh` runs this whole stack against made-up job boards in throwaway projects named `woma-ct-*`: first start, restarts, schedules, sending, stop, crash, backup, restore, upgrade and going back. It needs bash, curl and Docker.
