#!/usr/bin/env bash
# A start and a restore, or two restores, of one project at the same time.
source "$(dirname "$0")/lib.sh"
claim together 9; claim together-b 0
OUT=$WOMA_CT_LOGS/together-files; mkdir -p "$OUT"
dc up -d --no-build >/dev/null; probe signin >/dev/null; ids=$(probe record)
a=$(sed -E 's/.*"activity_id":"([^"]+).*/\1/' <<<"$ids"); e=$(sed -E 's/.*"evidence_id":"([^"]+).*/\1/' <<<"$ids")
kept=$(probe kept "$a" "$e"); admin backup >/dev/null
save "$OUT/archive.wbk" export >/dev/null; save "$OUT/key" key >/dev/null
check 'there is an instance with an entry and a backup' '~"status":\[200,200\]' "$kept"
to together-b 0
fresh() { again_empty; database; piped admin import-key <"$OUT/key" >/dev/null; }
fresh; mkfifo "$OUT/pipe"
piped admin restore <"$OUT/pipe" >"$OUT/late.txt" & late=$!
exec 9>"$OUT/pipe"; until_ 20 eval '[[ -n $(admin_run) ]]'; sleep 2
dc up -d --no-build >/dev/null
check 'a start goes through while a restore waits for its archive' '{"status":200}' "$(probe signin)"
cat "$OUT/archive.wbk" >&9; exec 9>&-; wait $late
check 'and that restore is refused when the archive comes' '~already holds an instance' "$(cat "$OUT/late.txt")"
check 'it left no mark and no stop' '' "$(dc exec -T app sh -c 'ls /woma/run' | grep -xE 'restoring|STOP')"
dc down >/dev/null
check 'and the project starts again' '0 {"status":200}' "$(dc up -d --no-build >/dev/null; echo $?) $(probe signin)"

fresh
check 'before a restore there is nothing to turn a schedule on for' '~not at this version' "$(piped admin schedule discovery on </dev/null)"
# As if both had been turned on all the same.
dc run --rm -T --entrypoint sh admin -c 'for s in discovery search applications; do echo early >/woma/run/schedule-$s; done' </dev/null
check 'both schedules look on' '~discovery ON.*applications ON' "$(admin status | tr -s '\n ' ' ')"
piped admin restore <"$OUT/archive.wbk" >"$OUT/early.txt" & early=$!
at_file /woma/run/restoring STOP; holder=$(admin_run)
check 'a second restore is refused while one is under way' '~is going on or broke off' "$(piped admin restore <"$OUT/archive.wbk")"
check 'and no schedule can be turned on beside it' '~is being started or restored' "$(piped admin schedule discovery on </dev/null)"
dc up -d --no-build >/dev/null & up=$!
sleep 5; check 'a start waits for a restore that is under way' running "$(docker inspect -f '{{.State.Status}}' "$P-init-1")"
docker exec "$holder" sh -c 'kill -CONT -1'; wait $early; restored=$(cat "$OUT/early.txt"); wait $up
check 'then both go through' '0 Stop is ON {"status":200}' "$? $(grep -o 'Stop is ON' <<<"$restored") $(probe signin)"
check 'with the entry and the PDF of the backup' "$kept" "$(probe kept "$a" "$e")"
admin resume >/dev/null; sleep 6
check 'the restore turned both schedules off, and after resume they stay off' '~stop +off.*discovery off.*applications off' "$(admin status | tr -s '\n ' ' ')"
check 'and nothing was started' '0 off off' "$(sql 'select count(*) from discovery_runs') $(for s in discovery applications; do dc logs --no-log-prefix --tail 1 $s-schedule | grep -oE '(on|off)$'; done | xargs)"

fresh
for i in 1 2; do piped admin restore <"$OUT/archive.wbk" >"$OUT/two-$i.txt" & two[$i]=$!; done; wait "${two[@]}"
check 'of two restores at once one goes through and one is refused' '1 1' "$(cat "$OUT"/two-?.txt | grep -c 'Stop is ON') $(cat "$OUT"/two-?.txt | grep -cE 'already holds|is going on')"
check 'and the project is whole' '0 {"status":200}' "$(dc up -d --no-build >/dev/null; echo $?) $(probe signin)"
finished
