#!/usr/bin/env bash
# The two schedules over made-up sources and a made-up job board that counts every request.
source "$(dirname "$0")/lib.sh"
claim sending 2
forms() { probe board | sed -E 's/.*"forms":([0-9]+).*/\1/'; }
runs() { sql 'select count(*) from discovery_runs'; }
passes() { sql "select count(*) from application_runs where finished_at is not null"; }

dc up -d --no-build >/dev/null
probe signin >/dev/null; probe profile >/dev/null
check 'wrong settings are refused by name, and nothing is kept' '~boards.0: not an Ashby' "$(echo '{"boards":["x"]}' | "${C[@]}" run --rm -T admin set-settings 2>&1 | tail -1)"
check 'settings are stored' '~^settings stored' "$(settings 00:01 | dc run --rm -T admin set-settings)"
sleep 3; check 'with a run due and both schedules off, nothing starts' 0 "$(runs)"

# --- both schedules on, no permission
turn discovery on; turn applications on
until_ 30 more_than runs 0; until_ 20 eval '[[ $(sql "select count(*) from discovery_runs where finished_at is not null") -gt 0 ]]'
check 'the schedule starts the run that is due, and verifies by the rules' '~judged: ok, 1 rejected, 4 verified' "$(dc run --rm -T discovery status </dev/null)"
check 'asked again at once, twice, nothing is due and there is one run' 'nothing is due nothing is due 1' \
  "$( (dc run --rm -T discovery due </dev/null & dc run --rm -T discovery due </dev/null & wait) | xargs) $(runs)"
check 'without a permission nothing is opened or sent' '~^off: ' "$(auto)"
check 'and nothing left' '0 0' "$(posts) $(forms)"

# --- a permission that would cover it, but only the reading schedule is on
turn applications off; probe grant >/dev/null
check 'reading again with a permission on, and only that schedule' '~^run .*: partial' "$(again)"
dc restart discovery-schedule applications-schedule >/dev/null; sleep 5
check 'opens and sends nothing' '0 0 {"attempts":[],"grant":true,"pass":null,"waiting":0,"history":[]}' "$(posts) $(forms) $(probe show)"

# --- stop
admin stop >/dev/null
check 'with stop on, neither command does anything' 'the stop flag is present; nothing was read the stop flag is present; nothing was opened or sent' \
  "$(dc run --rm -T discovery run </dev/null | xargs) $(auto | xargs)"
turn applications on; sleep 5
check 'and the schedule that sends does not either' '0 0' "$(posts) $(forms)"
admin resume >/dev/null

# --- the real thing, with two more asking at the same time
dc restart applications-schedule >/dev/null
(auto & auto & wait) >/dev/null
until_ 40 more_than passes 0
check 'one opening is sent once, by three that ask at once' '1 {"attempts":["reserved>sending>acknowledged"],"grant":true,"pass":{"acknowledged":1,"needs_you":1,"not_prepared":1,"not_sent":1,"verified":4},"waiting":3,"history":[1]}' "$(posts) $(probe show)"
check 'with what was approved, and nothing else' '~"name","Robin Placeholder"\],\["email","robin@example.test"\],\["urls\[LinkedIn\]",""\],\["eeo\[gender\]","Decline to self-identify"\],\["move","No"\]\]' "$(probe board)"

# --- down and up again
dc down >/dev/null
check 'down ends everything, the schedules too, and keeps every volume' '0 10' "$(docker ps -aq --filter "label=com.docker.compose.project=$P" | wc -l) $(docker volume ls -q --filter "label=com.docker.compose.project=$P" | wc -l)"
turn discovery off >/dev/null
dc up -d --no-build >/dev/null
check 'afterwards each schedule is as the owner set it' '~discovery off.*applications ON' "$(admin status | tr -s '\n ' ' ')"

# --- the database is away
before=$(sql 'select count(*) from application_attempts'); dc stop postgres >/dev/null
dc restart applications-schedule >/dev/null
said() { dc logs --no-log-prefix --tail 3 applications-schedule | grep -q 'failed'; }
until_ 15 said; check 'without the database the schedule says so and goes on' '0 running' "$? $(docker inspect -f '{{.State.Status}}' "$P-applications-schedule-1")"
dc start postgres >/dev/null; until_ 20 sql 'select 1' >/dev/null
check 'and nothing was sent meanwhile' "$before 0" "$(sql 'select count(*) from application_attempts') $(posts)"

# --- the emergency stop while the database is down and a pass is due
turn applications off; probe signin >/dev/null; probe set '{"more":[6]}' >/dev/null; again >/dev/null
pg() { docker inspect -f '{{.State.Status}} {{.State.StartedAt}}' "$P-postgres-1"; }
admin stop >/dev/null; turn applications on; dc stop postgres >/dev/null; down=$(pg)
check 'with the database down a schedule cannot be turned on' '~docker compose up -d --wait postgres' "$(piped admin schedule discovery on </dev/null)"
check 'but off' '~discovery is off' "$(admin schedule discovery off)"
check 'and resume is as quick as stop' '~^stop is off' "$(admin resume)"
check 'stop goes on record at once' '~^stop is ON' "$(admin stop)"
check 'status still answers' '~database +not reachable.*stop +ON.*applications ON' "$(admin status | tr '\n' ' ')"
check 'what needs the database says how to start it' '~docker compose up -d --wait postgres' "$(piped admin backup </dev/null)"
check 'and none of them started it' "$down" "$(pg)"
dc start postgres >/dev/null; until_ 20 sql 'select 1' >/dev/null
dc restart applications-schedule >/dev/null; sleep 10
check 'back again with a pass due, nothing is sent' '0 0' "$(posts) $(forms)"
admin resume >/dev/null; dc restart applications-schedule >/dev/null
until_ 60 more_than posts 0; check 'that pass was due: after resume it goes out' '0 1' "$? $(posts)"
finished
