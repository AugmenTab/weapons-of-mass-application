#!/usr/bin/env bash
# What may interrupt an application while it is under way, and that none goes out twice.
source "$(dirname "$0")/lib.sh"
claim crash-b 7; claim crash 6
FAST='"slow":false'; OK='{"status":200,"body":"<h1>Application submitted</h1><p>Position: Search Engineer</p><p>Confirmation number: LV-20418</p>"}'
dc up -d --no-build >/dev/null
probe signin >/dev/null; probe profile >/dev/null; settings 00:01 | dc run --rm -T admin set-settings >/dev/null
probe set '{"slow":true}' >/dev/null; probe grant >/dev/null; again >/dev/null

# --- stop while a form is being filled in
auto >"$WOMA_CT_LOGS/stopped.txt" & job=$!
until_ 30 sending; check 'a form is being filled in' 0 "$?"
admin stop >/dev/null; wait $job
check 'stop: the form is not sent' 0 "$(posts)"
check 'which is certain and on record' '~\["reserved>sending>not_sent"\]' "$(probe show)"
admin resume >/dev/null; later

# --- the same by turning the schedule off
probe set '{"more":[6]}' >/dev/null; again >/dev/null; turn applications on
until_ 30 sending; check 'the schedule is filling in another' 0 "$?"
# The clock itself is held, so it cannot end what it started. Off, and at once on again.
clock() { dc exec -T applications-schedule sh -c 'for p in /proc/[0-9]*; do case $(tr "\0" " " <$p/cmdline 2>/dev/null) in /usr/local/bin/node*schedule.ts*|node*schedule.ts*) kill -'"$1"' ${p#/proc/}; echo held;; esac; done'; }
check 'its clock is held' 'held' "$(clock STOP)"
turn applications off; turn applications on
until_ 60 eval '! sending'
check 'off and on again: what the earlier turn had filled in is not sent' '0 0 not_sent' "$? $(posts) $(sql "select state from application_attempts order by sending_at desc nulls last limit 1")"
clock CONT >/dev/null; sleep 5
check 'and the new turn does not send it either while that pass is taken' 0 "$(posts)"
turn applications off
later

# --- a backup in the middle of it
probe set '{"more":[6,7]}' >/dev/null; again >/dev/null
auto >/dev/null & job=$!
until_ 30 sending; check 'and one more' 0 "$?"
under_way=$(sql "select id from application_attempts where state = 'sending'")
check 'a backup while a form is filled in' '~^backup woma-backup-' "$(admin backup)"
wait $job; base=$(posts)
# The pause is short. The form is refused in it, or goes out after it, when the backup has the attempt.
last() { sql "select state from application_attempts a order by sending_at desc limit 1"; }
check 'and that form is either on record as not sent, or was sent once' '~^(0 .*not_sent.*|[123] .*)$' "$base $(last)"
check 'no request without an attempt' "$base" "$(sql "select count(*) from application_attempts where state <> 'not_sent'")"
check 'the backup is whole' '~^archive verified' "$(admin verify)"
later
OUT=$WOMA_CT_LOGS/crash-files; mkdir -p "$OUT"
save "$OUT/archive.wbk" export >/dev/null; save "$OUT/key" key >/dev/null
to crash-b 7; database
piped admin import-key <"$OUT/key" >/dev/null; piped admin restore <"$OUT/archive.wbk" >/dev/null
check 'and has the attempt that was under way' '~^(sending|not_sent|acknowledged|unknown)$' "$(sql "select state from application_attempts where id = '$under_way'")"
to crash 6

# --- the board takes it and never answers, then the container is killed
probe set "{\"more\":[6,7,8],$FAST,\"answer\":\"silent\"}" >/dev/null; again >/dev/null
auto >/dev/null & job=$!
until_ 40 more_than posts "$base"; check 'an application arrived' $((base + 1)) "$(posts)"
docker kill $(docker ps -q --filter "name=$P-applications-run") >/dev/null; wait $job
probe set "{\"answer\":$OK}" >/dev/null
check 'right after the crash nobody else takes the pass over' '~^nothing new since the last pass' "$(auto)"
check 'and what it had spent is still counted' '~^[1-9]' "$(sql 'select forms_opened from application_runs where finished_at is null')"
later; auto >/dev/null; again >/dev/null; auto >/dev/null
check 'what may have arrived is unclear' '~"reserved>sending>unknown"' "$(probe show)"
check 'and each posting got at most one request, that one too' '1 0' "$(probe board | grep -oE '"to":"[^"]+"' | sort | uniq -c | awk '{if($1>m)m=$1;if($1>1)d++}END{print m, d+0}')"
check 'the history has the received ones only' "$(sql "select count(*) from application_attempts where state = 'acknowledged'")" "$(sql "select count(*) from ledger_activities where kind = 'application'")"
finished
