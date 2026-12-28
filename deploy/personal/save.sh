#!/bin/sh
# Copies something out of the project into a file that only you can read:
#   ./save.sh ~/woma-private/woma.key key
#   ./save.sh ~/woma-private/woma.wbk export [NAME]
#   ./save.sh ~/woma-private/discovery.json settings
# The file appears when all of it is there. If anything fails, one that was there before stays as it is.
set -u
umask 077
fail() { printf '%s\n' "$*" >&2; exit 1; }
case ${2:-} in key | export | settings) ;; *) fail 'usage: ./save.sh FILE key|export [NAME]|settings' ;; esac
file=$1
shift
[ ! -d "$file" ] || fail "$file is a folder. Name a file in it"
name=$(basename -- "$file")
dir=$(cd -- "$(dirname -- "$file")" 2>/dev/null && pwd -P) || fail "there is no folder for $file. Make one: mkdir -m 700 ..."
here=$(cd -- "$(dirname -- "$0")" && pwd -P)
repo=$(cd -- "$here/../.." && pwd -P)
case $dir/ in "$repo"/*) fail 'that is inside the repository. Choose a folder outside of it' ;; esac
part=$(mktemp "$dir/.$name.XXXXXX") || fail "nothing can be written to $dir"
trap 'rm -f -- "$part"' EXIT
trap 'exit 1' HUP INT TERM
cd -- "$here" || exit 1
docker compose run --rm -T admin "$@" </dev/null >"$part" || fail "nothing was saved, and $file is as it was"
[ -s "$part" ] || fail "nothing came, and $file is as it was"
mv -f -- "$part" "$dir/$name" || fail "nothing was saved, and $file is as it was"
printf 'saved, for you only: %s\n' "$dir/$name"
