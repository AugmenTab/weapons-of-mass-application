#!/bin/sh
# Looks for WoMA on this machine from before Docker Compose ran all of it, and for anything that
# could collide with it. Only looks. It changes, stops and removes nothing, and opens no file.
# Set WMA_HOME, WMA_BACKUP_KEY_FILE, XDG_CONFIG_HOME or XDG_DATA_HOME as they were for the old one.
# Ends with 0, or with 2 when something could not be looked at.
found=0
gaps=0
say() { found=1; printf '%s\n' "$*"; }
gap() { gaps=1; printf 'NOT CHECKED:      %s\n' "$*"; }
# The old commands took an XDG folder for data only as a full path.
case ${XDG_DATA_HOME:-} in /*) data=$XDG_DATA_HOME/woma ;; *) data=$HOME/.local/share/woma ;; esac
data=${WMA_HOME:-$data}
config=${XDG_CONFIG_HOME:-$HOME/.config}
key=${WMA_BACKUP_KEY_FILE:-$config/woma/backup.key}
[ -d "$data" ] && say "older instance:   $data"
[ -e "$key" ] && say "its backup key:   $key"

# What systemd says now, not what a link in a folder says about the next start.
state() {
  s=$(systemctl --user show -p LoadState,ActiveState,UnitFileState "$1" 2>/dev/null) || s=
  case $s in
    *ActiveState=*) ;;
    *) printf 'UNKNOWN, systemd did not answer'; return 1 ;;
  esac
  case $s in *ActiveState=active* | *ActiveState=activ* | *ActiveState=reloading*) a='RUNNING NOW' ;; *) a='not running now' ;; esac
  case $s in *UnitFileState=enabled*) e='starts by itself' ;; *) e='does not start by itself' ;; esac
  printf '%s, %s' "$a" "$e"
}
units=$config/systemd/user
other=
[ "$config" = "$HOME/.config" ] || other=$HOME/.config/systemd/user
seen=' '
for t in "$units"/woma-*.timer ${other:+"$other"/woma-*.timer}; do
  [ -e "$t" ] || [ -L "$t" ] || continue
  n=$(basename "$t")
  seen="$seen$n "
  s=$(state "$n") || gaps=1
  say "timer:            $t ($s)"
  link=$(dirname "$t")/timers.target.wants/$n
  case $s in UNKNOWN*) [ -L "$link" ] && say "                  a link says that it starts by itself: $link" ;; esac
done
# One that systemd knows from somewhere else, or whose file is gone while it runs.
if list=$(systemctl --user list-units --all --plain --no-legend 'woma-*' 2>/dev/null); then
  for n in $(printf '%s\n' "$list" | awk '{print $1}'); do
    case $seen in *" $n "*) continue ;; esac
    s=$(state "$n") || gaps=1
    say "systemd unit:     $n ($s)"
  done
else
  gap 'timers that are running: systemctl --user did not answer'
fi

if list=$(docker volume ls -q --filter name=woma 2>/dev/null); then
  for v in $list; do say "Docker volume:    $v"; done
else
  gap 'Docker volumes: docker did not answer'
fi
if list=$(docker ps -a --filter name=woma --format '{{.Names}}:{{.State}}' 2>/dev/null); then
  for c in $list; do say "container:        $c"; done
else
  gap 'containers: docker did not answer'
fi
port=${WOMA_PORT:-4317}
if list=$(ss -Hltn "sport = :$port" 2>/dev/null); then
  [ -n "$list" ] &&
    say "port $port:        something listens there. If it is not this project, set another WOMA_PORT"
else
  gap "whether port $port is free: ss did not answer"
fi

echo
if [ "$found" = 1 ]; then
  echo 'Nothing was changed. What to do with an older instance or a timer that runs or starts by itself:'
  echo 'docs/personal/operating.md, "An older installation". Volumes named woma_... belong to this project.'
elif [ "$gaps" = 0 ]; then
  echo 'nothing from before was found'
fi
if [ "$gaps" = 1 ]; then
  echo 'INCOMPLETE: something above could not be looked at, so there may be more than is listed.'
  exit 2
fi
