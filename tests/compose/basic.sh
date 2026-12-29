#!/usr/bin/env bash
# A first start from nothing, and what survives stopping, restarting and recreating.
source "$(dirname "$0")/lib.sh"
claim basic 1

check 'the first start works with one command' 0 "$(dc up -d --no-build >/dev/null; echo $?)"
# `board` and `probe` belong to the checks.
check 'the app, its database, the three clocks and the idle reader run' 'app applications-schedule board codex codex-gate discovery-schedule postgres probe search-schedule' "$(dc ps --services --status running | sort | xargs)"
check 'every service that ran once went well' '0 0' "$(for s in setup init; do docker inspect -f '{{.State.ExitCode}}' "$P-$s-1"; done | xargs)"
check 'the app listens on 127.0.0.1 only' "127.0.0.1:$WOMA_PORT" "$(docker inspect -f '{{range $p, $b := .NetworkSettings.Ports}}{{range $b}}{{.HostIp}}:{{.HostPort}} {{end}}{{end}}' "$P-app-1" | xargs)"
check 'the database has no port on the host' '' "$(docker inspect -f '{{range $p, $b := .NetworkSettings.Ports}}{{range $b}}{{.HostPort}} {{end}}{{end}}' "$P-postgres-1" | xargs)"
for s in app postgres; do
  check "$s runs without root, capabilities or a writable image" '~^(1000|999) 0000000000000000 1 ro$' \
    "$(dc exec -T $s sh -c 'echo $(id -u) $(sed -n "s/^CapEff:\t//p;s/^NoNewPrivs:\t//p" /proc/1/status) $(touch /x 2>/dev/null && echo rw || echo ro)')"
done
mounts() { "${C[@]}" --profile '*' config --format json 2>/dev/null | dc exec -T app node -e '
  let t="";process.stdin.on("data",d=>t+=d).on("end",()=>{const s=JSON.parse(t).services[process.argv[1]];
  console.log(s.volumes.filter(v=>v.type==="volume").map(v=>v.source+(v.read_only?":ro":"")).sort().join(" "))})' "$1"; }
check 'the app cannot open the owner password, the key, the secret or the backups' 'db-app:ro files run' "$(mounts app)"
check 'discovery cannot open files either' 'config:ro db-app:ro run:ro' "$(mounts discovery-schedule)"
check 'the search has the rules, and no file and no sign-in' 'config:ro db-app:ro run:ro' "$(mounts search-schedule)"
check 'applications can store a receipt, and stop is not theirs to lift' 'db-app:ro files run:ro' "$(mounts applications-schedule)"
check 'no container gets the Docker socket' 0 "$("${C[@]}" --profile '*' config 2>/dev/null | grep -c docker.sock)"
# A random secret can start with a dash, and an empty one would be found in every line.
check 'no secret is in a log' 0 "$(secret=$(dc run --rm -T admin secret </dev/null); [[ ${#secret} -ge 16 ]] && dc --profile '*' logs | grep -cF -e "$secret")"
check 'the app has no way out' '~^no way' "$(dc exec -T app node -e 'fetch("http://1.1.1.1",{signal:AbortSignal.timeout(2500)}).then(()=>console.log("REACHED"),()=>console.log("no way out"))')"

check 'all schedules are off' 'applications is off discovery is off search is off' "$(dc logs --no-log-prefix applications-schedule discovery-schedule search-schedule | grep -oE '(applications|discovery|search) is (on|off)' | sort | xargs)"
at() { curl -s -o /dev/null -w '%{http_code}' "$@" "http://127.0.0.1:$WOMA_PORT/auth/signout"; }
check 'a page of another site cannot change anything' 403 "$(at -X POST -H 'Origin: http://evil.example')"
check 'another host name is not served' 421 "$(at -H 'Host: evil.example')"
check 'without signing in there is nothing to see' 401 "$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$WOMA_PORT/api/ledger/activities")"

check 'the owner signs in' '{"status":200}' "$(probe signin)"
ids=$(probe record)
a=$(sed -E 's/.*"activity_id":"([^"]+).*/\1/' <<<"$ids"); e=$(sed -E 's/.*"evidence_id":"([^"]+).*/\1/' <<<"$ids")
kept=$(probe kept "$a" "$e")
check 'an entry and its PDF are saved' '~"status":\[200,200\]' "$kept"
owner=$(sql 'select user_id from local_installation'); pass=$(dc exec -T app cat /secrets/db-app/password)
dc restart app postgres >/dev/null; until_ 30 curl -sf "http://127.0.0.1:$WOMA_PORT/health" -o /dev/null
check 'both are the same after a restart, and so is the session' "$kept" "$(until_ 10 sql 'select 1' >/dev/null; probe kept "$a" "$e")"
dc down >/dev/null; dc up -d --no-build >/dev/null
probe signin >/dev/null
check 'and after down and up, with new containers' "$kept" "$(probe kept "$a" "$e")"
check 'the owner and the passwords are the ones from the first start' "$owner $pass" "$(sql 'select user_id from local_installation') $(dc exec -T app cat /secrets/db-app/password)"
dc stop postgres >/dev/null
check 'without its database the app says so and stays up' '~^(200) (401|500)$' "$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$WOMA_PORT/health") $(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$WOMA_PORT/api/session")"
dc start postgres >/dev/null; until_ 20 sql 'select 1' >/dev/null
check 'and works again when it is back' "$kept" "$(probe kept "$a" "$e")"
check 'nobody was asked anything, and no run was started' '{"sources":0,"forms":0,"posts":[]} 0' "$(probe board) $(sql 'select count(*) from discovery_runs')"
finished
