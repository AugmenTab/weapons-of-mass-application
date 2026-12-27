#!/bin/sh
# Looks for WoMA on this machine from before Docker Compose ran all of it, and for anything that
# could collide with it. Only looks. It changes, stops and removes nothing, and opens no file.
found=0
say() { found=1; printf '%s\n' "$*"; }
data=${WMA_HOME:-$HOME/.local/share/woma}
[ -d "$data" ] && say "older instance:   $data"
[ -e "${WMA_BACKUP_KEY_FILE:-$HOME/.config/woma/backup.key}" ] &&
  say "its backup key:   ${WMA_BACKUP_KEY_FILE:-$HOME/.config/woma/backup.key}"
units=$HOME/.config/systemd/user
for t in "$units"/woma-*.timer; do
  [ -e "$t" ] || continue
  if [ -e "$units/timers.target.wants/$(basename "$t")" ]; then
    say "timer, ON:        $t"
  else say "timer, off:       $t"; fi
done
for v in $(docker volume ls -q --filter name=woma); do say "Docker volume:    $v"; done
for c in $(docker ps -a --filter name=woma --format '{{.Names}}:{{.State}}'); do say "container:        $c"; done
port=${WOMA_PORT:-4317}
if command -v ss >/dev/null && ss -Hltn "sport = :$port" | grep -q .; then
  say "port $port:        something listens there. If it is not this project, set WOMA_PORT"
fi
[ "$found" = 1 ] || { echo 'nothing from before was found'; exit 0; }
echo
echo 'Nothing was changed. What to do with an older instance or a timer that is ON:'
echo 'docs/personal/operating.md, "An older installation". Volumes named woma_... belong to this project.'
