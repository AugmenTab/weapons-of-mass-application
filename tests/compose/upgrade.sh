#!/usr/bin/env bash
# An instance in use from before the newest migration, a migration that fails, and the way back.
source "$(dirname "$0")/lib.sh"
claim upgrade 5
OUT=$WOMA_CT_LOGS/upgrade-files; mkdir -p "$OUT"; chmod 755 "$OUT"
NOW=("${C[@]}")
in_image() { docker run --rm -i --network none --entrypoint node "$P" -e "$1"; }
in_image 'const j=require("/app/packages/db/drizzle/meta/_journal.json");j.entries=j.entries.filter(e=>e.idx<=37);console.log(JSON.stringify(j))' >"$OUT/old.json"
in_image 'const j=require("/app/packages/db/drizzle/meta/_journal.json");const l=j.entries.at(-1);j.entries.push({...l,idx:l.idx+1,when:l.when+1,tag:"9999_broken"});console.log(JSON.stringify(j))' >"$OUT/broken.json"
printf 'CREATE TABLE half_done (a int);--> statement-breakpoint\nSELECT 1/0;\n' >"$OUT/broken.sql"
with() { # with JOURNAL [SQL]: the same images, knowing other migrations
  { echo 'services:'; for s in init app discovery applications admin discovery-schedule applications-schedule probe; do
      echo "  $s:"; echo '    volumes:'; echo "      - $OUT/$1:/app/packages/db/drizzle/meta/_journal.json:ro"
      [[ -n ${2:-} ]] && echo "      - $OUT/$2:/app/packages/db/drizzle/9999_broken.sql:ro"
    done; } >"$OUT/with.yaml"
  C=("${NOW[@]:0:8}" -f "$OUT/with.yaml" "${NOW[@]:8}")
}
running() { dc ps --services --status running | grep -vE 'board|probe|schedule|codex' | sort | xargs; }

with old.json
dc up -d --no-build >/dev/null
check 'an instance of the version before runs' '38 app postgres' "$(sql 'select count(*) from drizzle.__drizzle_migrations') $(running)"
probe signin >/dev/null; probe profile >/dev/null; ids=$(probe record)
a=$(sed -E 's/.*"activity_id":"([^"]+).*/\1/' <<<"$ids"); e=$(sed -E 's/.*"evidence_id":"([^"]+).*/\1/' <<<"$ids")
kept=$(probe kept "$a" "$e")
check 'and holds a pass that broke off' '~"visits":24' "$(probe brokenpass)"
visits() { sql "select md5(string_agg(to_jsonb(v)::text, ',' order by id)) from application_visits v"; }
before=$(visits); admin backup >/dev/null
save "$OUT/before.wbk" export >/dev/null; save "$OUT/key" key >/dev/null
turn applications on

# --- a new version whose migration fails
with broken.json broken.sql
dc up -d --no-build >/dev/null
check 'a migration that fails leaves the database as it was' "38 $before " "$(sql 'select count(*) from drizzle.__drizzle_migrations') $(visits) $(sql "select to_regclass('half_done')")"
check 'the app does not start on it' '' "$(running | grep -ow app)"
check 'and nothing can be sent' '~not ready|didn.t complete|exit 1' "$("${C[@]}" run --rm -T applications auto </dev/null 2>&1 | tail -1)"
check 'the schedule that was on cannot either' '' "$(dc ps --services --status running | grep applications-schedule)"

# --- the version that works
C=("${NOW[@]}"); dc up -d --no-build >/dev/null
# As many as the repository has, so that a new migration does not make this line wrong.
newest=$(grep -c '"idx"' ../../packages/db/drizzle/meta/_journal.json)
check 'the working version upgrades it' "$newest app" "$(sql 'select count(*) from drizzle.__drizzle_migrations') $(running | grep -ow app)"
check 'its visits are the same rows' "$before" "$(visits)"
check 'and the pass that broke off has nothing left to spend' 25 "$(sql 'select forms_opened from application_runs where finished_at is null')"
check 'the schedule is on again, with the new version' '~applications ON' "$(admin status | tr -s '\n ' ' ')"
probe signin >/dev/null; check 'records and files are the same' "$kept" "$(probe kept "$a" "$e")"

# --- going back
with old.json; dc up -d --no-build >/dev/null
check 'the version before refuses the newer database, and changes nothing' "~newer than this version.* $newest\$" "$(dc logs --no-log-prefix init | tail -1) $(sql 'select count(*) from drizzle.__drizzle_migrations')"
again_empty; database
dc run --rm -T admin import-key <"$OUT/key" >/dev/null
check 'the backup from before restores into an empty project of that version' '~^restored' "$(dc run --rm -T admin restore <"$OUT/before.wbk" | head -1)"
dc up -d --no-build >/dev/null; probe signin >/dev/null
check 'and it runs there with everything it had' "38 $kept" "$(sql 'select count(*) from drizzle.__drizzle_migrations') $(probe kept "$a" "$e")"
finished
