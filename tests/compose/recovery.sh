#!/usr/bin/env bash
# Backup, a wrong key, a restore that breaks off, a restore into a new project, and what may be sent
# after it.
source "$(dirname "$0")/lib.sh"
OUT=$WOMA_CT_LOGS/recovery-files; mkdir -p "$OUT"
claim recovery-b 4; claim recovery 3
pass() { { again; auto; } >>"$OUT/passes.txt"; }
# Kills everything in a one-off admin container at the moment FILE appears.
killed_at() { at_file "$1" 9; }

# --- an instance with one application received, one unclear, and a permission
dc up -d --no-build >/dev/null
settings 00:01 | piped admin set-settings >/dev/null
probe signin >/dev/null; probe profile >/dev/null; ids=$(probe record)
a=$(sed -E 's/.*"activity_id":"([^"]+).*/\1/' <<<"$ids"); e=$(sed -E 's/.*"evidence_id":"([^"]+).*/\1/' <<<"$ids")
kept=$(probe kept "$a" "$e"); probe grant >/dev/null; pass
dc run --rm -T evaluation allow --no-credits --reload-off --calls 4 --per-day 4 --days 1 --model m-1 </dev/null >/dev/null
probe set '{"more":[6],"answer":"cut"}' >/dev/null; pass
check 'one was received and one is unclear' '~"attempts":\["reserved>sending>acknowledged","reserved>sending>unknown"\]' "$(probe show)"

# The schedule starts the run that is due. A backup in the middle of it would have it as still going,
# and the restored copy would wait for it. So it ends first.
runs() { sql 'select count(*) from discovery_runs'; }
before=$(runs); turn discovery on; turn applications on; turn applications off
until_ 60 more_than runs "$before"; until_ 90 eval '[[ $(sql "select count(*) from discovery_runs where finished_at is null") == 0 ]]'
check 'the run that the schedule started is over' "0 $((before + 1))" "$? $(runs)"
# --- backup
piped admin backup </dev/null >/dev/null & killed_at /woma/run/maintenance; wait
check 'a backup that was killed is cleaned up by one command' '~(saving works again|working copy was removed)' "$(admin recover)"
# The first dump is held by a lock on one of its tables, and meanwhile another key is offered.
head -c 32 /dev/urandom | base64 >"$OUT/other-key"
sql 'begin; lock table users in access exclusive mode; select pg_sleep(15); commit' >/dev/null & held=$!
sleep 1; admin backup >"$OUT/first.txt" & first=$!
until_ 12 eval '[[ $(sql "select count(*) from pg_stat_activity where application_name = '"'pg_dump'"' and wait_event_type = '"'Lock'"'") -gt 0 ]]'
check 'while the first backup is being made there is none yet' '0 0' "$? $(admin backups | wc -l)"
check 'and no other key can take the place of its key' '~another backup of this instance is running' "$(piped admin import-key <"$OUT/other-key")"
wait $held $first
check 'the backup is made' '~^backup woma-backup' "$(cat "$OUT/first.txt")"
check 'and verified' '~^archive verified' "$(admin verify)"
save "$OUT/archive.wbk" export >/dev/null; save "$OUT/key" key >/dev/null
check 'the archive and the key come out of the volumes' 'yes 45' "$([[ $(stat -c %s "$OUT/archive.wbk") -gt 10000 ]] && echo yes) $(stat -c %s "$OUT/key")"
check 'a backup keeps its key: another one is refused afterwards too' '~has another key already' "$(piped admin import-key <"$OUT/other-key")"
check 'the archive does not show what is in it' 0 "$(grep -acE 'Robin|alder|Acorn' "$OUT/archive.wbk")"
check 'stored files match their recorded hashes' '~missing 0, damaged 0' "$(admin check-files)"
shown=$(probe show)
# After the backup one more is sent. The backup cannot know.
probe set '{"more":[6,7],"answer":{"status":200,"body":"<h1>Application submitted</h1><p>Position: Search Engineer</p><p>Confirmation number: LV-20418</p>"}}' >/dev/null; pass
check 'one more is sent after the backup' 3 "$(posts)"
source_now=$(probe show)
check 'a project in use is never restored over' '~already holds an instance' "$(piped admin restore <"$OUT/archive.wbk")"

# --- into a new project
to recovery-b 4; database
head -c 32 /dev/urandom | base64 | piped admin import-key >/dev/null
check 'with a wrong key nothing is restored' '~key' "$(piped admin restore <"$OUT/archive.wbk")"
check 'and nothing was written' 0 "$(sql "select count(*) from pg_tables where schemaname = 'public'")"
check 'the right key can still be put in' 'key stored' "$(piped admin import-key <"$OUT/key")"
piped admin restore <"$OUT/archive.wbk" >/dev/null & killed_at /woma/run/restoring; wait
dc up -d --no-build >/dev/null
check 'after a restore that broke off nothing starts' '~broke off' "$(dc logs --no-log-prefix init | tail -1)"
check 'not even the app' '' "$(dc ps --services --status running | grep -x app)"
again_empty; database; piped admin import-key <"$OUT/key" >/dev/null
check 'started over in an empty project, it goes through' '~Stop is ON, and every approval' "$(piped admin restore <"$OUT/archive.wbk")"
dc up -d --no-build >/dev/null; probe signin >/dev/null
check 'the entry has its id and the PDF its bytes' "$kept" "$(probe kept "$a" "$e")"
check 'attempts, receipts and the unclear one are as they were, and no permission is' "$(sed 's/"grant":true/"grant":false/' <<<"$shown")" "$(probe show)"
check 'nor may Codex read, until the owner says so again' 'restored' "$(sql 'select ended_because from inference_permissions')"
check 'every earlier session is over' 1 "$(sql 'select count(*) from sessions')"
check 'status says so' '~stop +ON.*may be sent +0 standing permission, 0 unused' "$(admin status | tr '\n' ' ')"
check 'all schedules are off' '~discovery off.*search off.*applications off' "$(admin status | tr -s '\n ' ' ')"
check 'and with stop on nothing is sent' '~stop flag' "$(dc run --rm -T applications auto </dev/null)"

# --- what was sent after the backup is recorded by the owner, then sending may go on
settings 00:01 | piped admin set-settings >/dev/null
probe sent 'Search Engineer' alder 7 >/dev/null; admin resume >/dev/null
probe set '{"more":[6,7,8]}' >/dev/null; probe grant >/dev/null; pass
check 'only a new opening is sent: not the received, the unclear, or the one after the backup' '1 a8/apply' "$(posts) $(probe board | grep -oE 'a[0-9]/apply' | sort -u | xargs)"
probe signin >/dev/null; admin new-secret >/dev/null
check 'a new owner secret ends every session' '~"status":\[401,401\]' "$(probe kept "$a" "$e")"
check 'and signs in' '{"status":200}' "$(probe signin)"

to recovery 3
check 'the source was not touched by any of it' "$source_now" "$(probe show)"
finished
