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
# Another message of the same size and date, as a synchronizer leaves it that keeps dates.
letter owt "$OUT/swap"; touch -r "$MAIL/cur/two" "$OUT/swap"; cp -p "$OUT/swap" "$MAIL/cur/two"
until_ 30 seen 'grep -q owt /alerts/cur/two'; check 'another text of the same size and date is noticed' 0 "$?"
letter four "$MAIL/cur/four"; until_ 30 seen 'test -r /alerts/cur/four'; chmod 000 "$MAIL/cur/four"
until_ 30 eval '! seen "test -r /alerts/cur/four"'; check 'one that is closed again cannot be read in the copy either' 0 "$?"
rm -f "$MAIL/cur/four"

# --- stop
admin stop >/dev/null; letter three "$MAIL/new/three"; sleep 14
check 'while stop is on a new message is not read' 'none' "$(seen 'test -e /alerts/new/three && echo copied || echo none')"
check 'and the copier says so' '~stop is on' "$(dc logs --no-log-prefix --tail 1 alerts-copy)"
dc down >/dev/null
check 'everything starts while stop is on' 0 "$(dc up -d --no-build >/dev/null; echo $?)"
sleep 12; check 'and it is still not read' 'none' "$(seen 'test -e /alerts/new/three && echo copied || echo none')"
admin resume >/dev/null
until_ 10 seen 'test -r /alerts/new/three'; check 'after resume it is there' 0 "$?"
# Stop in the middle of a new copy, over one that was whole. Made large enough to be caught in it.
state() { seen 'cat /alerts/.state'; }
until_ 30 seen 'grep -q "\"ok\":true" /alerts/.state'; whole=$(state)
# `admin stop` takes a second to start, so something that is already running writes the same file.
docker run --rm --network none -u 1000:1000 --entrypoint sh -v "${P}_run:/woma/run" -v "${P}_alerts:/alerts:ro" "$P" -c '
  n=0; until [ -e /alerts/cur/many1500 ] || [ $n -gt 60000 ]; do n=$((n + 1)); sleep 0.002; done; echo stopped >/woma/run/STOP' & watch=$!
for i in $(seq 1 3000); do printf 'Subject: %s\r\n\r\n%s\r\n' "$i" "$i" >"$OUT/many$i"; done; chmod 600 "$OUT"/many*; mv "$OUT"/many* "$MAIL/cur/"
wait $watch; sleep 2; some=$(seen 'ls /alerts/cur | grep -c many')
check 'stop came in the middle of a new copy' yes "$( ((some > 0 && some < 3000)) && echo yes || echo "$some of 3000")"
check 'which is not marked as whole, and neither is the one before' '~"ok":false' "$(state)"
admin resume >/dev/null; until_ 60 seen 'grep -q "\"ok\":true" /alerts/.state && test $(ls /alerts/cur | grep -c many) = 3000'
check 'after resume all of it is there, and marked as whole' 0 "$?"
rm -f "$MAIL"/cur/many*; until_ 90 eval '! seen "ls /alerts/cur | grep -q many"'
check 'the copier sees that there is a stop and nothing else of that folder' '~Permission denied.*Permission denied' "$(dc exec -T alerts-copy sh -c 'exec 2>&1; ls /run-state; cat /run-state/schema' | tr '\n' ' ')"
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
last() { dc run --rm -T discovery status </dev/null | tr '\n' ' '; }
check 'and counts the one it must not read' '~alerts: partial.*1 message could not be read' "$(last)"

# --- the folder is closed while discovery goes on running
running() { docker inspect -f '{{.State.StartedAt}}' "$P-discovery-schedule-1"; }
since=$(running)
reads() { dc exec -T -e WMA_MODE=discover discovery-schedule node --import tsx src/personal/main.ts run; }
chmod 000 "$MAIL"; until_ 80 seen 'grep -q "\"ok\":false" /alerts/.state'
check 'a closed folder leaves no old copy' 'none' "$(seen 'test -e /alerts/cur/two && echo copied || echo none')"
said=$(reads)
check 'the run says that this source failed, and reads the others' '~hn-[a-z]+: .*alerts: failed|alerts: failed.*hn-[a-z]+: ' "$(tr '\n' ' ' <<<"$said")"
chmod 700 "$MAIL"; until_ 80 seen 'test -r /alerts/cur/two'
check 'open again, the next run reads it' '~alerts: partial' "$(reads)"
docker kill "$P-alerts-copy-1" >/dev/null
# Four minutes later, without waiting for them.
docker run --rm -u 0:1000 --network none --entrypoint sh -v "${P}_alerts:/alerts" "$P" -c 'sed -E "s/\"at\":[0-9]+/\"at\":$(($(date +%s) - 240))000/" /alerts/.state >/alerts/.s && mv /alerts/.s /alerts/.state && chmod 640 /alerts/.state'
check 'with a copier that is gone, the old copy is not taken for the mailbox' '~alerts: failed' "$(reads)"
dc up -d --no-build alerts-copy >/dev/null; until_ 20 seen 'grep -q "\"ok\":true" /alerts/.state && test $(($(date +%s) - $(stat -c %Y /alerts/.state))) -lt 9'
check 'with it back, the source is read' '~alerts: partial' "$(reads)"
check 'and discovery ran all the time' "$since" "$(running)"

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
