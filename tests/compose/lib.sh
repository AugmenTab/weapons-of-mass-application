# Sourced by the checks here. Needs bash, curl and Docker with Compose, and nothing else on the host.
set -uo pipefail
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
STACK=$HERE/../../deploy/personal
FAILED=0
# use NAME PORT: a throwaway project of this run. Nothing outside woma-ct-* is ever touched.
use() {
  P=woma-ct-$1; export WOMA_PORT=$2 WOMA_CT_NET=$(($2 - 45400))
  C=(docker compose --project-directory "$STACK" -f "$STACK/compose.yaml" -f "$HERE/overlay.yaml" -p "$P")
  [[ -z $(docker ps -aq --filter "label=com.docker.compose.project=$P") ]] ||
    { echo "FAIL  $P is there already: another run, or one that was killed. Remove it with"
      echo "      docker compose -p $P down -v"; exit 1; }
  docker tag "${WOMA_CT_IMAGE:?run tests/compose/run.sh}" "$P"
}
# to NAME PORT: speak to another project from here on
to() { P=woma-ct-$1; export WOMA_PORT=$2 WOMA_CT_NET=$(($2 - 45400)); C=(docker compose --project-directory "$STACK" -f "$STACK/compose.yaml" -f "$HERE/overlay.yaml" -p "$P"); }
dc() { "${C[@]}" "$@" 2>>"$LOG"; }
LOG=${WOMA_CT_LOGS:?run tests/compose/run.sh}/$(basename "$0" .sh).compose.log
# Never silent, so that two failures are not taken for the same answer.
probe() { dc exec -T probe node --import tsx test/compose/probe.ts "$@" || echo "no answer $RANDOM$RANDOM"; }
sql() { dc exec -T postgres psql -U woma_owner -d woma -tAc "$1"; }
piped() { "${C[@]}" run --rm -T "$@" 2>&1 | grep -vE '^ *(Container|Network|Volume) '; }
admin() { dc run --rm -T admin "$@" </dev/null; }
# check NAME WANTED GOT: the same, or GOT matches when WANTED starts with ~
check() {
  local ok=1
  if [[ $2 == '~'* ]]; then [[ $3 =~ ${2:1} ]] || ok=0; else [[ $3 == "$2" ]] || ok=0; fi
  if ((ok)); then echo "PASS  $1"; else echo "FAIL  $1"; echo "      wanted ${2}"; echo "      got    ${3}"; FAILED=1; fi
}
settings() { sed "s/AT/$1/" <<'JSON'
{ "boards": ["https://jobs.ashbyhq.com/willow"], "at": "AT",
  "employers": [{ "name": "Alder Example", "domain": "alder.example",
    "boards": ["https://jobs.lever.co/alder"], "pages": ["https://alder.example/careers"] }],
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
gone() { [[ $P == woma-ct-* ]] && dc --profile '*' down -v --remove-orphans -t 5 >/dev/null; docker rmi "$P" >/dev/null 2>&1; }
finish() { gone; ((FAILED)) && echo "$(basename "$0"): FAILED" || echo "$(basename "$0"): all passed"; exit $FAILED; }
