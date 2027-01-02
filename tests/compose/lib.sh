# Sourced by the checks here. Needs bash, curl and Docker with Compose, and nothing else on the host.
set -uo pipefail
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
STACK=$HERE/../../deploy/personal
NAME=$(basename "$0")
FAILED=0 PASSED=0 COMPLETE=0
: "${WOMA_CT_IMAGE:?run tests/compose/run.sh}" "${WOMA_CT_RUN:?}" "${WOMA_CT_BASE:?}"
# What this process made, and so may remove. Nothing else is ever removed.
OWNED=()
# Set before `claim` by a part that lays one more file over the stack.
[[ -v MORE ]] || MORE=()
# to NAME NUMBER: speak to that project from here on. The number gives it a port and networks. The
# ports are below those that Linux gives to outgoing connections, which could have taken one.
to() {
  P=woma-ct-$WOMA_CT_RUN-$1; export WOMA_CT_NET=$((WOMA_CT_BASE + $2)); export WOMA_PORT=$((24000 + WOMA_CT_NET))
  C=(docker compose --project-directory "$STACK" -f "$STACK/compose.yaml" "${MORE[@]}" -f "$HERE/overlay.yaml" -p "$P")
}
# What there is of project P, with or without the labels of Compose.
left() {
  docker ps -aq --filter "label=com.docker.compose.project=$P" &&
    docker volume ls -q --filter "label=com.docker.compose.project=$P" && docker volume ls -q --filter "name=^${P}_" &&
    docker network ls -q --filter "label=com.docker.compose.project=$P" && docker network ls -q --filter "name=^${P}_" &&
    docker image ls -q "$P"
}
# claim NAME NUMBER: a new throwaway project. Claim every one before the first is started.
claim() {
  local there; to "$@"
  there=$(left) || { echo "FAIL  docker does not say whether $P is there already"; exit 1; }
  [[ -z $there ]] || { echo "FAIL  $P is there already, and it is not from this run. It was left alone"; exit 1; }
  OWNED+=("$1 $2"); docker tag "$WOMA_CT_IMAGE" "$P"
}
dc() { "${C[@]}" "$@" 2>>"$LOG"; }
LOG=${WOMA_CT_LOGS:?run tests/compose/run.sh}/${NAME%.sh}.compose.log
# Never silent, so that two failures are not taken for the same answer.
probe() { dc exec -T probe node --import tsx test/compose/probe.ts "$@" || echo "no answer $RANDOM$RANDOM"; }
sql() { dc exec -T postgres psql -U woma_owner -d woma -tAc "$1"; }
piped() { "${C[@]}" run --rm -T "$@" 2>&1 | grep -vE '^ *(Container|Network|Volume) '; }
admin() { dc run --rm -T admin "$@" </dev/null; }
# check NAME WANTED GOT: the same, or GOT matches when WANTED starts with ~
check() {
  local ok=1
  if [[ $2 == '~'* ]]; then [[ $3 =~ ${2:1} ]] || ok=0; else [[ $3 == "$2" ]] || ok=0; fi
  if ((ok)); then echo "PASS  $1"; PASSED=$((PASSED + 1)); else echo "FAIL  $1"; echo "      wanted ${2}"; echo "      got    ${3}"; FAILED=1; fi
}
settings() { sed "s/AT/$1/" <<'JSON'
{ "boards": ["https://jobs.ashbyhq.com/willow"], "at": "AT",
  "employers": [{ "name": "Alder Example", "domain": "alder.example",
    "boards": ["https://jobs.lever.co/alder"], "pages": ["https://alder.example/careers"],
    "research": [
      { "url": "https://alder.example/about", "publisher": "employer", "kind": "about" },
      { "url": "https://alder.example/nowhere", "publisher": "employer", "kind": "privacy" },
      { "url": "https://news.example.org/alder", "publisher": "press", "kind": "article" }] }],
  "references": [
    { "url": "https://register.example.org/search?q={name}",
      "sentence": "{name} is an active registered company.", "shows": "registered" },
    { "url": "https://watch.example.org/{domain}",
      "sentence": "No entries were found for {domain}.", "shows": "nothing_found", "category": "neutral_a" }] }
JSON
}
turn() { admin schedule "$1" "$2" >/dev/null; }
posts() { probe board | grep -o '"to":' | wc -l; }
auto() { dc run --rm -T applications auto </dev/null; }
again() { dc run --rm -T discovery run </dev/null | head -1; }
more_than() { local n; n=$($1); ((${n:-0} > $2)); }
sending() { [[ $(sql "select count(*) from application_attempts where state = 'sending'") -gt 0 ]]; }
# Ten and fifteen minutes later.
later() { sql "update application_attempts set lease_until = now() - interval '1 second' where state = 'sending'; update application_runs set lease_until = now() - interval '1 second' where finished_at is null" >/dev/null; }
# until_ SECONDS COMMAND...: waits until it succeeds
until_() { local end=$((SECONDS + $1)); shift; until "$@"; do ((SECONDS < end)) || return 1; sleep 0.2; done; }
# at_file FILE SIGNAL: to everything in a one-off admin container, at the moment FILE appears
admin_run() { docker ps -q --filter "name=$P-admin-run"; }
at_file() { local id; until_ 20 eval 'id=$(admin_run); [[ -n $id ]]'; docker exec "$id" sh -c "until [ -e $1 ]; do :; done; kill -$2 -1" >/dev/null 2>&1; }
# save FILE COMMAND: the way out for the owner, deploy/personal/save.sh
save() { COMPOSE_PROJECT_NAME=$P COMPOSE_FILE="$STACK/compose.yaml:$HERE/overlay.yaml" "$STACK/save.sh" "$@" 2>>"$LOG"; }
# Only the database, for a project that is to be filled from a backup.
database() { dc up -d --no-build --wait postgres >/dev/null; }
owned() { local o; for o in "${OWNED[@]}"; do [[ $P == "woma-ct-$WOMA_CT_RUN-${o% *}" ]] && return; done; return 1; }
gone() { owned || return 1; dc --profile '*' down -v --remove-orphans -t 5 >/dev/null; docker rmi "$P" >/dev/null 2>&1; return 0; }
again_empty() { gone; docker tag "$WOMA_CT_IMAGE" "$P"; }
# The last line of every part. Without it the part did not get to its end.
finished() { COMPLETE=1; }
finish() {
  local rc=$? o; trap - EXIT
  for o in "${OWNED[@]}"; do
    # shellcheck disable=SC2086
    to $o; gone; [[ -z $(left) ]] || { echo "FAIL  something of $P is still there"; FAILED=1; }
  done
  if ((rc == 0 && !FAILED && COMPLETE && PASSED)); then echo "$NAME: all passed"; exit 0; fi
  ((COMPLETE)) || echo "$NAME did not get to its end"
  echo "$NAME: FAILED (exit $rc, $PASSED passed)"; exit $((rc ? rc : 1))
}
trap finish EXIT
trap 'exit 143' TERM; trap 'exit 130' INT; trap 'exit 129' HUP
