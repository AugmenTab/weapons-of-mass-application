#!/usr/bin/env bash
# What leaves the project into a file, and mail that comes in: for the owner only, and no more rights
# for anybody than before.
source "$(dirname "$0")/lib.sh"
umask 022
OUT=$WOMA_CT_LOGS/private-files; MAIL=$OUT/mail; mkdir -p "$OUT/open" "$MAIL/new" "$MAIL/cur"
chmod 755 "$OUT" "$OUT/open"; chmod 700 "$MAIL" "$MAIL/new" "$MAIL/cur"
letter() { printf 'From: jobs@example.test\r\nSubject: %s\r\n\r\n%s\r\n' "$1" "$1" >"$2"; chmod 600 "$2"; }
letter one "$MAIL/new/one"; letter secret "$OUT/elsewhere"; ln -s "$OUT/elsewhere" "$MAIL/new/link"
export WOMA_ALERTS=$MAIL
MORE=(-f "$STACK/compose.alerts.yaml"); claim private 8
# Another account of this machine, that is neither the owner nor the one discovery runs as.
stranger() { docker run --rm -u 4242:4242 --network none --entrypoint sh -v "$1:/x:ro" "$P" -c "$2" 2>&1; }

check 'the stack starts with the job alerts' 0 "$(dc up -d --no-build >/dev/null; echo $?)"
seen() { dc exec -T discovery-schedule sh -c "exec 2>&1; $1"; }
check 'discovery reads a message that only its owner can read' "$(md5sum <"$MAIL/new/one")" "$(dc exec -T discovery-schedule cat /alerts/new/one | md5sum)"
check 'and not what a link points to' '~Permission denied' "$(seen 'cat /alerts/new/link')"
letter two "$MAIL/cur/two"
until_ 30 seen 'test -r /alerts/cur/two' >/dev/null; check 'a new one follows by itself' 0 "$?"
rm "$MAIL/new/one"
until_ 30 eval '! seen "test -e /alerts/new/one"'; check 'and one that was removed goes' 0 "$?"
check 'discovery cannot change them' '~Read-only' "$(seen 'touch /alerts/x')"
check 'the mail folder has the rights it had' '700 700 700 600' "$(stat -c %a "$MAIL" "$MAIL/new" "$MAIL/cur" "$MAIL/cur/two" | xargs)"
check 'another account reads neither the folder' '~Permission denied' "$(stranger "$MAIL" 'cat /x/cur/two')"
check 'nor the copy' '~Permission denied' "$(stranger "${P}_alerts" 'cat /x/cur/two')"
check 'the copier has no network, and no right to change the mail' '~^none .*Read-only' "$(docker inspect -f '{{.HostConfig.NetworkMode}}' "$P-alerts-copy-1") $(dc exec -T alerts-copy sh -c 'touch /mail/x 2>&1')"

# --- the settings before there are any
check 'the settings come out before any were set' '~^saved' "$(save "$OUT/open/discovery.json" settings)"
check 'as an empty set' '{}' "$(cat "$OUT/open/discovery.json")"
check 'which goes back in' '~^settings stored' "$(piped admin set-settings <"$OUT/open/discovery.json")"
save "$OUT/open/again.json" settings >/dev/null
check 'and comes out the same' "$(md5sum <"$OUT/open/discovery.json")" "$(md5sum <"$OUT/open/again.json")"
echo '{ "at": "00:01", "alerts_folder": "/alerts" }' | piped admin set-settings >/dev/null
check 'a run reads the alerts' '~alerts: ' "$(dc run --rm -T discovery run </dev/null)"
check 'and counts the one it must not read' '~alerts: partial.*1 message could not be read' "$(dc run --rm -T discovery status </dev/null | tr '\n' ' ')"

# --- the key and the archive
KEY=$OUT/open/woma.key
piped admin backup </dev/null >/dev/null
check 'the key is saved' '~^saved' "$(save "$KEY" key)"
check 'readable by its owner only, whatever the umask is' '600 45' "$(stat -c '%a %s' "$KEY")"
check 'another account cannot read it, in a folder that it can open' '~woma.key.*Permission denied' "$(stranger "$OUT/open" 'ls /x; cat /x/woma.key' | tr '\n' ' ')"
before=$(md5sum <"$KEY")
save "$KEY" export woma-backup-nothing.wbk >/dev/null
check 'when it fails, the good copy from before stays, and nothing else' "1 $before 0" "$? $(md5sum <"$KEY") $(find "$OUT/open" -name '.woma.key.*' | wc -l)"
COMPOSE_PROJECT_NAME=$P COMPOSE_FILE=/nowhere.yaml "$STACK/save.sh" "$KEY" key >/dev/null 2>&1
check 'also when Docker does not even start' "1 $before" "$? $(md5sum <"$KEY")"
check 'and nothing is saved inside the repository' '~inside the repository' "$("$STACK/save.sh" "$HERE/key" key 2>&1)"
finished
